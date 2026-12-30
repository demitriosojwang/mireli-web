import { describe, expect, it, vi } from "vitest";
import { postCityRideCollection, postCityRideCompletion } from "@/lib/city-rides/ledger";

type CapturedJournal = {
  id: string;
  reference: string;
  sourceKey: string;
  kind: string;
  cityRideBookingId: string | null;
  postings: { accountId: string; direction: string; amountMinor: number; driverId: string | null }[];
};

function fakeTx(updateCount = 1) {
  const journals = new Map<string, CapturedJournal>();
  let counter = 0;
  const tx = {
    journalEntry: {
      findUnique: vi.fn(async ({ where }: { where: { sourceKey: string } }) => {
        const found = journals.get(where.sourceKey);
        return found ? { id: found.id, reference: found.reference } : null;
      }),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        counter += 1;
        const record: CapturedJournal = {
          id: `journal-${counter}`,
          reference: `JRN-TEST-${counter}`,
          sourceKey: data.sourceKey as string,
          kind: data.kind as string,
          cityRideBookingId: (data.cityRideBookingId as string | null) ?? null,
          postings: (data.postings as { create: CapturedJournal["postings"] }).create,
        };
        journals.set(record.sourceKey, record);
        return { id: record.id, reference: record.reference };
      }),
    },
    cityRideBooking: {
      updateMany: vi.fn(async () => ({ count: updateCount })),
    },
    driverWallet: {
      upsert: vi.fn(async () => ({})),
    },
  };
  return { tx, journals };
}

const booking = {
  id: "crb-1",
  driverFareMinor: 70_000,
  accessFeeMinor: 6_000,
  totalMinor: 76_000,
  status: "awaiting_payment",
  paymentStatus: "unpaid",
};

describe("City Ride booking-linked ledger", () => {
  it("posts a balanced collection journal for all three agreed figures", async () => {
    const { tx, journals } = fakeTx();
    const result = await postCityRideCollection(tx as never, {
      booking,
      paymentReference: "SIM-REF-001",
      occurredAt: new Date("2026-12-29T10:00:00Z"),
    });
    expect(result.duplicate).toBe(false);
    expect(journals.size).toBe(1);
    const journal = [...journals.values()][0];
    expect(journal.kind).toBe("collection");
    expect(journal.sourceKey).toBe("city_ride:collection:crb-1");
    expect(journal.cityRideBookingId).toBe("crb-1");
    expect(journal.postings).toEqual([
      { accountId: "passenger_collections", direction: "debit", amountMinor: 76_000, driverId: null },
      { accountId: "unsettled_fare_liability", direction: "credit", amountMinor: 76_000, driverId: null },
    ]);
    expect(tx.cityRideBooking.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "crb-1", status: "awaiting_payment", paymentStatus: "unpaid" },
      data: expect.objectContaining({ status: "confirmed", paymentStatus: "paid", paymentReference: "SIM-REF-001" }),
    }));
  });

  it("splits completion into the driver fare and the gross Mireli access fee", async () => {
    const { tx, journals } = fakeTx();
    const paid = { ...booking, status: "confirmed", paymentStatus: "paid" };
    await postCityRideCompletion(tx as never, {
      booking: paid,
      driverId: "driver-1",
      occurredAt: new Date("2026-12-29T11:00:00Z"),
    });
    const journal = [...journals.values()][0];
    expect(journal.kind).toBe("earnings");
    expect(journal.sourceKey).toBe("city_ride:earnings:crb-1");
    expect(journal.postings).toEqual([
      { accountId: "unsettled_fare_liability", direction: "debit", amountMinor: 76_000, driverId: null },
      { accountId: "driver_available", direction: "credit", amountMinor: 70_000, driverId: "driver-1" },
      { accountId: "mireli_platform_fees_revenue", direction: "credit", amountMinor: 6_000, driverId: null },
    ]);
    const debits = journal.postings.filter((p) => p.direction === "debit").reduce((s, p) => s + p.amountMinor, 0);
    const credits = journal.postings.filter((p) => p.direction === "credit").reduce((s, p) => s + p.amountMinor, 0);
    expect(debits).toBe(credits);
    expect(tx.cityRideBooking.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "completed", driverId: "driver-1" }),
    }));
    // Completion materializes the driver wallet from the same transaction.
    expect(tx.driverWallet.upsert).toHaveBeenCalledWith({
      where: { driverId: "driver-1" },
      create: { driverId: "driver-1", availableMinor: 70_000 },
      update: { availableMinor: { increment: 70_000 }, version: { increment: 1 } },
    });
  });

  it("never moves the driver wallet on a duplicated completion journal", async () => {
    const { tx } = fakeTx();
    const paid = { ...booking, status: "confirmed", paymentStatus: "paid" };
    await postCityRideCompletion(tx as never, { booking: paid, driverId: "driver-1" });
    // Second call sees the existing idempotent journal and must not credit again.
    await postCityRideCompletion(tx as never, { booking: paid, driverId: "driver-1" });
    expect(tx.driverWallet.upsert).toHaveBeenCalledTimes(1);
  });

  it("refuses to complete an unpaid ride or post mismatched figures", async () => {
    const { tx, journals } = fakeTx();
    await expect(postCityRideCompletion(tx as never, { booking, driverId: "driver-1" }))
      .rejects.toMatchObject({ code: "BOOKING_NOT_PAID" });
    await expect(postCityRideCollection(tx as never, {
      booking: { ...booking, totalMinor: 75_000 },
      paymentReference: "SIM-REF-002",
    })).rejects.toMatchObject({ code: "UNBALANCED_BOOKING" });
    expect(journals.size).toBe(0);
  });

  it("does not double-confirm when the booking state already moved", async () => {
    const { tx } = fakeTx(0);
    await expect(postCityRideCollection(tx as never, {
      booking,
      paymentReference: "SIM-REF-003",
    })).rejects.toMatchObject({ code: "BOOKING_STATE_CHANGED" });
  });
});
