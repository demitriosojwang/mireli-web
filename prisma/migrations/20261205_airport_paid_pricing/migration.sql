-- Extend the existing fare ledger to paid airport transfers and exact VAT minor units.
ALTER TABLE "AirportTransfer"
  ADD COLUMN "vehicleCapacity" INTEGER NOT NULL DEFAULT 4,
  ADD COLUMN "distanceMeters" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "fareAmount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "serviceFeeAmount" INTEGER NOT NULL DEFAULT 250,
  ADD COLUMN "vatMinor" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "cancelledAt" TIMESTAMP(3),
  ADD COLUMN "completedAt" TIMESTAMP(3);

ALTER TABLE "Booking" ADD COLUMN "vatMinor" INTEGER NOT NULL DEFAULT 0;
UPDATE "Booking" SET "vatMinor" = "vatAmount" * 100;

ALTER TABLE "LedgerEntry"
  ALTER COLUMN "bookingId" DROP NOT NULL,
  ADD COLUMN "airportTransferId" TEXT,
  ADD COLUMN "vatMinor" INTEGER NOT NULL DEFAULT 0;
UPDATE "LedgerEntry" SET "vatMinor" = "vatAmount" * 100;

ALTER TABLE "RefundRecord"
  ALTER COLUMN "bookingId" DROP NOT NULL,
  ADD COLUMN "airportTransferId" TEXT;

ALTER TABLE "MpesaTransaction"
  ALTER COLUMN "bookingId" DROP NOT NULL,
  ADD COLUMN "airportTransferId" TEXT;

ALTER TABLE "Credit" ADD COLUMN "sourceAirportTransferId" TEXT;
ALTER TABLE "JournalEntry" ADD COLUMN "airportTransferId" TEXT;
ALTER TABLE "EarningsAllocation"
  ALTER COLUMN "tripId" DROP NOT NULL,
  ALTER COLUMN "bookingId" DROP NOT NULL,
  ADD COLUMN "airportTransferId" TEXT,
  ADD COLUMN "vatMinor" INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX "LedgerEntry_airportTransferId_key" ON "LedgerEntry"("airportTransferId");
CREATE INDEX "RefundRecord_airportTransferId_status_idx" ON "RefundRecord"("airportTransferId", "status");
CREATE INDEX "MpesaTransaction_airportTransferId_status_idx" ON "MpesaTransaction"("airportTransferId", "status");
CREATE INDEX "Credit_sourceAirportTransferId_idx" ON "Credit"("sourceAirportTransferId");
CREATE INDEX "JournalEntry_airportTransferId_idx" ON "JournalEntry"("airportTransferId");
CREATE UNIQUE INDEX "EarningsAllocation_airportTransferId_key" ON "EarningsAllocation"("airportTransferId");

ALTER TABLE "LedgerEntry"
  ADD CONSTRAINT "LedgerEntry_airportTransferId_fkey"
  FOREIGN KEY ("airportTransferId") REFERENCES "AirportTransfer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RefundRecord"
  ADD CONSTRAINT "RefundRecord_airportTransferId_fkey"
  FOREIGN KEY ("airportTransferId") REFERENCES "AirportTransfer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MpesaTransaction"
  ADD CONSTRAINT "MpesaTransaction_airportTransferId_fkey"
  FOREIGN KEY ("airportTransferId") REFERENCES "AirportTransfer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Credit"
  ADD CONSTRAINT "Credit_sourceAirportTransferId_fkey"
  FOREIGN KEY ("sourceAirportTransferId") REFERENCES "AirportTransfer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "JournalEntry"
  ADD CONSTRAINT "JournalEntry_airportTransferId_fkey"
  FOREIGN KEY ("airportTransferId") REFERENCES "AirportTransfer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "EarningsAllocation"
  ADD CONSTRAINT "EarningsAllocation_airportTransferId_fkey"
  FOREIGN KEY ("airportTransferId") REFERENCES "AirportTransfer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "LedgerEntry"
  ADD CONSTRAINT "LedgerEntry_exactly_one_owner_check"
  CHECK (num_nonnulls("bookingId", "airportTransferId") = 1);
ALTER TABLE "RefundRecord"
  ADD CONSTRAINT "RefundRecord_exactly_one_owner_check"
  CHECK (num_nonnulls("bookingId", "airportTransferId") = 1);
ALTER TABLE "MpesaTransaction"
  ADD CONSTRAINT "MpesaTransaction_exactly_one_owner_check"
  CHECK (num_nonnulls("bookingId", "airportTransferId") = 1);
ALTER TABLE "EarningsAllocation"
  ADD CONSTRAINT "EarningsAllocation_exactly_one_owner_check"
  CHECK (num_nonnulls("bookingId", "airportTransferId") = 1);

INSERT INTO "LedgerAccount" ("id", "name", "type")
VALUES ('vat_payable', 'VAT collected and held for remittance', 'liability')
ON CONFLICT ("id") DO NOTHING;
