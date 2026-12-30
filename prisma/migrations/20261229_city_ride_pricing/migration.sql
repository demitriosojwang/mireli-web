-- Additive migration: service catalogue, versioned fare rules, city ride quotes
-- and bookings. Existing SGR, airport, finance and driver tables are unchanged.

CREATE TABLE "ServiceCatalogueEntry" (
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "rolloutPhase" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "approvalStatus" TEXT NOT NULL DEFAULT 'draft',
    "regionsJson" TEXT NOT NULL DEFAULT '[]',
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ServiceCatalogueEntry_pkey" PRIMARY KEY ("key")
);

CREATE TABLE "FareRule" (
    "id" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "active" BOOLEAN NOT NULL DEFAULT false,
    "parametersJson" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'KES',
    "effectiveFrom" TIMESTAMP(3),
    "effectiveTo" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "activatedBy" TEXT,
    "activatedAt" TIMESTAMP(3),
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FareRule_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FareRule_service_version_key" ON "FareRule"("service", "version");
CREATE INDEX "FareRule_service_status_active_idx" ON "FareRule"("service", "status", "active");

CREATE TABLE "FareQuote" (
    "id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "ruleVersion" INTEGER NOT NULL,
    "parametersJson" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'KES',
    "distanceMeters" INTEGER NOT NULL,
    "distanceChargeMinor" INTEGER NOT NULL,
    "minimumApplied" BOOLEAN NOT NULL DEFAULT false,
    "driverFareMinor" INTEGER NOT NULL,
    "accessFeeBeforeRoundingMinor" INTEGER NOT NULL,
    "accessFeeMinor" INTEGER NOT NULL,
    "totalMinor" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'quoted',
    "validUntil" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmedAt" TIMESTAMP(3),

    CONSTRAINT "FareQuote_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FareQuote_reference_key" ON "FareQuote"("reference");
CREATE INDEX "FareQuote_status_validUntil_idx" ON "FareQuote"("status", "validUntil");

CREATE TABLE "CityRideBooking" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "passengerId" TEXT,
    "passengerName" TEXT NOT NULL,
    "passengerPhone" TEXT NOT NULL,
    "pickupLabel" TEXT NOT NULL,
    "pickupLat" DOUBLE PRECISION,
    "pickupLng" DOUBLE PRECISION,
    "dropoffLabel" TEXT NOT NULL,
    "dropoffLat" DOUBLE PRECISION,
    "dropoffLng" DOUBLE PRECISION,
    "distanceMeters" INTEGER NOT NULL,
    "ruleId" TEXT NOT NULL,
    "ruleVersion" INTEGER NOT NULL,
    "parametersJson" TEXT NOT NULL,
    "driverFareMinor" INTEGER NOT NULL,
    "accessFeeMinor" INTEGER NOT NULL,
    "totalMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'KES',
    "status" TEXT NOT NULL DEFAULT 'awaiting_payment',
    "paymentStatus" TEXT NOT NULL DEFAULT 'unpaid',
    "driverId" TEXT,
    "paymentReference" TEXT,
    "idempotencyKey" TEXT,
    "paidAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CityRideBooking_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CityRideBooking_code_key" ON "CityRideBooking"("code");
CREATE UNIQUE INDEX "CityRideBooking_quoteId_key" ON "CityRideBooking"("quoteId");
CREATE UNIQUE INDEX "CityRideBooking_idempotencyKey_key" ON "CityRideBooking"("idempotencyKey");
CREATE INDEX "CityRideBooking_status_createdAt_idx" ON "CityRideBooking"("status", "createdAt");
CREATE INDEX "CityRideBooking_passengerId_createdAt_idx" ON "CityRideBooking"("passengerId", "createdAt");
CREATE INDEX "CityRideBooking_driverId_status_idx" ON "CityRideBooking"("driverId", "status");

ALTER TABLE "FareQuote" ADD CONSTRAINT "FareQuote_ruleId_fkey"
    FOREIGN KEY ("ruleId") REFERENCES "FareRule"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CityRideBooking" ADD CONSTRAINT "CityRideBooking_quoteId_fkey"
    FOREIGN KEY ("quoteId") REFERENCES "FareQuote"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CityRideBooking" ADD CONSTRAINT "CityRideBooking_ruleId_fkey"
    FOREIGN KEY ("ruleId") REFERENCES "FareRule"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "JournalEntry" ADD COLUMN "cityRideBookingId" TEXT;
CREATE INDEX "JournalEntry_cityRideBookingId_idx" ON "JournalEntry"("cityRideBookingId");
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_cityRideBookingId_fkey"
    FOREIGN KEY ("cityRideBookingId") REFERENCES "CityRideBooking"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Seed the shared catalogue. Only SGR and Airport are live today; every other
-- service starts disabled and unapproved so public customers never see it.
INSERT INTO "ServiceCatalogueEntry"
    ("key", "name", "description", "rolloutPhase", "enabled", "approvalStatus", "regionsJson")
VALUES
    ('sgr', 'Mireli SGR', 'Existing train-anchored SGR transfers and shared stage rides.', 1, true, 'approved', '["Mombasa","Likoni","Nyali","Bamburi","Shanzu","Mtwapa","Diani"]'),
    ('airport', 'Mireli Airport', 'Existing private airport transfers and airport shuttle slots.', 1, true, 'approved', '["Mombasa","Likoni","Nyali","Bamburi","Shanzu","Mtwapa","Diani"]'),
    ('ride', 'Mireli Ride', 'Immediate point-to-point city rides with one upfront price shown before you pay.', 2, false, 'draft', '[]'),
    ('reserve', 'Mireli Reserve', 'Scheduled private rides, advance reservations, guest and return bookings.', 2, false, 'draft', '[]'),
    ('hire', 'Mireli Hire', 'Hourly and full-day chauffeured vehicles with included hours, kilometres and excess charges.', 2, false, 'draft', '[]'),
    ('shuttle', 'Mireli Shuttle', 'Scheduled shared vehicle routes sold per seat with stops, capacity and occupancy.', 3, false, 'draft', '[]'),
    ('executive', 'Mireli Executive', 'Premium transfers with professional eligible drivers.', 3, false, 'draft', '[]'),
    ('events', 'Mireli Events', 'Group transport with multiple vehicles and custom quotations.', 2, false, 'draft', '[]'),
    ('tours', 'Mireli Tours', 'Excursions, tourism itineraries and approved tour operator packages.', 3, false, 'draft', '[]'),
    ('business', 'Mireli Business', 'Company accounts, staff transport, approvals, spending limits, invoices and reporting.', 3, false, 'draft', '[]'),
    ('partners', 'Mireli Partners', 'Hotel, Airbnb and travel-agency booking links, QR codes and referral reconciliation.', 2, false, 'draft', '[]'),
    ('intercity', 'Mireli Intercity', 'Licensed operator schedules, ticket availability and seat reservations.', 4, false, 'draft', '[]'),
    ('delivery', 'Mireli Delivery', 'Permitted parcel and document booking, delivery confirmation and tracking.', 4, false, 'draft', '[]'),
    ('fleet', 'Mireli Fleet', 'Operator vehicle and driver management, scheduling, utilisation and earnings analytics.', 4, false, 'draft', '[]')
ON CONFLICT ("key") DO NOTHING;

-- Draft pilot City Ride rule from the co-founder spreadsheet. It is a DRAFT and
-- inactive, so no passenger quote can use it until a finance reviewer approves
-- and activates it. Values are integer minor units (KSh x 100).
INSERT INTO "FareRule"
    ("id", "service", "version", "status", "active", "parametersJson", "currency", "createdBy", "note")
VALUES
    ('fare-rule-city-ride-v1', 'city_ride', 1, 'draft', false,
     '{"perKmRateMinor":10000,"minimumDriverFareMinor":25000,"accessFeeBps":800,"minimumAccessFeeMinor":5000,"roundingIncrementMinor":1000}',
     'KES', 'system:migration', 'Draft pilot tariff from Mireli_City_Rides_Breakdown.xlsx; awaiting approval')
ON CONFLICT ("service", "version") DO NOTHING;
