import { PrismaClient } from "@prisma/client";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const local = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), ".local");
const expected = "file:./preview.db"; // the generated client targets .local/schema.prisma
if (process.env.DATABASE_URL !== expected || process.env.MIRELI_LOCAL_PREVIEW_DIR !== local ||
    process.env.NODE_ENV !== "development" || process.env.VERCEL || process.env.MIRELI_DEMO_MODE !== "true") {
  throw new Error("Seed refused: only this checkout's synthetic .local/preview.db is allowed.");
}
const db = new PrismaClient();
try {
  // Stable IDs and upserts preserve preview progress; no deletion or production imports.
  await db.platformConfig.upsert({ where: { id: "main" }, update: {}, create: {
    id: "main", adminEmails: JSON.stringify(["mirelisgr001@gmail.com"]), admin2faCode: "LOCAL-ONLY",
  } });
  for (const direction of ["MBA_TO_NBO", "NBO_TO_MBA"]) {
    const arrivalTimes = direction === "MBA_TO_NBO"
      ? ["14:10", "20:18", "03:55"]
      : ["14:00", "20:30", "03:55"];
    for (const [i, time] of ["08:00", "15:00", "22:00"].entries()) {
      const id = `preview-train-${direction}-${i}`;
      await db.train.upsert({ where: { id }, update: { destTime: arrivalTimes[i] }, create: {
        id, name: ["Inter-County", "Express", "Night Train"][i], direction,
        originCode: direction === "MBA_TO_NBO" ? "MTM" : "NTM",
        destCode: direction === "MBA_TO_NBO" ? "NTM" : "MTM",
        originTime: time, destTime: arrivalTimes[i], destDayOffset: i === 2 ? 1 : 0,
      } });
    }
  }
  for (const [i, name] of ["Nyali", "Diani"].entries()) {
    const id = `preview-route-${i}`;
    const routeName = `${i ? "South" : "North"} Coast — ${name} sample route`;
    await db.route.upsert({ where: { id }, update: { name: routeName }, create: {
      id, name: routeName, durationMinutes: i ? 100 : 60, charterPrice: i ? 7000 : 5000,
      stages: { create: [
        { id: `${id}-terminus`, name: "Mombasa Terminus", order: 0, lat: -4.009, lng: 39.601, fare: 0, homeSurcharge: 0 },
        { id: `${id}-stage`, name: `${name} sample meeting point`, order: 1, lat: i ? -4.28 : -4.02, lng: i ? 39.57 : 39.72, fare: i ? 500 : 400, homeSurcharge: 100 },
      ] },
    } });
    await db.driver.upsert({ where: { id: `preview-driver-${i}` }, update: {}, create: {
      id: `preview-driver-${i}`, name: `Sample Driver ${i + 1}`, phone: `+25470000000${i + 1}`,
      mpesaNumber: `+25470000000${i + 1}`, plate: `DEMO ${i + 1}`, cabType: "Sample shuttle", capacity: 10,
    } });
  }
  // Nairobi Terminus side of the SGR line, so preview passengers arriving or
  // departing Nairobi are matched with drivers on that side too.
  for (const [i, name] of ["Westlands", "JKIA"].entries()) {
    const id = `preview-route-nairobi-${i}`;
    const routeName = `Nairobi Terminus ↔ ${name} sample route`;
    await db.route.upsert({ where: { id }, update: { name: routeName }, create: {
      id, name: routeName, durationMinutes: i ? 75 : 45, charterPrice: i ? 6000 : 4500,
      stages: { create: [
        { id: `${id}-terminus`, name: "Nairobi Terminus", order: 0, lat: -1.3538, lng: 36.8983, fare: 0, homeSurcharge: 0 },
        { id: `${id}-stage`, name: `${name} sample meeting point`, order: 1, lat: i ? -1.3192 : -1.2635, lng: i ? 36.9278 : 36.8085, fare: i ? 500 : 400, homeSurcharge: 100 },
      ] },
    } });
  }
  // Production migrations seed the chart of accounts; the SQLite preview is
  // created with db push, so the same accounts are upserted here. Journals
  // reference these rows by foreign key.
  const ledgerAccounts = [
    ["passenger_collections", "M-Pesa passenger collections held in the till", "asset"],
    ["payout_clearing", "Funds in transit to a driver or founder", "asset"],
    ["unsettled_fare_liability", "Passenger fares collected for a service not yet delivered", "liability"],
    ["driver_available", "Driver earnings available to withdraw", "liability"],
    ["driver_reserved", "Driver earnings reserved for an in-flight withdrawal", "liability"],
    ["refund_liability", "Refunds owed to passengers", "liability"],
    ["mireli_commission_revenue", "Mireli commission revenue", "revenue"],
    ["mireli_platform_fees_revenue", "Mireli per-seat booking fees", "revenue"],
    ["mireli_payout_fees_revenue", "Mireli withdrawal fees", "revenue"],
    ["mireli_operating_funds", "Company operating funds and expenses", "equity"],
    ["founder_distributions_payable", "Approved founder distributions payable", "equity"],
    ["operating_expense", "Mireli operating expenses", "expense"],
    ["promotional_fare_expense", "Fares covered by travel credit", "expense"],
    ["vat_payable", "VAT collected and held for remittance", "liability"],
    ["payment_charges_expense", "M-Pesa and bank payment charges", "expense"],
    ["tax_provision", "Tax provisions set aside from profit", "liability"],
    ["company_reserves", "Additional company reserves", "equity"],
  ];
  for (const [id, name, type] of ledgerAccounts) {
    await db.ledgerAccount.upsert({ where: { id }, update: {}, create: { id, name, type } });
  }
  // Local preview only: open the City Ride pilot so the passenger booking flow
  // (quote → confirm → mock M-Pesa → driver matching) can be tried end to end.
  // Production stays closed until an admin approves and enables the service.
  await db.serviceCatalogueEntry.upsert({
    where: { key: "ride" },
    update: { enabled: true, approvalStatus: "approved", updatedBy: "LOCAL PREVIEW SEED" },
    create: {
      key: "ride",
      name: "Mireli Ride",
      description: "Immediate point-to-point city rides with one upfront price shown before you pay.",
      rolloutPhase: 2,
      enabled: true,
      approvalStatus: "approved",
      regionsJson: "[]",
      updatedBy: "LOCAL PREVIEW SEED",
    },
  });
  const activePilotRule = await db.fareRule.findFirst({
    where: { service: "city_ride", active: true, status: "approved" },
  });
  if (!activePilotRule) {
    const latestRule = await db.fareRule.findFirst({
      where: { service: "city_ride" },
      orderBy: { version: "desc" },
      select: { version: true },
    });
    const now = new Date();
    await db.fareRule.create({
      data: {
        service: "city_ride",
        version: (latestRule?.version ?? 0) + 1,
        status: "approved",
        active: true,
        parametersJson: JSON.stringify({
          perKmRateMinor: 10000,
          minimumDriverFareMinor: 25000,
          accessFeeBps: 800,
          minimumAccessFeeMinor: 5000,
          roundingIncrementMinor: 1000,
        }),
        currency: "KES",
        effectiveFrom: now,
        createdBy: "LOCAL PREVIEW SEED",
        approvedBy: "LOCAL PREVIEW SEED",
        approvedAt: now,
        activatedBy: "LOCAL PREVIEW SEED",
        activatedAt: now,
        note: "Local preview synthetic City Ride pilot tariff",
      },
    });
  }
  console.log("Synthetic preview network prepared; existing records preserved.");
} finally { await db.$disconnect(); }
