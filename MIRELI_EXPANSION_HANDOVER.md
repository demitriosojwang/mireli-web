# Mireli expansion handover — checkpoint 2 (30 December 2026)

Checkpoint 2 adds the automated monthly founder disbursement workflow. The
earlier City Ride pricing and service catalogue work in checkpoint 1 is kept
intact below.

## City Ride payment and driver completion wiring (checkpoint 3)

- Passenger payment: `POST /api/city-rides/bookings/[id]` with `{ action: "pay", phone }`
  starts the existing M-Pesa STK flow; `{ action: "verify" }` polls the provider and
  confirms the booking. `MpesaTransaction` now has an additive `cityRideBookingId`
  link (migration `20261231_city_ride_payment_flow`). The pay/verify route handler
  and service functions are exercised only in an in-memory simulation with mock
  Daraja.
- `confirmCityRidePayment` checks the confirmed transaction id, booking id and
  amount, then calls `postCityRideCollection` inside the transaction. The shared
  STK callback (`/api/pay/mpesa/callback`), verify route and nightly reconciliation
  sweep call it.
- Driver flow: the catch-all driver route handles `GET /api/v1/driver/city-rides`
  (lists an eligible driver's assigned paid City Rides and open paid requests) and
  `POST /api/v1/driver/city-rides/[id]/commands` (`accept`, `start`, `complete`).
  Completion calls `postCityRideCompletion` inside the transaction. The driver
  service functions are tested in memory; the HTTP route handler for these two
  driver paths is not directly tested.
- `ride` is now marked implemented in the service catalogue code. The migration
  still seeds it draft/disabled, so public quotes and bookings stay closed until a
  finance reviewer approves and enables it in **Admin → Pricing → Shared service
  catalogue** for the controlled pilot. Admin route tests cover approving and
  enabling `ride`, and refusing an unimplemented service.
- The public quote/booking path has HTTP route tests with a mocked database and an
  approved/enabled `ride` entry: quote on an approved active tariff, booking
  snapshot, idempotent retry, expired quote, double-booking rejection, sign-in
  requirement and listing. These tests do not use a live database or browser.
- Driver wallet materialization/withdrawals are still not linked to City Ride
  earnings; only the ledger journal and booking state are updated here.
- Tests: `tests/city-ride-payment-simulation.test.ts` and
  `tests/city-ride-driver-completion.test.ts` use a marked in-memory simulation
  (mock Daraja, `SIM...` receipts, no real money). They verify STK start, verify
  (including repair when a callback wins the CAS race), the pay/verify route,
  signed callback, duplicate callback, mismatched amount, failed prompt, driver
  listing and accept/start/complete with the real ledger posting functions.
- Review fixes: bookings now require a signed-in passenger; booking creation locks
  the rule advisory lock and `FareQuote` row, checks idempotency key ownership and
  returns the first booking on retries; rule mutations serialize with the same
  advisory lock; invalid stored tariff data returns `TARIFF_INVALID` instead of
  `INVALID_DISTANCE`; `actorName` was removed from ledger helper inputs because it
  was unused. `tests/city-ride-booking.test.ts` covers these quote/booking paths
  with a mocked database.
- Not done: migration not applied to a database; no browser run, no live M-Pesa
  request and no real money movement.

## Automated monthly founder disbursements (checkpoint 2)

### Rules and calculation

- Founders are fixed: **Mohammed 50% / Demitrios 50%** of approved distributable
  profit. No API action can set a different split or founder names.
- Eligible profit = commission revenue + platform fee revenue − operating
  expenses − payment charges − tax provisions − company reserves. Driver
  earnings, driver payables and unsettled passenger fares are never part of it.
- Retention comes from the active approved `FounderPolicy` (draft v1 seeds 30%,
  disbursement day 5, inactive). Distributable = eligible profit − retained.
- Allocation works in whole shillings, rounds each founder down to equal whole
  shillings, and retains any indivisible remainder transparently.
  - Directive example: KSh 230,000 eligible → KSh 69,000 retained, KSh 161,000
    distributable → KSh 80,500 each.
- Monthly schedule (Kenya time): previous month auto-closes at month-end,
  reconciliation window on days 1–3, approval window day 4, automatic settlement
  from day 5 when every gate is open. If eligible profit is zero, neither
  founder is paid and the statement explains why.

### Governance

- `FounderPolicy` versions: draft → approved (different listed administrator plus
  listed second approver) → active. Only one policy is active; retirement keeps
  history immutable. Legacy `PlatformConfig.founderSharesJson` no longer drives
  settlement and changes through the controls API return
  `409 FOUNDER_POLICY_GOVERNED`.
- `FounderBeneficiary` per founder: any change sets `pending_approval` and must
  be approved by a different listed administrator. Accounts are masked in the
  console. Bank accounts use the bank payout adapter in `src/lib/finance/bank-payout.ts`
  (`business_one` or `bank_transfer`). Sandbox mode is allowed only in local demo
  or tests and is tested in `tests/founder-bank-payout.test.ts`. Live bank payouts
  stay blocked as `BANK_TRANSFER_NOT_CONFIGURED` until all `MIRELI_BANK_PAYOUT_*`
  credentials, rules approval, `MIRELI_BANK_PAYOUTS_ENABLED=true` and
  `MPESA_LIVE_PAYOUTS_ENABLED=true` are set. No real provider contract was verified
  or called, and no live bank payout was run.
- Ledger accounts added: `payment_charges_expense`, `tax_provision` (liability,
  restricted cash) and `company_reserves` (equity). Settlement close stores all
  deduction figures, retention, retained amount, eligible profit and pool.

### Automatic payment safety

`runMonthlyFounderSettlement` is pure-planned first and only then calls
`payDistribution` for eligible entitlements. Gates, all required:

1. Approved active 50/50 policy matches the statement figures.
2. Settlement `distributed` (second-admin approved) and `providerFundsVerified`.
3. Kenya date on/after the policy disbursement day (normally 5).
4. Cleared company cash ≥ distributable pool.
5. `MIRELI_FOUNDER_SETTLEMENT_AUTOMATION=true` (scheduler flag; the scheduler
   runs in `src/instrumentation.ts`), `MIRELI_FOUNDER_AUTO_DISBURSEMENTS_ENABLED=true`
   and `MPESA_LIVE_PAYOUTS_ENABLED=true`; payouts not paused.
6. Approved M-Pesa beneficiary for that founder, or an approved bank beneficiary
   with the bank payout adapter ready under its gates.

If one founder succeeds and the other fails, the paid founder is skipped, the
failed founder's entitlement stays recorded and only that founder is retried
through the existing withdrawal idempotency key. In-flight, unknown or delayed
payouts are held and never resent. Duplicate runs send nothing when both are
paid.

### Statements and console

- `/admin/founders` (nav **Founders**) and `/api/admin/finance/founders`:
  policy drafts/approval/activation, beneficiary changes/approval, schedule,
  payment gate status, a manual monthly run button, and read-only statements
  for each period. Both founders receive the same deductions, calculation and
  entitlement lines; payout references, status and reconciliation records are
  shown per founder. Historical statements are immutable (no edit/delete API).
- Statements come from `buildFounderStatement` in `src/lib/finance/founders.ts`.
- Migration: `prisma/migrations/20261230_founder_disbursements/migration.sql`
  (additive tables/columns, new ledger accounts, inactive draft policy v1).

### Status matrix (checkpoint 2)

| Capability | State | Note |
| --- | --- | --- |
| Monthly auto-close + retention/50-50 calculation | Implemented, tested | Unit + automation tests |
| Policy + beneficiary dual-admin governance | Implemented, tested | Policies/beneficiaries stay inactive until approved |
| Statements (read-only, identical) | Implemented, API + UI code present | UI not viewed in browser |
| Day-5 auto settlement scheduler | Code present, flag-gated off | Not run against a live scheduler/DB |
| M-Pesa payout (approved beneficiary) | Reuses existing withdrawal engine, tested via mocks | Live real payout not run |
| Business One payout / authorized bank transfer | Adapter implemented; sandbox-tested | Live payout blocked until credentials and rules are approved; no real provider call |
| Migration applied to DB | **Not done** | Review before `npm run db:deploy` |

### Verification (checkpoint 2)

- `npx prisma validate`, `npx prisma generate`, `npx tsc --noEmit` — pass.
- `npx eslint` on changed/new files — pass.
- New tests: `tests/founder-policy.test.ts` (18), `tests/founder-automation.test.ts`
  (11), `tests/founder-governance.test.ts` (7), updated
  `tests/finance-settlement.test.ts` (8). They cover success, partial failure,
  delayed/in-flight, duplicate run, no profit, bank-only block, gates off and
  dual-admin governance.
- Regression: `finance-withdrawals`, `finance-core`, `admin-routes`,
  `airport-pricing`, `charter-at-location`, `booking-create-route` pass.
- Not done: migration applied to a database, browser run, real provider payout.

---

# Mireli expansion handover — checkpoint 1 (29 December 2026)

This checkpoint implements the City Ride pricing correction and the shared
service catalogue foundation in the existing Mireli Web backend
(`msafiri-web`). It does **not** complete the full 14-service expansion.

## What was inspected

- `msafiri-web` (Next.js 16 + Prisma/PostgreSQL backend, passenger app, admin
  console, finance ledger, existing tests).
- `repository` (native Android Mireli Driver app).
- Existing pricing (`pricing.ts`, `airport-pricing.ts`, `charter-pricing.ts`,
  `fare-catalogue.ts`, `vehicle-fares.ts`), finance ledger (`src/lib/finance/*`)
  and the SGR/airport booking paths. None of those were changed except for one
  optional additive field on `JournalEntry` and its ledger helper.

## Implemented and tested in this checkpoint

### 1. City Ride pricing engine (spreadsheet specification)

File: `src/lib/city-ride-pricing.ts`

- Uses `BigInt` integer minor units (KSh x 100). No floating-point arithmetic.
- Five configurable parameters: per-km rate, minimum driver fare, access fee
  percentage (basis points), minimum access fee, rounding increment (`0` = no
  rounding).
- Draft pilot values: KSh 100/km, KSh 250 minimum driver fare, 8% access fee,
  KSh 50 minimum access fee, rounded upward to the nearest KSh 10.
- `driver fare = max(minimum, distance x rate)`.
- `access fee = max(minimum fee, roundUp(driver fare x 8%, increment))`.
- `total = driver fare + access fee`. The fee is added on top and never deducted
  from the driver fare.
- Waiting, tolls, traffic and night surcharges are not modelled.
- Unit test verifies **all 22 rows of the spreadsheet Fare Table** and the named
  anchors 1 km = KSh 300, 7 km = KSh 760, 10 km = KSh 1,080, plus fractional
  kilometres, meters, rounding-off, minimums and invalid input.

### 2. Shared service catalogue

Files: `src/lib/services/catalogue.ts`, `src/lib/city-rides/service.ts`

- Defines the 14 Mireli services with rollout phases 1-4.
- `sgr`, `airport` and `ride` are marked implemented in code. The migration seeds
  only `sgr` and `airport` as approved/enabled; `ride` starts draft/disabled until
  a finance reviewer approves and enables it for the controlled pilot.
- A service is publicly visible only when it is implemented, approved and
  enabled. Unimplemented services cannot be approved or enabled through the
  admin API.
- Pilot coast regions are documented (`Mombasa`, `Likoni`, `Nyali`, `Bamburi`,
  `Shanzu`, `Mtwapa`, `Diani`); region lists are stored per service.

### 3. Versioned fare rules and booking-linked snapshots

Schema and additive migration:
- `prisma/migrations/20261229_city_ride_pricing/migration.sql`
- `ServiceCatalogueEntry`, `FareRule`, `FareQuote`, `CityRideBooking`
- `JournalEntry.cityRideBookingId` (nullable, additive)

Admin actions (finance reviewer only, audit-logged):
- create a new draft version (never edits an old version)
- approve a draft (does not make it live)
- activate an approved version (deactivates the previous live version)
- disable the live version
- retire a version

Drafts cannot price public quotes: quote creation selects only `status: "approved"`
and `active: true` rules (tested for the no-active-rule case). A quote stores an
immutable snapshot of the rule version and all three figures; a booking copies the
same three figures from the confirmed quote. Service-level tests cover quote and
booking creation with a mocked database; there are no HTTP route tests for those
paths.

### 4. Passenger quote/booking APIs (controlled pilot; closed until approved and enabled)

- `POST /api/city-rides/quote` — returns driver fare, access fee and total, and
  stores a 15-minute `FareQuote`. Returns `503 SERVICE_UNAVAILABLE` while
  `Mireli Ride` is not implemented/enabled, and `503 TARIFF_UNAVAILABLE` when no
  approved active rule exists. Rate limited.
- `POST /api/city-rides/bookings` — requires a signed-in passenger, confirms a
  quote into a `CityRideBooking` with an idempotency key and the quote's three
  figures. Rejects expired or already-used quotes, tariff changes and another
  passenger's idempotency key. Rate limited. Service and HTTP route tests use a
  mocked database; the route tests cover quote, booking snapshot, idempotent
  retry, expiry and double-booking rejection.
- `GET /api/city-rides/bookings` — signed-in passenger's City Ride bookings,
  covered by mocked-database route tests.

### 5. Ledger linkage

File: `src/lib/city-rides/ledger.ts`

- Collection journal: debit `passenger_collections`, credit
  `unsettled_fare_liability` for the total, linked to the City Ride booking via
  `JournalEntry.cityRideBookingId`. Idempotent on
  `city_ride:collection:<bookingId>`.
- Completion journal: debit `unsettled_fare_liability` for the total, credit
  `driver_available` for the driver fare (driver sub-ledger), credit
  `mireli_platform_fees_revenue` for the access fee. Idempotent on
  `city_ride:earnings:<bookingId>`.
- These functions are unit-tested with a fake transaction and are now wired in
  checkpoint 3 to M-Pesa payment confirmation and the driver completion command
  (tested only with in-memory simulation, not live).

### 6. Admin pricing console

- `/admin/pricing` (nav item **Pricing**) lets a finance reviewer edit the five
  parameters, preview the whole fare table, save a new draft version, approve,
  activate, disable and retire versions, and view the live-vs-draft status.
- Shows the sample illustration from the directive: 100 seven-kilometre rides =
  KSh 76,000 collected, KSh 70,000 owed to drivers, KSh 6,000 gross Mireli access
  fees, with an explicit note that gross access-fee revenue is **not** net
  profit and profit comes after expenses, refunds, payment fees and
  reconciliation.
- Shows the service catalogue and blocks approval/enabling of unbuilt services.
- API: `GET/POST /api/admin/pricing`, `GET/POST /api/admin/services`.

## Implementation matrix

| Capability | State | Evidence / note |
| --- | --- | --- |
| Existing SGR & airport pricing | Unchanged at checkpoint 1 | 78 regression tests passed at checkpoint 1; not rerun for this review |
| Existing finance ledger | Unchanged + optional City Ride link | `finance-core`, `finance-settlement` passed at checkpoint 1 |
| City Ride pricing engine | Implemented, unit-tested | 31 tests, all Fare Table rows |
| City Ride tariff versioning + approval | Implemented; partially route-tested | Route tests cover pricing read, draft create, invalid tariff, draft activation refusal and approve; activate/disable/retire are not route-tested |
| Service catalogue (14 services) | Implemented; unit-tested + route-tested | `sgr`, `airport`, `ride` marked implemented; migration seeds ride draft/disabled; route tests cover approving/enabling ride and refusing unimplemented fleet |
| City Ride passenger quote/booking APIs | Implemented; service + HTTP route tested with mocked DB; **closed by default** | `ride` implemented in code but draft/disabled until approved and enabled; route tests cover quote, snapshot, idempotency, expiry, double-booking |
| City Ride ledger postings | Library implemented; wired in checkpoint 3 | Unit-tested + in-memory simulation; not live |
| City Ride passenger UI | **Not built** | No passenger-facing city-ride screen yet |
| City Ride driver dispatch/completion | Service functions + catch-all route handler present | In-memory tests for accept/start/complete and listing; HTTP route not directly tested; no live run |
| Reserve, Hire, Shuttle, Executive, Events, Tours, Business, Partners, Intercity, Delivery, Fleet | **Not built** | Seeded disabled/draft in catalogue |
| Safaricom Business One C2B/B2C adapter | **Not built** | Founder bank payout adapter is separate and sandbox-only |
| Founder distribution reconciliation/approval workflow | Implemented separately in checkpoint 2 | Policy, automation and statement tests; migration not applied |
| Android Driver app changes | None in this checkpoint | — |

## Verification performed

In `msafiri-web`:

- `npx prisma validate` — valid (with placeholder `DATABASE_URL`).
- `npx prisma generate` — succeeded.
- `npx tsc --noEmit` — exit 0.
- `npx eslint` on all changed/new files — exit 0.
- New tests: 4 files, 47 tests passed
  (`tests/city-ride-pricing.test.ts`, `tests/service-catalogue.test.ts`,
  `tests/city-ride-ledger.test.ts`, `tests/city-ride-admin-routes.test.ts`).
- Regression tests: 6 files, 78 tests passed
  (`airport-pricing`, `charter-at-location`, `booking-create-route`,
  `finance-core`, `finance-settlement`, `admin-routes`).

Review verification (current):

- `npx tsc --noEmit` — exit 0.
- `npx eslint` on changed files — exit 0.
- Tests: 10 files, 82 tests passed (`city-ride-quote-booking-routes` 6,
  `city-ride-booking` 10, `city-ride-payment-simulation` 6,
  `city-ride-driver-completion` 5, `city-ride-ledger` 4,
  `city-ride-admin-routes` 10, `city-ride-pricing` 31,
  `service-catalogue` 5, `mpesa-stk-callback` 2, `money-reconciliation` 3).
- These tests use mocked DB and in-memory simulation. No live database, browser
  or provider call was used. Driver city-ride GET/commands HTTP routes are still
  not directly tested; their service functions are tested.

Checkpoint 1 verification above (47 tests in 4 files; 78 regression tests in 6
files) was reported then; those suites were not all rerun for this review.

Not done: migration was **not** applied to any database; no browser run, no
build run, no real M-Pesa/Business One call, no production deploy.

## Deployment and rollback

1. Back up the database.
2. Review `prisma/migrations/20261229_city_ride_pricing/migration.sql` against
   the live schema.
3. Apply with `npm run db:deploy`. The migration is additive and seeds the
   catalogue plus one inactive draft City Ride rule.
4. Deploy the web build; the new admin **Pricing** tab is available to finance
   reviewers. Public city-ride quotes remain closed until a finance reviewer
   approves and enables the `ride` service for the pilot.
5. **Rollback:** redeploy the previous build. The new tables are additive and can
   remain; all City Ride rules are inactive by default. To stop a live rule set
   it inactive from **Admin → Pricing → Disable**.

## Environment variables (names only, no values)

Existing payment configuration remains unchanged and is still the only payment
path:

```
MPESA_MODE
MPESA_ENVIRONMENT
MPESA_CONSUMER_KEY
MPESA_CONSUMER_SECRET
MPESA_SHORTCODE
MPESA_PASSKEY
MPESA_CALLBACK_BASE_URL
MPESA_B2C_SHORTCODE
MPESA_INITIATOR_NAME
MPESA_INITIATOR_PASSWORD
MPESA_SECURITY_CREDENTIAL
MPESA_CERT
MPESA_LIVE_PAYOUTS_ENABLED
MIRELI_PUBLIC_ORIGIN
SESSION_SECRET
```

Safaricom Business One C2B/B2C integration is **not implemented in this
checkpoint**. The founder bank/Business One payout adapter is implemented as a
sandbox-tested adapter with configurable live gates in `src/lib/finance/bank-payout.ts`.
No real credentials were added, requested or exposed. Real money movement remains
disabled by the existing flags (`MPESA_LIVE_PAYOUTS_ENABLED`, `MPESA_LIVE_REFUNDS_ENABLED`)
and the `MIRELI_BANK_PAYOUT*` flags.

## Next work required for the full directive

1. Apply migration to a staging database and run the booking/quote flow against
   it.
2. Build the passenger City Ride UI (pickup/drop-off, map route/ETA, quote
   breakdown showing driver fare + access fee + total before confirmation) and
   keep it behind the catalogue gate.
3. Apply the migration to staging and run the approve/enable `ride` flow plus
   quote, booking, payment and driver completion against a real database. Add
   dispatch/assignment, cancellation evidence and driver wallet integration before
   widening the pilot.
4. Verify approved credential names and official Business One/bank API contracts
   before enabling live founder bank payouts; keep live mode off until then.
5. Build the remaining services incrementally on the shared catalogue and
   versioned pricing tables; keep unbuilt services disabled.
6. Legal/regulatory checks (NTSA, insurance, ODPC, taxation, tourism, parcel)
   and founder-distribution/approval workflow updates remain owner actions.

## Checkpoint 4 — visual review (31 Dec 2026)

Cofounder's `Mireli_City_Rides_Breakdown.xlsx` was checked: KSh 100/km,
KSh 250 minimum driver fare, additive 8% access fee with KSh 50 minimum,
rounded up to KSh 10 (7 km = KSh 700 driver + KSh 60 Mireli = KSh 760
customer total). Those exact parameters remain in the versioned tariff and
internal finance ledger.

Customer-facing changes for the Bolt/Uber-style booking flow:
- `src/components/passenger/city-ride-client.tsx` no longer shows any fare
  breakdown, access fee or driver-fare line, and has no distance/km input.
  Pickup auto-fills from device location ("Current location", with a re-locate
  button); typing a destination looks up suggestions automatically; choosing
  both places automatically calculates the road route and shows one upfront
  price ("Your price / Total to pay"), with an estimated travel time and
  "Request ride". Payment, driver assignment and status follow the existing
  verified backend flow. Route/address failures show a retry with no manual
  calculation fallback.
- `src/app/ride/page.tsx`, `src/lib/services/catalogue.ts` and the
  `20261229_city_ride_pricing` seed description were updated to match.
- Driver Android (`DriverCityRides.kt`, `DesignPreviewActivity.kt`) shows the
  expected payout and the passenger's total paid, with no access-fee wording.

Verification (no live payment, payout, migration or production deploy):
- `npx prisma generate` (real Postgres schema), `npx tsc --noEmit` = 0,
  `npm run lint` = 0, `npx vitest run` = 111 files / 706 tests passed.
- Android `:app:testDemoDebugUnitTest`, `:app:assembleDemoDebug` and
  `:app:bundleProductionRelease` = BUILD SUCCESSFUL with the existing upload
  keystore (`A4:61:F4:...:7A:E1:EF`, same as 0.9.27); version 0.9.28,
  versionCode 40, package `io.github.error302.mireli.driver`.
- Debug preview APK installed on Galaxy S22 `R5CT62RY8LJ`; design-preview
  screenshots are clearly labelled as samples with actions disabled.
- Evidence directory: `deliverables/city-ride-pilot-2026-12-30/`
  (web-ride desktop/mobile, driver-demo city-rides/wallet,
  `Mireli-Driver-0.9.28-code40-production-signed.aab`,
  `Mireli-Driver-0.9.28-demo-code40-debug.apk`, `SHA256SUMS.txt`).
- AWS read-only check (`--profile mireli`): account `036834403673`,
  `eu-north-1`, EC2 `i-097df027e02b0708f` running, SSM Online, runtime secret
  contains live STK/C2B/QR production keys with shortcode 7106604,
  `MPESA_B2C_PRODUCT_APPROVED=true`, `MPESA_LIVE_PAYOUTS_ENABLED=false`.
  Nothing on the VM was changed.

Still open — backend product decisions (not UI): priced ride tiers,
cancel request, rating, masked call/chat, live driver marker/share-trip.
Owner decision (31 Dec 2026): existing Daraja credentials remain valid — no
rotation required as long as they are never exposed on GitHub (verified: no
live Daraja values in tracked files, uncommitted diffs or git history; only
synthetic fixtures in tests and gitignored local `.env.local` with an OIDC
token). Live payouts, founder bank distributions, production migration/deploy
and Stage 2 live release remain gated on the owner's final reviewed approval. Local browser full-flow testing of
the map-based quote is limited to production/AWS Location on the VM because
`amazonLocationConfigured()` requires production mode and AWS Location, and
the local SQLite preview has no Postgres advisory locks.
