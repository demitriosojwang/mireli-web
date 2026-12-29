# Mireli expansion handover — checkpoint 2 (30 December 2026)

Checkpoint 2 adds the automated monthly founder disbursement workflow. The
earlier City Ride pricing and service catalogue work in checkpoint 1 is kept
intact below.

## City Ride payment and driver completion wiring (checkpoint 3)

- Passenger payment: `POST /api/city-rides/bookings/[id]` with `{ action: "pay", phone }`
  starts the existing M-Pesa STK flow; `{ action: "verify" }` polls the provider and
  confirms the booking. `MpesaTransaction` now has an additive `cityRideBookingId`
  link (migration `20261231_city_ride_payment_flow`).
- `confirmCityRidePayment` checks the confirmed transaction id, booking id and
  amount, then calls `postCityRideCollection` inside the transaction. The shared
  STK callback (`/api/pay/mpesa/callback`), verify route and nightly reconciliation
  sweep all call it.
- Driver flow: `GET /api/v1/driver/city-rides` lists eligible driver's assigned
  paid City Rides and open paid requests. `POST /api/v1/driver/city-rides/[id]/commands`
  accepts (`accept`), starts (`start`) and completes (`complete`) a ride. Completion
  calls `postCityRideCompletion` inside the transaction, posting the driver-fare
  credit and access-fee revenue journal.
- Driver wallet materialization/withdrawals are still not linked to City Ride
  earnings; only the ledger journal and booking state are updated here.
- Tests: `tests/city-ride-payment-simulation.test.ts` and
  `tests/city-ride-driver-completion.test.ts` use a marked in-memory simulation
  (mock Daraja, `SIM...` receipts, no real money). They verify STK start, verify,
  signed callback, duplicate callback, mismatched amount, failed prompt and
  driver accept/start/complete with the real ledger posting functions.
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
  console. Bank accounts are accepted for future use but payouts return/block as
  `BANK_TRANSFER_NOT_CONFIGURED` because no approved bank or Business One payout
  adapter exists yet.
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
6. Approved M-Pesa beneficiary for that founder.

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
| Statements (read-only, identical) | Implemented, API/UI shown | UI not viewed in browser |
| Day-5 auto settlement scheduler | Code present, flag-gated off | Not run against a live scheduler/DB |
| M-Pesa payout (approved beneficiary) | Reuses existing withdrawal engine, tested via mocks | Live real payout not run |
| Business One payout / authorized bank transfer | **Not built** | Bank beneficiary path stays blocked |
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
- Only `sgr` and `airport` are marked implemented and seeded approved/enabled.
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

Drafts cannot price public quotes. A quote stores an immutable snapshot of the
rule version and all three figures; a booking copies the same three figures from
the confirmed quote.

### 4. Passenger quote/booking APIs (closed until the service is built)

- `POST /api/city-rides/quote` — returns driver fare, access fee and total, and
  stores a 15-minute `FareQuote`. Returns `503 SERVICE_UNAVAILABLE` while
  `Mireli Ride` is not implemented/enabled, and `503 TARIFF_UNAVAILABLE` when no
  approved active rule exists. Rate limited.
- `POST /api/city-rides/bookings` — confirms a quote into a `CityRideBooking`
  with an idempotency key and the quote's three figures. Rejects expired or
  already-used quotes and tariff changes. Rate limited.
- `GET /api/city-rides/bookings` — signed-in passenger's City Ride bookings.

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
- These functions are unit-tested with a fake transaction. They are **not yet
  wired to M-Pesa payment confirmation or a driver completion endpoint** for
  City Ride.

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
| Existing SGR & airport pricing | Unchanged, regression tests pass | 78 existing tests passed |
| Existing finance ledger | Unchanged + optional City Ride link | `finance-core`, `finance-settlement` pass |
| City Ride pricing engine | Implemented, unit-tested | 31 tests, all Fare Table rows |
| City Ride tariff versioning + approval | Implemented, route-tested | Draft inactive; approve ≠ live; activate requires approval |
| Service catalogue (14 services) | Implemented, unit/route-tested | Only SGR & airport approved/enabled |
| City Ride passenger quote/booking APIs | Code present, route-tested; **closed** | Closed until `ride` is implemented/enabled |
| City Ride ledger postings | Library implemented, unit-tested | Not wired to payment/driver endpoints yet |
| City Ride passenger UI | **Not built** | No passenger-facing city-ride screen yet |
| City Ride driver dispatch/completion | **Not built** | — |
| Reserve, Hire, Shuttle, Executive, Events, Tours, Business, Partners, Intercity, Delivery, Fleet | **Not built** | Seeded disabled/draft in catalogue |
| Safaricom Business One C2B/B2C adapter | **Not built** | Existing Daraja STK/B2C code untouched |
| Founder distribution reconciliation/approval workflow | Existing finance scaffolding only; not reworked for new services | — |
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

Not done: migration was **not** applied to any database; no browser run, no
build run, no real M-Pesa/Business One call, no production deploy.

## Deployment and rollback

1. Back up the database.
2. Review `prisma/migrations/20261229_city_ride_pricing/migration.sql` against
   the live schema.
3. Apply with `npm run db:deploy`. The migration is additive and seeds the
   catalogue plus one inactive draft City Ride rule.
4. Deploy the web build; the new admin **Pricing** tab is available to finance
   reviewers. Public city-ride quotes remain closed by design.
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
checkpoint**. No credentials were added, requested or exposed. Real money
movement remains disabled by the existing flags (`MPESA_LIVE_PAYOUTS_ENABLED`,
`MPESA_LIVE_REFUNDS_ENABLED`).

## Next work required for the full directive

1. Apply migration to a staging database and run the booking/quote flow against
   it.
2. Build the passenger City Ride UI (pickup/drop-off, map route/ETA, quote
   breakdown showing driver fare + access fee + total before confirmation) and
   keep it behind the catalogue gate.
3. Complete City Ride payment (link existing STK/callback to
   `postCityRideCollection`), driver dispatch/assignment and completion evidence
   (`postCityRideCompletion`), plus driver wallet integration.
4. Add M-Pesa Business One adapter and real reconciliation/outbox work only
   after approved credential names and official API contracts are verified.
5. Build the remaining services incrementally on the shared catalogue and
   versioned pricing tables; keep unbuilt services disabled.
6. Legal/regulatory checks (NTSA, insurance, ODPC, taxation, tourism, parcel)
   and founder-distribution/approval workflow updates remain owner actions.
