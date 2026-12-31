-- Mireli Hire: hourly and full-day chauffeured vehicles.
-- Hire reuses the City Ride booking/quote/payment rails but is priced in hours
-- from its own approved FareRule (service "hire"), so each row carries the
-- booked hours it was priced on.
ALTER TABLE "FareQuote" ADD COLUMN "hireHours" INTEGER;
ALTER TABLE "CityRideBooking" ADD COLUMN "hireHours" INTEGER;

-- The hire service is now implemented; it stays draft/disabled until a finance
-- reviewer approves and enables it in the catalogue.
UPDATE "ServiceCatalogueEntry"
   SET "description" = 'Hourly and full-day chauffeured vehicles with included kilometres.'
 WHERE "key" = 'hire';
