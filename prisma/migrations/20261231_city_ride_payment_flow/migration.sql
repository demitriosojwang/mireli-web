-- Additive: link City Ride bookings to the existing M-Pesa transaction flow.
ALTER TABLE "MpesaTransaction" ADD COLUMN "cityRideBookingId" TEXT;

CREATE INDEX "MpesaTransaction_cityRideBookingId_status_idx" ON "MpesaTransaction"("cityRideBookingId", "status");

ALTER TABLE "MpesaTransaction" ADD CONSTRAINT "MpesaTransaction_cityRideBookingId_fkey"
    FOREIGN KEY ("cityRideBookingId") REFERENCES "CityRideBooking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
