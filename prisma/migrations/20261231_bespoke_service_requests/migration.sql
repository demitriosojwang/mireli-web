-- Bespoke services: request -> quote -> accept -> pay.
-- Events, Tours, Business, Partners, Intercity and Delivery are arranged by
-- quotation rather than a fixed tariff.
CREATE TABLE "ServiceRequest" (
    "id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "passengerId" TEXT,
    "contactName" TEXT NOT NULL,
    "contactPhone" TEXT NOT NULL,
    "contactEmail" TEXT,
    "detailsJson" TEXT NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'submitted',
    "quotedMinor" INTEGER,
    "quoteNote" TEXT,
    "quotedBy" TEXT,
    "quotedAt" TIMESTAMP(3),
    "acceptedAt" TIMESTAMP(3),
    "customerNote" TEXT,
    "paymentStatus" TEXT NOT NULL DEFAULT 'unpaid',
    "paymentReference" TEXT,
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ServiceRequest_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ServiceRequest_reference_key" ON "ServiceRequest"("reference");
CREATE INDEX "ServiceRequest_service_status_createdAt_idx" ON "ServiceRequest"("service", "status", "createdAt");
CREATE INDEX "ServiceRequest_passengerId_createdAt_idx" ON "ServiceRequest"("passengerId", "createdAt");

-- Payment for a quoted service request rides the shared M-Pesa transaction.
ALTER TABLE "MpesaTransaction" ADD COLUMN "serviceRequestId" TEXT;
CREATE INDEX "MpesaTransaction_serviceRequestId_status_idx" ON "MpesaTransaction"("serviceRequestId", "status");
ALTER TABLE "MpesaTransaction" ADD CONSTRAINT "MpesaTransaction_serviceRequestId_fkey"
    FOREIGN KEY ("serviceRequestId") REFERENCES "ServiceRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- These six services are now implemented; they stay draft/disabled until a
-- finance reviewer approves and enables each one in the catalogue.
UPDATE "ServiceCatalogueEntry"
   SET "description" = CASE "key"
     WHEN 'events'    THEN 'Group transport with multiple vehicles and a quotation.'
     WHEN 'tours'     THEN 'Excursions and tourism itineraries, quoted per trip.'
     WHEN 'business'  THEN 'Company accounts and staff transport, quoted per contract.'
     WHEN 'partners'  THEN 'Hotel, Airbnb and travel-agency referrals, quoted per agreement.'
     WHEN 'intercity' THEN 'Intercity travel, quoted per journey request.'
     WHEN 'delivery'  THEN 'Parcel and document delivery, quoted per request.'
     ELSE "description"
   END
 WHERE "key" IN ('events', 'tours', 'business', 'partners', 'intercity', 'delivery');
