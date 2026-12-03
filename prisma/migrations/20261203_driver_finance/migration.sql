-- Driver earnings wallet, double-entry ledger, commission policies,
-- driver-initiated withdrawals and monthly company settlements.
--
-- Money is stored in integer minor units (KSh × 100). The ledger is
-- append-only: corrections are compensating journals, never updates.

-- ─── Commission policies ────────────────────────────────────────────────────

CREATE TABLE "CommissionPolicy" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'percentage',
    "rateBps" INTEGER NOT NULL DEFAULT 0,
    "fixedAmountMinor" INTEGER NOT NULL DEFAULT 0,
    "driverId" TEXT,
    "vehicleCategory" TEXT,
    "promotional" BOOLEAN NOT NULL DEFAULT false,
    "effectiveFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effectiveTo" TIMESTAMP(3),
    "supersededAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommissionPolicy_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CommissionPolicy_effectiveFrom_effectiveTo_idx" ON "CommissionPolicy"("effectiveFrom", "effectiveTo");
CREATE INDEX "CommissionPolicy_driverId_effectiveFrom_idx" ON "CommissionPolicy"("driverId", "effectiveFrom");

-- ─── Chart of accounts ─────────────────────────────────────────────────────

CREATE TABLE "LedgerAccount" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerAccount_pkey" PRIMARY KEY ("id")
);

INSERT INTO "LedgerAccount" ("id", "name", "type") VALUES
    ('passenger_collections', 'M-Pesa passenger collections held in the till', 'asset'),
    ('payout_clearing', 'Funds in transit to a driver or founder', 'asset'),
    ('unsettled_fare_liability', 'Passenger fares collected for a service not yet delivered', 'liability'),
    ('driver_available', 'Driver earnings available to withdraw', 'liability'),
    ('driver_reserved', 'Driver earnings reserved for an in-flight withdrawal', 'liability'),
    ('refund_liability', 'Refunds owed to passengers', 'liability'),
    ('mireli_commission_revenue', 'Mireli commission revenue', 'revenue'),
    ('mireli_platform_fees_revenue', 'Mireli per-seat booking fees', 'revenue'),
    ('mireli_payout_fees_revenue', 'Mireli withdrawal fees', 'revenue'),
    ('mireli_operating_funds', 'Company operating funds and expenses', 'equity'),
    ('founder_distributions_payable', 'Approved founder distributions payable', 'equity'),
    ('operating_expense', 'Mireli operating expenses', 'expense'),
    ('promotional_fare_expense', 'Fares covered by travel credit', 'expense')
ON CONFLICT ("id") DO NOTHING;

-- The engine resolves the policy applicable to a completed trip and copies it
-- onto the allocation, so later rate changes never rewrite history.
INSERT INTO "CommissionPolicy"
    ("id", "name", "kind", "rateBps", "fixedAmountMinor", "vehicleCategory",
     "promotional", "effectiveFrom", "createdBy", "note")
SELECT
    'policy-default-charter',
    'Charter commission (seeded from platform configuration)',
    'percentage',
    ROUND("commissionRate" * 10000)::int,
    0,
    'charter',
    false,
    CURRENT_TIMESTAMP,
    'system',
    'Seeded from the existing commission rate at migration time. Supersede it to change the rate.'
FROM "PlatformConfig"
WHERE "id" = 'main'
ON CONFLICT ("id") DO NOTHING;

-- ─── Immutable double-entry journal ────────────────────────────────────────

CREATE TABLE "JournalEntry" (
    "id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "actorId" TEXT NOT NULL,
    "actorRole" TEXT NOT NULL,
    "bookingId" TEXT,
    "tripId" TEXT,
    "withdrawalId" TEXT,
    "settlementId" TEXT,
    "reversalOfId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JournalEntry_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "JournalEntry_reference_key" ON "JournalEntry"("reference");
CREATE UNIQUE INDEX "JournalEntry_sourceKey_key" ON "JournalEntry"("sourceKey");
CREATE INDEX "JournalEntry_kind_occurredAt_idx" ON "JournalEntry"("kind", "occurredAt");
CREATE INDEX "JournalEntry_occurredAt_idx" ON "JournalEntry"("occurredAt");

CREATE TABLE "LedgerPosting" (
    "id" TEXT NOT NULL,
    "journalId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "driverId" TEXT,
    "direction" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerPosting_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "LedgerPosting_accountId_driverId_idx" ON "LedgerPosting"("accountId", "driverId");
CREATE INDEX "LedgerPosting_journalId_idx" ON "LedgerPosting"("journalId");

ALTER TABLE "LedgerPosting" ADD CONSTRAINT "LedgerPosting_journalId_fkey"
    FOREIGN KEY ("journalId") REFERENCES "JournalEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LedgerPosting" ADD CONSTRAINT "LedgerPosting_accountId_fkey"
    FOREIGN KEY ("accountId") REFERENCES "LedgerAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── Driver wallet & earnings allocations ──────────────────────────────────

CREATE TABLE "DriverWallet" (
    "driverId" TEXT NOT NULL,
    "availableMinor" INTEGER NOT NULL DEFAULT 0,
    "reservedMinor" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DriverWallet_pkey" PRIMARY KEY ("driverId")
);

ALTER TABLE "DriverWallet" ADD CONSTRAINT "DriverWallet_driverId_fkey"
    FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "EarningsAllocation" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "fareMinor" INTEGER NOT NULL,
    "surchargeMinor" INTEGER NOT NULL DEFAULT 0,
    "platformFeeMinor" INTEGER NOT NULL DEFAULT 0,
    "commissionMinor" INTEGER NOT NULL DEFAULT 0,
    "netMinor" INTEGER NOT NULL,
    "commissionPolicyId" TEXT,
    "commissionRateBps" INTEGER NOT NULL DEFAULT 0,
    "policySnapshot" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" TIMESTAMP(3),

    CONSTRAINT "EarningsAllocation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EarningsAllocation_bookingId_key" ON "EarningsAllocation"("bookingId");
CREATE INDEX "EarningsAllocation_driverId_createdAt_idx" ON "EarningsAllocation"("driverId", "createdAt");
CREATE INDEX "EarningsAllocation_tripId_idx" ON "EarningsAllocation"("tripId");

ALTER TABLE "EarningsAllocation" ADD CONSTRAINT "EarningsAllocation_driverId_fkey"
    FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── Withdrawals & provider attempts ──────────────────────────────────────

CREATE TABLE "Withdrawal" (
    "id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'driver',
    "driverId" TEXT,
    "amountMinor" INTEGER NOT NULL,
    "feeMinor" INTEGER NOT NULL DEFAULT 0,
    "receivedMinor" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'requested',
    "idempotencyKey" TEXT,
    "destinationPhone" TEXT NOT NULL,
    "destinationId" TEXT,
    "destinationVersion" INTEGER,
    "failureReason" TEXT,
    "reviewNote" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reservedAt" TIMESTAMP(3),
    "submittedAt" TIMESTAMP(3),
    "settledAt" TIMESTAMP(3),
    "reversedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Withdrawal_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Withdrawal_reference_key" ON "Withdrawal"("reference");
CREATE UNIQUE INDEX "Withdrawal_driverId_idempotencyKey_key" ON "Withdrawal"("driverId", "idempotencyKey");
CREATE INDEX "Withdrawal_driverId_requestedAt_idx" ON "Withdrawal"("driverId", "requestedAt");
CREATE INDEX "Withdrawal_status_requestedAt_idx" ON "Withdrawal"("status", "requestedAt");

ALTER TABLE "Withdrawal" ADD CONSTRAINT "Withdrawal_driverId_fkey"
    FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "WithdrawalAttempt" (
    "id" TEXT NOT NULL,
    "withdrawalId" TEXT NOT NULL,
    "callbackHash" TEXT NOT NULL,
    "receiverPhone" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'submitted',
    "conversationId" TEXT,
    "originatorId" TEXT,
    "receipt" TEXT,
    "resultCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WithdrawalAttempt_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WithdrawalAttempt_callbackHash_key" ON "WithdrawalAttempt"("callbackHash");
CREATE UNIQUE INDEX "WithdrawalAttempt_conversationId_key" ON "WithdrawalAttempt"("conversationId");
CREATE UNIQUE INDEX "WithdrawalAttempt_originatorId_key" ON "WithdrawalAttempt"("originatorId");
CREATE UNIQUE INDEX "WithdrawalAttempt_receipt_key" ON "WithdrawalAttempt"("receipt");
CREATE INDEX "WithdrawalAttempt_withdrawalId_state_idx" ON "WithdrawalAttempt"("withdrawalId", "state");

ALTER TABLE "WithdrawalAttempt" ADD CONSTRAINT "WithdrawalAttempt_withdrawalId_fkey"
    FOREIGN KEY ("withdrawalId") REFERENCES "Withdrawal"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── Monthly settlements & founder distributions ──────────────────────────

CREATE TABLE "Settlement" (
    "id" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "collectedMinor" INTEGER NOT NULL DEFAULT 0,
    "driverEarningsMinor" INTEGER NOT NULL DEFAULT 0,
    "commissionMinor" INTEGER NOT NULL DEFAULT 0,
    "feesMinor" INTEGER NOT NULL DEFAULT 0,
    "payoutsMinor" INTEGER NOT NULL DEFAULT 0,
    "refundsMinor" INTEGER NOT NULL DEFAULT 0,
    "operatingExpensesMinor" INTEGER NOT NULL DEFAULT 0,
    "distributableMinor" INTEGER NOT NULL DEFAULT 0,
    "driverLiabilityMinor" INTEGER NOT NULL DEFAULT 0,
    "companyCashMinor" INTEGER NOT NULL DEFAULT 0,
    "providerFundsVerified" BOOLEAN NOT NULL DEFAULT false,
    "closedAt" TIMESTAMP(3),
    "closedBy" TEXT,
    "approvedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Settlement_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Settlement_period_key" ON "Settlement"("period");

CREATE TABLE "FounderDistribution" (
    "id" TEXT NOT NULL,
    "settlementId" TEXT NOT NULL,
    "ownerName" TEXT NOT NULL,
    "shareBps" INTEGER NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "payoutPhone" TEXT,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "secondApproverId" TEXT,
    "withdrawalId" TEXT,
    "paidAt" TIMESTAMP(3),
    "failureReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FounderDistribution_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FounderDistribution_settlementId_ownerName_key" ON "FounderDistribution"("settlementId", "ownerName");
CREATE UNIQUE INDEX "FounderDistribution_withdrawalId_key" ON "FounderDistribution"("withdrawalId");

ALTER TABLE "FounderDistribution" ADD CONSTRAINT "FounderDistribution_settlementId_fkey"
    FOREIGN KEY ("settlementId") REFERENCES "Settlement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── Platform configuration ──────────────────────────────────────────────

ALTER TABLE "PlatformConfig" ADD COLUMN "driverWalletEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "PlatformConfig" ADD COLUMN "payoutsPaused" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PlatformConfig" ADD COLUMN "withdrawalMinMinor" INTEGER NOT NULL DEFAULT 10000;
ALTER TABLE "PlatformConfig" ADD COLUMN "withdrawalMaxMinor" INTEGER NOT NULL DEFAULT 5000000;
ALTER TABLE "PlatformConfig" ADD COLUMN "withdrawalFeeMinor" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "PlatformConfig" ADD COLUMN "withdrawalDailyLimitMinor" INTEGER NOT NULL DEFAULT 10000000;
ALTER TABLE "PlatformConfig" ADD COLUMN "withdrawalDailyCount" INTEGER NOT NULL DEFAULT 3;
ALTER TABLE "PlatformConfig" ADD COLUMN "founderSharesJson" TEXT NOT NULL DEFAULT '[]';
ALTER TABLE "PlatformConfig" ADD COLUMN "settlementDay" INTEGER NOT NULL DEFAULT 1;
