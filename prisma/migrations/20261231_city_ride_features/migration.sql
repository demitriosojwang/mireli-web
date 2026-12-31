-- Additive City Ride features: priced tiers, cancellations, ratings,
-- masked contact (call requests + chat), live driver marker and share-trip.
-- Existing fares, quotes, bookings and wallets are untouched.

ALTER TABLE "Driver" ADD COLUMN "ratingCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "FareQuote" ADD COLUMN "tier" TEXT NOT NULL DEFAULT 'standard';
ALTER TABLE "LedgerEntry" ADD COLUMN "cityRideBookingId" TEXT;
ALTER TABLE "RefundRecord" ADD COLUMN "cityRideBookingId" TEXT;
CREATE UNIQUE INDEX "LedgerEntry_cityRideBookingId_key" ON "LedgerEntry"("cityRideBookingId");
CREATE INDEX "RefundRecord_cityRideBookingId_idx" ON "RefundRecord"("cityRideBookingId");
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_cityRideBookingId_fkey"
    FOREIGN KEY ("cityRideBookingId") REFERENCES "CityRideBooking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RefundRecord" ADD CONSTRAINT "RefundRecord_cityRideBookingId_fkey"
    FOREIGN KEY ("cityRideBookingId") REFERENCES "CityRideBooking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CityRideBooking"
  ADD COLUMN "tier" TEXT NOT NULL DEFAULT 'standard',
  ADD COLUMN "cancelTier" TEXT,
  ADD COLUMN "cancellationRequestedAt" TIMESTAMP(3),
  ADD COLUMN "cancelledBy" TEXT,
  ADD COLUMN "shareToken" TEXT;

CREATE UNIQUE INDEX "CityRideBooking_shareToken_key" ON "CityRideBooking"("shareToken");

CREATE TABLE "CityRideTier" (
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "seats" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CityRideTier_pkey" PRIMARY KEY ("key")
);

CREATE TABLE "CityRideRating" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "authorRole" TEXT NOT NULL,
    "stars" INTEGER NOT NULL,
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CityRideRating_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CityRideRating_bookingId_authorRole_key" ON "CityRideRating"("bookingId", "authorRole");
CREATE INDEX "CityRideRating_createdAt_idx" ON "CityRideRating"("createdAt");
ALTER TABLE "CityRideRating" ADD CONSTRAINT "CityRideRating_bookingId_fkey"
    FOREIGN KEY ("bookingId") REFERENCES "CityRideBooking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "CityRideMessage" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "senderRole" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'chat',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CityRideMessage_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CityRideMessage_bookingId_createdAt_idx" ON "CityRideMessage"("bookingId", "createdAt");
ALTER TABLE "CityRideMessage" ADD CONSTRAINT "CityRideMessage_bookingId_fkey"
    FOREIGN KEY ("bookingId") REFERENCES "CityRideBooking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "CityRideCallRequest" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "requesterRole" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    CONSTRAINT "CityRideCallRequest_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CityRideCallRequest_bookingId_createdAt_idx" ON "CityRideCallRequest"("bookingId", "createdAt");
ALTER TABLE "CityRideCallRequest" ADD CONSTRAINT "CityRideCallRequest_bookingId_fkey"
    FOREIGN KEY ("bookingId") REFERENCES "CityRideBooking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "CityRidePosition" (
    "bookingId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "accuracyM" DOUBLE PRECISION,
    "bearingDeg" DOUBLE PRECISION,
    "speedMps" DOUBLE PRECISION,
    "recordedAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CityRidePosition_pkey" PRIMARY KEY ("bookingId")
);
CREATE INDEX "CityRidePosition_driverId_recordedAt_idx" ON "CityRidePosition"("driverId", "recordedAt");
ALTER TABLE "CityRidePosition" ADD CONSTRAINT "CityRidePosition_bookingId_fkey"
    FOREIGN KEY ("bookingId") REFERENCES "CityRideBooking"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CityRidePosition" ADD CONSTRAINT "CityRidePosition_driverId_fkey"
    FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Only the standard tier is open by default; other tiers require an approved,
-- active tariff and explicit enablement before any public quote is offered.
INSERT INTO "CityRideTier" ("key", "name", "description", "seats", "enabled", "sortOrder")
VALUES
    ('standard', 'City Ride', 'Everyday point-to-point ride with one upfront price.', 4, true, 1),
    ('comfort', 'City Ride Comfort', 'Extra space and comfort — available when its tariff is approved.', 5, false, 2),
    ('executive', 'City Ride Executive', 'Premium chauffeur ride — available when its tariff is approved.', 4, false, 3)
ON CONFLICT ("key") DO NOTHING;
