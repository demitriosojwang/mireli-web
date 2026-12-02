-- Apply the owner-approved hailed platform fee and persist the customer's
-- chosen charter address pin so the assigned driver receives the exact place.
ALTER TABLE "PlatformConfig" ALTER COLUMN "bookingFeeAmount" SET DEFAULT 50;
UPDATE "PlatformConfig" SET "bookingFeeAmount" = 50 WHERE "id" = 'main';

ALTER TABLE "Booking"
ADD COLUMN "homeLat" DOUBLE PRECISION,
ADD COLUMN "homeLng" DOUBLE PRECISION,
ADD COLUMN "charterPricingMode" TEXT;
