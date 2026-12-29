-- Additive migration: automated monthly founder disbursement engine.
-- Adds a versioned founder policy, verified beneficiaries, retention and
-- deduction columns on Settlement, retry columns on FounderDistribution and
-- multiple payout attempts per distribution. No existing row is rewritten.

ALTER TABLE "Settlement"
    ADD COLUMN "paymentChargesMinor" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "taxProvisionsMinor" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "reservesMinor" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "eligibleProfitMinor" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "retentionBps" INTEGER NOT NULL DEFAULT 3000,
    ADD COLUMN "retainedMinor" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "autoClosed" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "FounderDistribution"
    ADD COLUMN "founderKey" TEXT,
    ADD COLUMN "retryCount" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "Withdrawal"
    ADD COLUMN "founderDistributionId" TEXT;
CREATE INDEX "Withdrawal_founderDistributionId_idx" ON "Withdrawal"("founderDistributionId");
CREATE UNIQUE INDEX "Withdrawal_founderDistributionId_idempotencyKey_key" ON "Withdrawal"("founderDistributionId", "idempotencyKey");
ALTER TABLE "Withdrawal" ADD CONSTRAINT "Withdrawal_founderDistributionId_fkey"
    FOREIGN KEY ("founderDistributionId") REFERENCES "FounderDistribution"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "FounderPolicy" (
    "id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "sharesJson" TEXT NOT NULL,
    "retentionBps" INTEGER NOT NULL DEFAULT 3000,
    "disbursementDay" INTEGER NOT NULL DEFAULT 5,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "active" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "secondApproverId" TEXT,
    "approvedAt" TIMESTAMP(3),
    "activatedBy" TEXT,
    "activatedAt" TIMESTAMP(3),
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FounderPolicy_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FounderPolicy_version_key" ON "FounderPolicy"("version");
CREATE INDEX "FounderPolicy_status_active_idx" ON "FounderPolicy"("status", "active");

CREATE TABLE "FounderBeneficiary" (
    "id" TEXT NOT NULL,
    "founderKey" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'mpesa',
    "phone" TEXT,
    "bankName" TEXT,
    "bankCode" TEXT,
    "accountName" TEXT,
    "accountNumber" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending_approval',
    "version" INTEGER NOT NULL DEFAULT 1,
    "requestedBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "secondApproverId" TEXT,
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FounderBeneficiary_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FounderBeneficiary_founderKey_key" ON "FounderBeneficiary"("founderKey");
CREATE INDEX "FounderBeneficiary_status_idx" ON "FounderBeneficiary"("status");

-- Deduction accounts read by the monthly statement.
INSERT INTO "LedgerAccount" ("id", "name", "type") VALUES
    ('payment_charges_expense', 'M-Pesa and bank payment charges', 'expense'),
    ('tax_provision', 'Tax provisions set aside from profit', 'liability'),
    ('company_reserves', 'Additional company reserves', 'equity')
ON CONFLICT ("id") DO NOTHING;

-- Proposed policy: 30% retained, 70% split exactly 50/50 between Mohammed and
-- Demitrios, automatic disbursement on day 5. It starts as a DRAFT, inactive.
INSERT INTO "FounderPolicy"
    ("id", "version", "sharesJson", "retentionBps", "disbursementDay", "status", "active", "createdBy", "note")
VALUES
    ('founder-policy-v1', 1,
     '[{"key":"mohammed","name":"Mohammed","shareBps":5000},{"key":"demitrios","name":"Demitrios","shareBps":5000}]',
     3000, 5, 'draft', false, 'system:migration',
     'Proposed 30% retention and 50/50 split; needs second-administrator approval before activation')
ON CONFLICT ("version") DO NOTHING;
