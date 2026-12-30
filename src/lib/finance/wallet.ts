/**
 * The driver earnings wallet.
 *
 * Money becomes withdrawable only after the trip that earned it completes and
 * the ledger credits `driver_available`. Passenger payments that have been
 * collected for an unfinished trip are *pending*: they are shown, never
 * withdrawable, and they are derived from the ledger rather than from a
 * client-supplied or cached number.
 */
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { DriverError } from "@/lib/driver/errors";
import { kesToMinor } from "./money";
import { postJournal } from "./ledger";
import {
  computeAllocation,
  configFallbackPolicy,
  loadApplicablePolicies,
  pickPolicy,
  type ResolvedPolicy,
} from "./commission";
import { driverWallet, maskPhone } from "./shared";
import { driverSurchargeKeepMinor } from "@/lib/driver/dropoff";

type Client = Prisma.TransactionClient;

/** Record the cash and credit that paid for a booking. */
export async function postCollection(
  tx: Client,
  entry: { id: string; bookingId?: string | null; airportTransferId?: string | null; tripId?: string | null; vatMinor?: number; totalAmount: number; cashAmount: number; creditApplied: number },
): Promise<void> {
  const totalMinor = kesToMinor(entry.totalAmount);
  const cashMinor = kesToMinor(entry.cashAmount);
  const creditMinor = kesToMinor(entry.creditApplied);
  if (totalMinor === 0) return;
  if (cashMinor + creditMinor !== totalMinor) {
    throw new DriverError(409, "INVALID_LEDGER", "Collected cash and credit must equal the fare.");
  }
  await postJournal(tx, {
    sourceKey: `collection:${entry.id}`,
    kind: "collection",
    description: entry.bookingId
      ? `Passenger payment collected for booking ${entry.bookingId}`
      : `Passenger payment collected for airport transfer ${entry.airportTransferId}`,
    actorId: "system",
    actorRole: "system",
    bookingId: entry.bookingId,
    airportTransferId: entry.airportTransferId,
    tripId: entry.tripId ?? null,
    postings: [
      ...(cashMinor > 0
        ? [{ account: "passenger_collections" as const, direction: "debit" as const, amountMinor: cashMinor }]
        : []),
      ...(creditMinor > 0
        ? [{ account: "promotional_fare_expense" as const, direction: "debit" as const, amountMinor: creditMinor }]
        : []),
      { account: "unsettled_fare_liability", direction: "credit", amountMinor: totalMinor },
    ],
  });
}

/** Move a settled booking's fare out of the unsettled pool: commission and
 *  fees become Mireli revenue, the rest becomes the driver's withdrawable
 *  balance. One journal, idempotent on the booking. */
export async function creditTripEarnings(
  tx: Client,
  params: {
    tripId?: string;
    bookingId?: string;
    driverId: string;
    fareMinor: number;
    surchargeMinor: number;
    platformFeeMinor: number;
    commissionMinor: number;
    vatMinor?: number;
    netMinor: number;
    airportTransferId?: string;
  },
): Promise<{ posted: boolean; duplicate: boolean; journalReference?: string }> {
  const vatMinor = params.vatMinor ?? 0;
  if (params.fareMinor !== params.platformFeeMinor + params.commissionMinor + params.netMinor + vatMinor) {
    throw new DriverError(409, "INVALID_LEDGER", "The earnings allocation does not add back to the fare.");
  }
  const journal = await postJournal(tx, {
    sourceKey: `earnings:${params.bookingId ?? `airport:${params.airportTransferId}`}`,
    kind: "earnings",
    description: params.bookingId
      ? `Trip earnings for booking ${params.bookingId}`
      : `Airport transfer earnings ${params.airportTransferId}`,
    actorId: "system",
    actorRole: "system",
    bookingId: params.bookingId,
    airportTransferId: params.airportTransferId,
    tripId: params.tripId,
    postings: [
      { account: "unsettled_fare_liability", direction: "debit", amountMinor: params.fareMinor },
      ...(params.commissionMinor > 0
        ? [{ account: "mireli_commission_revenue" as const, direction: "credit" as const, amountMinor: params.commissionMinor }]
        : []),
      ...(params.platformFeeMinor > 0
        ? [{ account: "mireli_platform_fees_revenue" as const, direction: "credit" as const, amountMinor: params.platformFeeMinor }]
        : []),
      ...(vatMinor > 0
        ? [{ account: "vat_payable" as const, direction: "credit" as const, amountMinor: vatMinor }]
        : []),
      ...(params.netMinor > 0
        ? [{
            account: "driver_available" as const,
            direction: "credit" as const,
            amountMinor: params.netMinor,
            driverId: params.driverId,
          }]
        : []),
    ],
  });
  if (!journal.duplicate && params.netMinor > 0) {
    await tx.driverWallet.upsert({
      where: { driverId: params.driverId },
      create: { driverId: params.driverId, availableMinor: params.netMinor },
      update: { availableMinor: { increment: params.netMinor }, version: { increment: 1 } },
    });
  }
  return { posted: true, duplicate: journal.duplicate, journalReference: journal.reference };
}

export async function adjustWallet(
  tx: Client,
  driverId: string,
  delta: { availableMinor?: number; reservedMinor?: number },
): Promise<void> {
  const available = delta.availableMinor ?? 0;
  const reserved = delta.reservedMinor ?? 0;
  if (!available && !reserved) return;
  const wallet = await tx.driverWallet.findUnique({ where: { driverId } });
  if (!wallet) {
    if (available < 0 || reserved < 0) throw new DriverError(409, "WALLET_MISSING", "This driver has no earnings wallet yet.");
    await tx.driverWallet.create({ data: { driverId, availableMinor: available, reservedMinor: reserved } });
    return;
  }
  const nextAvailable = wallet.availableMinor + available;
  const nextReserved = wallet.reservedMinor + reserved;
  if (nextAvailable < 0 || nextReserved < 0) throw new DriverError(409, "INSUFFICIENT_BALANCE", "The wallet balance is too low for this adjustment.");
  await tx.driverWallet.update({
    where: { driverId },
    data: { availableMinor: nextAvailable, reservedMinor: nextReserved, version: { increment: 1 } },
  });
}

export type PendingEstimate = { pendingMinor: number; trips: number };

/** Collected fares for this driver's unfinished trips. These are not
 *  withdrawable and are computed with the policy in force today. */
export async function pendingEarnings(driverId: string): Promise<PendingEstimate> {
  // City Rides: the passenger has paid, the ride is assigned to this driver or
  // open to them, and it has not completed yet. The posted driver fare is the
  // exact amount completion will release (the tariff snapshot is immutable).
  const cityRides = await db.cityRideBooking.findMany({
    where: {
      driverId,
      paymentStatus: "paid",
      status: { in: ["confirmed", "driver_assigned", "in_progress"] },
    },
    select: { id: true, driverFareMinor: true },
    take: 200,
  });
  const cityRidePendingMinor = cityRides.reduce((sum, ride) => sum + ride.driverFareMinor, 0);
  const cityRideTrips = new Set(cityRides.map((ride) => ride.id)).size;

  const held = await db.ledgerEntry.findMany({
    where: {
      status: "held",
      OR: [
        { booking: { is: { status: { in: ["confirmed", "boarded"] }, trip: { is: { driverId } } } } },
        { airportTransfer: { is: { driverId, status: { in: ["confirmed", "in_progress"] } } } },
      ],
    },
    select: {
      totalAmount: true,
      platformFeeAmount: true,
      homeSurchargeAmount: true,
      vatAmount: true,
      vatMinor: true,
      booking: { select: { id: true, isCharter: true, charterPricingMode: true } },
      airportTransfer: { select: { id: true, serviceFeeAmount: true } },
    },
    take: 200,
  });
  if (!held.length) return { pendingMinor: cityRidePendingMinor, trips: cityRideTrips };
  const policies = await loadApplicablePolicies(db, driverId, new Date());
  const fallback = configFallbackPolicy(
    (await db.platformConfig.findUnique({ where: { id: "main" }, select: { commissionRate: true } }))?.commissionRate ?? 0.1,
  );
  let pendingMinor = cityRidePendingMinor;
  for (const entry of held) {
    if (entry.airportTransfer) {
      pendingMinor += kesToMinor(entry.totalAmount) - (entry.vatMinor || entry.vatAmount * 100) - kesToMinor(entry.airportTransfer.serviceFeeAmount);
      continue;
    }
    if (!entry.booking) continue;
    const policy = pickPolicy(policies, entry.booking.isCharter ? "charter" : "shared") ?? fallback;
    try {
      pendingMinor += computeAllocation({
        fareMinor: kesToMinor(entry.totalAmount),
        surchargeMinor: kesToMinor(entry.homeSurchargeAmount),
        platformFeeMinor: kesToMinor(entry.platformFeeAmount),
        vatMinor: entry.vatMinor || entry.vatAmount * 100,
        // Charters keep an explicit fee line (50/seat at a stage, 7% of the
        // base at a desired location); no commission sits on top of it.
        commissionExempt: entry.booking.isCharter || entry.homeSurchargeAmount > 0,
        isCharter: false,
        policy,
      }).netMinor;
    } catch {
      // A malformed legacy fare must not invent withdrawable money; it is
      // surfaced by reconciliation instead.
    }
  }
  const earningIds = held.map((entry) => entry.booking?.id ?? entry.airportTransfer?.id).filter((id): id is string => !!id);
  return { pendingMinor, trips: new Set(earningIds).size + cityRideTrips };
}

async function policyContext(driverId: string) {
  const [policies, config] = await Promise.all([
    loadApplicablePolicies(db, driverId, new Date()),
    db.platformConfig.findUnique({ where: { id: "main" } }),
  ]);
  return { policies, fallback: configFallbackPolicy(config?.commissionRate ?? 0.1), config };
}

function policyFor(context: Awaited<ReturnType<typeof policyContext>>, isCharter: boolean): ResolvedPolicy {
  return pickPolicy(context.policies, isCharter ? "charter" : "shared") ?? context.fallback;
}

function nairobiDayStart(daysAgo = 0): Date {
  const base = new Date(Date.now() - daysAgo * 86_400_000);
  const date = base.toLocaleDateString("en-CA", { timeZone: "Africa/Nairobi" });
  return new Date(`${date}T00:00:00+03:00`);
}

function nairobiDay(date: Date): string {
  return date.toLocaleDateString("en-CA", { timeZone: "Africa/Nairobi" });
}

export type WalletSnapshot = {
  currency: "KES";
  unit: "minor";
  driverId: string;
  availableMinor: number;
  reservedMinor: number;
  pendingMinor: number;
  processingMinor: number;
  lifetimeEarningsMinor: number;
  totalWithdrawnMinor: number;
  withdrawalsCount: number;
  commissionPaidMinor: number;
  platformFeesPaidMinor: number;
  lastWithdrawal: { reference: string; amountMinor: number; receivedMinor: number; settledAt: string; receipt: string | null } | null;
  destination: {
    status: string;
    version: number;
    masked: string | null;
    accountName: string | null;
    editable: boolean;
  };
  policy: {
    minMinor: number;
    maxMinor: number;
    feeMinor: number;
    dailyLimitMinor: number;
    dailyCount: number;
    usedTodayMinor: number;
    usedTodayCount: number;
    payoutsPaused: boolean;
    livePayoutsEnabled: boolean;
    walletEnabled: boolean;
  };
  serverTime: string;
};

/** Authoritative wallet balances for one driver. */
export async function walletSnapshot(driverId: string): Promise<WalletSnapshot> {
  const driver = await db.driver.findUnique({
    where: { id: driverId },
    select: {
      mpesaNumber: true,
      payoutDestination: { select: { phone: true, accountName: true, status: true, version: true } },
    },
  });
  if (!driver) throw new DriverError(404, "NOT_FOUND", "Driver account not found.");
  const wallet = await driverWallet(driverId);
  const [pending, processing, lifetime, withdrawn, lastWithdrawal, usedToday, config, context, cityRides] = await Promise.all([
    pendingEarnings(driverId),
    db.withdrawal.aggregate({
      where: { driverId, status: { in: ["submitted", "processing"] } },
      _sum: { amountMinor: true },
    }),
    db.earningsAllocation.aggregate({
      where: { driverId, status: "available" },
      _sum: { netMinor: true, commissionMinor: true, platformFeeMinor: true },
    }),
    db.withdrawal.aggregate({
      where: { driverId, status: "succeeded" },
      _sum: { amountMinor: true, receivedMinor: true },
      _count: { id: true },
    }),
    db.withdrawal.findFirst({
      where: { driverId, status: "succeeded" },
      orderBy: { settledAt: "desc" },
      select: { reference: true, amountMinor: true, receivedMinor: true, settledAt: true, id: true },
    }),
    db.withdrawal.findMany({
      where: { driverId, requestedAt: { gte: nairobiDayStart() }, status: { notIn: ["failed", "reversed"] } },
      select: { amountMinor: true },
    }),
    db.platformConfig.findUnique({ where: { id: "main" } }),
    policyContext(driverId),
    db.cityRideBooking.aggregate({
      where: { driverId, paymentStatus: "paid", status: "completed" },
      _sum: { driverFareMinor: true },
      _count: { id: true },
    }),
  ]);
  const receipt = lastWithdrawal
    ? await db.withdrawalAttempt.findFirst({
        where: { withdrawalId: lastWithdrawal.id, state: "succeeded" },
        select: { receipt: true },
      })
    : null;
  const destination = driver.payoutDestination;
  const daraja = await import("@/lib/daraja");
  const credentials = await daraja.resolveDaraja();
  const live = credentials.mode === "live" && daraja.driverPayoutProviderReady(credentials);
  // Policy failures must not hide the balance; the limits simply close.
  const limitsOk = !!config;
  void policyFor(context, false);
  return {
    currency: "KES",
    unit: "minor",
    driverId,
    availableMinor: wallet.availableMinor,
    reservedMinor: wallet.reservedMinor,
    pendingMinor: pending.pendingMinor,
    processingMinor: processing._sum.amountMinor ?? 0,
    lifetimeEarningsMinor: (lifetime._sum.netMinor ?? 0) + (cityRides._sum.driverFareMinor ?? 0),
    totalWithdrawnMinor: withdrawn._sum.amountMinor ?? 0,
    withdrawalsCount: withdrawn._count.id ?? 0,
    commissionPaidMinor: lifetime._sum.commissionMinor ?? 0,
    platformFeesPaidMinor: lifetime._sum.platformFeeMinor ?? 0,
    lastWithdrawal:
      lastWithdrawal && lastWithdrawal.settledAt
        ? {
            reference: lastWithdrawal.reference,
            amountMinor: lastWithdrawal.amountMinor,
            receivedMinor: lastWithdrawal.receivedMinor,
            settledAt: lastWithdrawal.settledAt.toISOString(),
            receipt: receipt?.receipt ?? null,
          }
        : null,
    destination: {
      status: destination?.status ?? "not_configured",
      version: destination?.version ?? 0,
      masked: destination?.phone ? maskPhone(destination.phone) : driver.mpesaNumber ? maskPhone(driver.mpesaNumber) : null,
      accountName: destination?.accountName ?? null,
      editable: true,
    },
    policy: {
      minMinor: config?.withdrawalMinMinor ?? 0,
      maxMinor: config?.withdrawalMaxMinor ?? 0,
      feeMinor: config?.withdrawalFeeMinor ?? 0,
      dailyLimitMinor: config?.withdrawalDailyLimitMinor ?? 0,
      dailyCount: config?.withdrawalDailyCount ?? 0,
      usedTodayMinor: usedToday.reduce((sum, row) => sum + row.amountMinor, 0),
      usedTodayCount: usedToday.length,
      payoutsPaused: config?.payoutsPaused ?? false,
      livePayoutsEnabled: live,
      walletEnabled: limitsOk && (config?.driverWalletEnabled ?? false),
    },
    serverTime: new Date().toISOString(),
  };
}

export type WalletLine = {
  id: string;
  type: "trip_earning" | "withdrawal" | "withdrawal_reversal" | "adjustment" | "commission";
  direction: "credit" | "debit";
  amountMinor: number;
  occurredAt: string;
  reference: string;
  description: string;
  status: string;
  tripId: string | null;
  bookingId: string | null;
  cityRideBookingId: string | null;
  withdrawalId: string | null;
  withdrawalReference: string | null;
  grossMinor: number | null;
  commissionMinor: number | null;
  platformFeeMinor: number | null;
  surchargeMinor: number | null;
  /** The part of the surcharge that actually reached the driver after VAT. */
  surchargeKeepMinor: number | null;
  /** Set only on address drop-offs, so the app can label the line. */
  dropoffAddress: string | null;
  dropoffPin: { latitude: number; longitude: number } | null;
  netMinor: number | null;
  receipt: string | null;
  failureReason: string | null;
};

/** The driver's financial history, straight from the ledger. */
export async function walletTransactions(
  driverId: string,
  url: URL,
): Promise<{ currency: "KES"; unit: "minor"; lines: WalletLine[]; nextCursor: string | null; serverTime: string }> {
  const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit") ?? 20) || 20));
  const cursor = url.searchParams.get("cursor");
  const type = url.searchParams.get("type");
  const status = url.searchParams.get("status");
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  if (cursor) {
    const owned = await db.ledgerPosting.findFirst({
      where: { id: cursor, driverId, accountId: { in: ["driver_available", "driver_reserved"] } },
      select: { id: true },
    });
    if (!owned) throw new DriverError(400, "INVALID_CURSOR", "History cursor is invalid.");
  }
  const range = parseRange(from, to);
  const rows = await db.ledgerPosting.findMany({
    where: {
      driverId,
      accountId: "driver_available",
      ...(range ? { journal: { occurredAt: range } } : {}),
      ...(cursor ? { id: { not: cursor } } : {}),
    },
    include: {
      journal: {
        select: {
          id: true,
          reference: true,
          kind: true,
          description: true,
          occurredAt: true,
          bookingId: true,
          cityRideBookingId: true,
          tripId: true,
          withdrawalId: true,
        },
      },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    take: limit + 1,
  });
  const page = rows.slice(0, limit);
  const bookingIds = page.map((row) => row.journal.bookingId).filter((id): id is string => !!id);
  const cityRideIds = page.map((row) => row.journal.cityRideBookingId).filter((id): id is string => !!id);
  const withdrawalIds = page.map((row) => row.journal.withdrawalId).filter((id): id is string => !!id);
  const cityRides = cityRideIds.length
    ? await db.cityRideBooking.findMany({
        where: { id: { in: cityRideIds } },
        select: { id: true, driverFareMinor: true, accessFeeMinor: true, totalMinor: true },
      })
    : [];
  const cityRideById = new Map(cityRides.map((ride) => [ride.id, ride]));
  const allocations = bookingIds.length
    ? await db.earningsAllocation.findMany({ where: { bookingId: { in: bookingIds }, driverId } })
    : [];
  const withdrawals = withdrawalIds.length
    ? await db.withdrawal.findMany({ where: { id: { in: withdrawalIds }, driverId } })
    : [];
  const attempts = withdrawalIds.length
    ? await db.withdrawalAttempt.findMany({
        where: { withdrawalId: { in: withdrawalIds }, state: "succeeded" },
        select: { withdrawalId: true, receipt: true },
      })
    : [];
  const bookings = bookingIds.length
    ? await db.booking.findMany({
        where: { id: { in: bookingIds } },
        select: { id: true, homePickup: true, homeAddress: true, homeLat: true, homeLng: true },
      })
    : [];
  const bookingById = new Map(bookings.map((booking) => [booking.id, booking]));
  const allocationByBooking = new Map(allocations.map((allocation) => [allocation.bookingId, allocation]));
  const withdrawalById = new Map(withdrawals.map((withdrawal) => [withdrawal.id, withdrawal]));
  const receiptByWithdrawal = new Map(attempts.map((attempt) => [attempt.withdrawalId, attempt.receipt]));
  const lines: WalletLine[] = [];
  for (const row of page) {
    const journal = row.journal;
    const direction = row.direction === "debit" ? "debit" : "credit";
    let line: WalletLine | null = null;
    if (journal.kind === "earnings" && journal.bookingId) {
      const allocation = allocationByBooking.get(journal.bookingId);
      const booking = bookingById.get(journal.bookingId);
      line = {
        id: row.id,
        type: "trip_earning",
        direction,
        amountMinor: row.amountMinor,
        occurredAt: journal.occurredAt.toISOString(),
        reference: journal.reference,
        description: journal.description,
        status: allocation?.status ?? "available",
        tripId: journal.tripId,
        bookingId: journal.bookingId,
        cityRideBookingId: null,
        withdrawalId: null,
        withdrawalReference: null,
        grossMinor: allocation?.fareMinor ?? null,
        commissionMinor: allocation?.commissionMinor ?? null,
        platformFeeMinor: allocation?.platformFeeMinor ?? null,
        surchargeMinor: allocation?.surchargeMinor ?? null,
        surchargeKeepMinor: allocation
          ? driverSurchargeKeepMinor({
              fareMinor: allocation.fareMinor,
              vatMinor: allocation.vatMinor,
              surchargeMinor: allocation.surchargeMinor,
            })
          : null,
        dropoffAddress: booking?.homePickup ? booking.homeAddress : null,
        dropoffPin: booking?.homePickup && booking.homeLat !== null && booking.homeLng !== null
          ? { latitude: booking.homeLat, longitude: booking.homeLng }
          : null,
        netMinor: allocation?.netMinor ?? row.amountMinor,
        receipt: null,
        failureReason: null,
      };
    } else if (journal.kind === "earnings" && journal.cityRideBookingId) {
      // City Ride completion credits the driver's withdrawable balance with the
      // full posted driver fare; the passenger-paid access fee is separate.
      const ride = cityRideById.get(journal.cityRideBookingId);
      line = {
        id: row.id,
        type: "trip_earning",
        direction,
        amountMinor: row.amountMinor,
        occurredAt: journal.occurredAt.toISOString(),
        reference: journal.reference,
        description: journal.description,
        status: "available",
        tripId: journal.tripId,
        bookingId: null,
        cityRideBookingId: journal.cityRideBookingId,
        withdrawalId: null,
        withdrawalReference: null,
        grossMinor: ride?.totalMinor ?? null,
        commissionMinor: 0,
        platformFeeMinor: ride?.accessFeeMinor ?? null,
        surchargeMinor: 0,
        surchargeKeepMinor: null,
        dropoffAddress: null,
        dropoffPin: null,
        netMinor: row.amountMinor,
        receipt: null,
        failureReason: null,
      };
    } else if ((journal.kind === "withdrawal" || journal.kind === "withdrawal_settlement") && journal.withdrawalId) {
      const withdrawal = withdrawalById.get(journal.withdrawalId);
      line = {
        id: row.id,
        type: "withdrawal",
        direction,
        amountMinor: row.amountMinor,
        occurredAt: journal.occurredAt.toISOString(),
        reference: withdrawal?.reference ?? journal.reference,
        description: withdrawal?.failureReason ?? journal.description,
        status: withdrawal?.status ?? "reserved",
        tripId: null,
        bookingId: null,
        cityRideBookingId: null,
        withdrawalId: journal.withdrawalId,
        withdrawalReference: withdrawal?.reference ?? null,
        grossMinor: null,
        commissionMinor: null,
        platformFeeMinor: withdrawal?.feeMinor ?? null,
        surchargeMinor: null,
        surchargeKeepMinor: null,
        dropoffAddress: null,
        dropoffPin: null,
        netMinor: withdrawal?.receivedMinor ?? null,
        receipt: withdrawal ? receiptByWithdrawal.get(withdrawal.id) ?? null : null,
        failureReason: withdrawal?.failureReason ?? null,
      };
    } else if (journal.kind === "reversal" || journal.kind === "adjustment" || journal.kind === "credit") {
      line = {
        id: row.id,
        type: journal.kind === "adjustment" ? "adjustment" : "withdrawal_reversal",
        direction,
        amountMinor: row.amountMinor,
        occurredAt: journal.occurredAt.toISOString(),
        reference: journal.reference,
        description: journal.description,
        status: "completed",
        tripId: journal.tripId,
        bookingId: journal.bookingId,
        cityRideBookingId: journal.cityRideBookingId,
        withdrawalId: journal.withdrawalId,
        withdrawalReference: withdrawalById.get(journal.withdrawalId ?? "")?.reference ?? null,
        grossMinor: null,
        commissionMinor: null,
        platformFeeMinor: null,
        surchargeMinor: null,
        surchargeKeepMinor: null,
        dropoffAddress: null,
        dropoffPin: null,
        netMinor: null,
        receipt: null,
        failureReason: null,
      };
    }
    if (line && (!type || type === "all" || line.type === type) && (!status || status === "all" || line.status === status)) {
      lines.push(line);
    }
  }
  return {
    currency: "KES",
    unit: "minor",
    lines,
    nextCursor: rows.length > limit ? rows[limit - 1].id : null,
    serverTime: new Date().toISOString(),
  };
}

function parseRange(from: string | null, to: string | null): { gte?: Date; lt?: Date } | null {
  if (!from && !to) return null;
  const parse = (value: string, name: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new DriverError(400, "INVALID_DATE", `${name} date is invalid.`);
    const date = new Date(`${value}T00:00:00+03:00`);
    if (!Number.isFinite(date.getTime())) throw new DriverError(400, "INVALID_DATE", `${name} date is invalid.`);
    return date;
  };
  return {
    ...(from ? { gte: parse(from, "From") } : {}),
    ...(to ? { lt: new Date(parse(to, "To").getTime() + 86_400_000) } : {}),
  };
}

export { nairobiDay, nairobiDayStart, policyFor, policyContext };
