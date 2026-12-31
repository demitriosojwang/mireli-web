-- Mireli Reserve: scheduled private rides reuse the City Ride engine.
-- A quote/booking with scheduledFor set is a reservation; null stays an immediate ride.
ALTER TABLE "CityRideBooking" ADD COLUMN "scheduledFor" TIMESTAMP(3);
ALTER TABLE "FareQuote" ADD COLUMN "scheduledFor" TIMESTAMP(3);

CREATE INDEX "CityRideBooking_scheduledFor_idx" ON "CityRideBooking"("scheduledFor");

-- The reserve service is now implemented; it stays draft/disabled until a
-- finance reviewer approves and enables it in the catalogue.
UPDATE "ServiceCatalogueEntry"
   SET "description" = 'Scheduled private rides with a pickup time you choose.'
 WHERE "key" = 'reserve';
