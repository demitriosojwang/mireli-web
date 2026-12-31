# Daraja / M-Pesa secure operator setup (redacted)

**No credential values live in this document, the repository, screenshots, logs or commits.**
Only the platform owner / authorised operator enters values, on the backend side. Every item
below records *what* to do, never the secret itself.

Status snapshot (30 Dec 2026, 15:21 EAT): the Daraja production app for shortcode `7106604`
shows all **seven core products APPROVED**, including **B2C** (verified by Dot from the Daraja
portal). `FS-KYC-Monetized` is PENDING and **must not be used**. Reversals stay **disabled**.

> **Status update — 30 Dec 2026 (owner-approved live release of passenger payments):**
> the production runtime secret now holds shortcode `7106604` (NURHELI SOLUTIONS LTD),
> `MPESA_MODE=live`, `MPESA_ENVIRONMENT=production`, `MPESA_STK_TRANSACTION_TYPE=CustomerPayBillOnline`,
> `MPESA_STK_PARTY_B=7106604`, `MPESA_CALLBACK_BASE_URL=https://mireli.online`,
> `MPESA_APPROVED_PRODUCTS=stk_push,c2b,dynamic_qr,transaction_status,account_balance,pull_transactions`
> and the consumer key/secret/passkey. After the VM restart `mireli-app` was active and
> `https://mireli.online/api/pay/options` returned `200 {"methods":["mpesa_stk"]}`.
> **Driver payouts (B2C) remain OFF**: `MPESA_B2C_SHORTCODE=7106604` is set, but
> `MPESA_B2C_PRODUCT_APPROVED`, `MPESA_LIVE_PAYOUTS_ENABLED`, the B2C initiator
> (`MPESA_INITIATOR_NAME`, `MPESA_INITIATOR_PASSWORD` / `MPESA_SECURITY_CREDENTIAL` or `MPESA_CERT`)
> are still unset. Add the initiator from the M-Pesa Org portal, then enable the two B2C gates.
> `/usr/local/bin/mireli-start` now also allowlists `MPESA_MODE`, `MPESA_APPROVED_PRODUCTS`,
> `MPESA_B2C_PRODUCT_APPROVED`. Reversals stay disabled; FS-KYC-Monetized stays unused.
> **Owner decision (31 Dec 2026):** the existing Daraja credentials stay in use; no rotation is
> required as long as they are never exposed on GitHub. Store or re-enter values only through the
> backend-only secret mechanism (`scripts/daraja-secrets-prompt.ps1` or
> `scripts/merge-daraja-secret.mjs`) and never commit a secret value to the repository.
>
> **31 Dec 2026 driver staging:** `mireliapi` activated with restricted B2C, balance and transaction-status API roles. The operator generated the production security credential using Safaricom Daraja and staged it through `scripts/stage-driver-daraja.ps1`; AWS confirmed four scoped keys changed. Passenger keys were preserved and `MPESA_LIVE_PAYOUTS_ENABLED=false`. This is credential storage, not verified live withdrawal readiness. Use `scripts/check-driver-daraja-runtime.ps1` for the redacted VM readback. The local release candidate requires separate founder M-Pesa approval (`MIRELI_FOUNDER_MPESA_PAYOUTS_ENABLED=true`) before any live founder disbursement; keep it unset for driver-only release. Deploy and verify the candidate before enabling driver payouts.

## 1. Product status and what each one unlocks

| Product | Portal status | Backend gate | Live behaviour |
| --- | --- | --- | --- |
| STK Push (Lipa na M-Pesa Online) | Approved | Enabled by default | Passenger fare checkout |
| C2B v2 (Paybill confirmations) | Approved | Enabled by default | Booking (`MR-…`) and City Ride (`CR-…`) payment confirmations |
| Dynamic QR | Approved | Enabled by default | Checkout QR generation |
| Transaction Status | Approved | Enabled by default | Missed-callback reconciliation sweep |
| Account Balance | Approved | Enabled by default (needs initiator + security credential) | Read-only float query |
| Pull Transactions | Approved | Enabled by default (needs initiator + security credential) | Read-only reconciliation pull |
| **B2C** | **Approved (portal, 30 Dec 2026)** | `MPESA_B2C_PRODUCT_APPROVED=true` **and** `MPESA_LIVE_PAYOUTS_ENABLED=true` | Driver wallet withdrawals, only after Stage 2 approval |
| FS-KYC-Monetized | PENDING | Not referenced anywhere | Never call |
| Reversal | Intentionally disabled | Not referenced anywhere | Never call |

B2C readiness in code is a hard gate layered on top of every other withdrawal check:
`MPESA_LIVE_PAYOUTS_ENABLED=true` + `MPESA_B2C_PRODUCT_APPROVED=true` (or `b2c` present in
`MPESA_APPROVED_PRODUCTS`) + `MPESA_MODE=live` + `MPESA_ENVIRONMENT=production` +
`MPESA_SHORTCODE=7106604` + B2C shortcode + **dedicated** initiator name + security credential /
initiator password + HTTPS callback. Verified beneficiary, settled funds and withdrawal policy
gates still apply independently.

## 2. Before you start (operator: Mohammed)

- [ ] Owner decision: existing Daraja credentials remain valid; **rotation is not required**
      as long as they are not committed to GitHub. Verify no secret value is tracked or staged
      before any commit, and use `scripts/daraja-secrets-prompt.ps1` for any future secret entry.
- [ ] Open a browser terminal on a trusted admin machine and authenticate:
      `aws login --profile mireli` (sessions are short-lived; re-run if it expires mid-task).
- [ ] Verify the exact CLI identity — do not assume:
      `aws sts get-caller-identity --profile mireli`
      Expected account: `036834403673`. Expected region for all commands: `eu-north-1`.
      (At 15:26 EAT on 30 Dec 2026 the local CLI cache in this workspace reported the session
      expired, so this check must be repeated with a fresh login before any AWS read/write.)
- [ ] Read-only instance check:
      `aws ec2 describe-instances --profile mireli --region eu-north-1 --instance-ids i-097df027e02b0708f --query "Reservations[].Instances[].{State:State.Name,Ip:PublicIpAddress,Checks:StateTransitionReason}" --output json`
      Expected: `running`, `13.53.183.149`.
- [ ] Confirm the production secret name without reading its payload:
      `aws secretsmanager describe-secret --profile mireli --region eu-north-1 --secret-id MireliRuntimeSecret-ZFKumq6omzVM-ynOsf3 --query "{Name:Name,ARN:ARN}" --output json`
- [ ] Never run `cat /etc/mireli/runtime.env`, never print the Secrets Manager payload, never put
      secret values on a shell command line (they leak to process lists and shell history).

## 3. Stage 1 - store credentials securely (no live money movement)

Choose **one** backend path. Path A is recommended for production.

### Path A — masked prompt + merge into the existing Secrets Manager JSON (recommended)

From the repository `msafiri-web` folder in PowerShell 7:

```powershell
# 1. Presence check only (key names; secret values show as "set (hidden)"):
pwsh -File scripts\daraja-secrets-prompt.ps1 -SecretId MireliRuntimeSecret-ZFKumq6omzVM-ynOsf3 -Check

# 2. Dry run: prompts masked, shows which KEY NAMES would change, writes nothing:
pwsh -File scripts\daraja-secrets-prompt.ps1 -SecretId MireliRuntimeSecret-ZFKumq6omzVM-ynOsf3 -DryRun

# 3. Merge: prompts masked, merges only Daraja keys into the existing secret JSON:
pwsh -File scripts\daraja-secrets-prompt.ps1 -SecretId MireliRuntimeSecret-ZFKumq6omzVM-ynOsf3
```

What the wrapper does:

- masks every secret input (Consumer Key, Consumer Secret, Passkey, Initiator Password,
  Security Credential); plain values are typed normally; Enter keeps the shown safe default;
- passes values only through the child process environment, then clears them;
- never echoes, logs or writes values inside the repository;
- merges **only** the Daraja keys into the existing secret JSON, keeps every unrelated key
  (`POSTGRES_*`, `SESSION_SECRET`, `BREVO_API_KEY`, …) untouched, writes UTF-8 without BOM and
  deletes the temporary payload file.

Safe defaults applied by the wrapper unless you type a different value:

| Key | Stage 1 default | Meaning |
| --- | --- | --- |
| `MPESA_MODE` | `mock` | Credentials are stored, but no live Safaricom call is made |
| `MPESA_ENVIRONMENT` | `production` | `api.safaricom.co.ke` once live |
| `MPESA_SHORTCODE` | `7106604` | Corporate shortcode |
| `MPESA_CALLBACK_BASE_URL` | `https://mireli.online` | Public HTTPS base |
| `MPESA_APPROVED_PRODUCTS` | `stk_push,c2b,dynamic_qr,transaction_status,account_balance,pull_transactions` | B2C is gated separately |
| `MPESA_B2C_PRODUCT_APPROVED` | `false` | Stays off in Stage 1 |
| `MPESA_LIVE_PAYOUTS_ENABLED` | `false` | Stays off in Stage 1 |

You may also run the merge directly with the non-interactive script (values must already be in
the process environment):

```powershell
node scripts\merge-daraja-secret.mjs --secret-id MireliRuntimeSecret-ZFKumq6omzVM-ynOsf3 --region eu-north-1 --profile mireli --check
node scripts\merge-daraja-secret.mjs --secret-id MireliRuntimeSecret-ZFKumq6omzVM-ynOsf3 --region eu-north-1 --profile mireli --dry-run
node scripts\merge-daraja-secret.mjs --secret-id MireliRuntimeSecret-ZFKumq6omzVM-ynOsf3 --region eu-north-1 --profile mireli
```

On Linux/POSIX shells read values with `read -rs VAR` (never `export VAR=value` on the command
line), then run the same `node scripts/merge-daraja-secret.mjs …` command.

Then, on the VM via SSM Run Command (grep presence only, never print values):

- [ ] Verify each Daraja key name is allowed through `/usr/local/bin/mireli-start`:
      `sudo grep -c 'MPESA_CONSUMER_KEY' /usr/local/bin/mireli-start` → expect `1`
      Repeat for `MPESA_CONSUMER_SECRET`, `MPESA_PASSKEY`, `MPESA_MODE`, `MPESA_ENVIRONMENT`,
      `MPESA_SHORTCODE`, `MPESA_CALLBACK_BASE_URL`, `MPESA_APPROVED_PRODUCTS`,
      `MPESA_B2C_PRODUCT_APPROVED`, `MPESA_LIVE_PAYOUTS_ENABLED`, `MPESA_B2C_SHORTCODE`,
      `MPESA_INITIATOR_NAME`, `MPESA_INITIATOR_PASSWORD`, `MPESA_SECURITY_CREDENTIAL`.
      If any key is missing from the allowlist, add it only in a reviewed SSM command (the start
      script renders the allowlisted keys into `/etc/mireli/runtime.env` on each start).
- [ ] Restart and confirm health: `sudo systemctl restart mireli-app && sudo systemctl is-active mireli-app`
      and `curl -sS -o /dev/null -w '%{http_code}' https://mireli.online/api/health` → `200`.
- [ ] Confirm key **names** only reached the runtime env:
      `sudo grep -o '^[A-Z_]*=' /etc/mireli/runtime.env | sort | grep MPESA`
- [ ] Admin Payments page: STK/C2B/QR/Status/Balance/Pull show as configured; B2C / reversals
      show as not enabled (no values displayed anywhere).

Do **not** run any live payment, STK prompt or withdrawal during Stage 1.

### Path B — server env file outside the repository (staging host)

```bash
# On the server, as root; values are read with masked prompts, never echoed.
cd /path/to/msafiri-web
node scripts/set-daraja-env.mjs --target /etc/mireli/runtime.env --check
node scripts/set-daraja-env.mjs --target /etc/mireli/runtime.env --dry-run
node scripts/set-daraja-env.mjs --target /etc/mireli/runtime.env
```

The script refuses to write inside the repository, preserves unrelated keys/comments and writes
the file atomically with mode `0600`. On Windows use the wrapper with
`-TargetEnvFile <server-env-file>` instead of `-SecretId`.

## 4. Environment keys (names only)

| Key | Secret? | Guidance |
| --- | --- | --- |
| `MPESA_MODE` | no | `mock` in Stage 1; `live` only in Stage 2 |
| `MPESA_ENVIRONMENT` | no | `production` (`api.safaricom.co.ke`) |
| `MPESA_SHORTCODE` | no | `7106604` (corporate shortcode) |
| `MPESA_CONSUMER_KEY` | **yes** | Daraja app consumer key |
| `MPESA_CONSUMER_SECRET` | **yes** | Daraja app consumer secret |
| `MPESA_PASSKEY` | **yes** | Lipa na M-Pesa Online passkey |
| `MPESA_CALLBACK_BASE_URL` | no | `https://mireli.online` (public HTTPS) |
| `MPESA_APPROVED_PRODUCTS` | no | six non-B2C products (see table in §1); B2C stays separately gated |
| `MPESA_B2C_PRODUCT_APPROVED` | no | `false` in Stage 1; `true` only in Stage 2 after approval |
| `MPESA_LIVE_PAYOUTS_ENABLED` | no | `false` in Stage 1; `true` only in Stage 2 after approval |
| `MPESA_B2C_SHORTCODE` | no | B2C shortcode (set only when Stage 2 is approved) |
| `MPESA_INITIATOR_NAME` | no | dedicated initiator; do not reuse the B2C initiator for query products |
| `MPESA_INITIATOR_PASSWORD` | **yes** | initiator password for query products |
| `MPESA_SECURITY_CREDENTIAL` | **yes** | RSA-encrypted initiator credential for B2C |
| `MPESA_CERT` | **yes** | Safaricom public certificate used to build security credentials |
| `MPESA_QR_TRX_CODE` | no | optional QR transaction type (default `BG`) |
| `MPESA_MANUAL_PAYBILL_ENABLED` | no | `true`/`false` — expose manual paybill instructions |
| `MPESA_STK_TRANSACTION_TYPE` / `MPESA_STK_PARTY_B` | no | defaults `CustomerPayBillOnline` / shortcode |

Callback URLs are signed with `SESSION_SECRET` (already on the VM; do not rotate it casually —
rotating invalidates every callback URL configured at Safaricom):

- STK result: `https://mireli.online/api/pay/mpesa/callback?mireli_token=…`
- STK timeout: `https://mireli.online/api/pay/mpesa/timeout?mireli_token=…`
- C2B confirmation: `https://mireli.online/api/pay/mpesa/c2b?mireli_token=…`
- B2C result: `https://mireli.online/api/pay/mpesa/b2c/result?mireli_token=…`

## 5. Stage 2 — activation checklist (ONLY after final reviewed approval)

Nothing in this section may run before the owner's final reviewed approval of the deployment
and live-money release. When approved:

- [ ] Take a database backup snapshot before production migration/deploy.
- [ ] Register C2B v2 URLs with Safaricom (`registerC2bUrls()` → expects `ResponseCode: 0`) and
      confirm the STK/C2B timeout URLs with a signed URL reachability check (no money moves).
- [ ] Deliberately switch passenger payments to live in a reviewed change window
      (`MPESA_MODE=live` + the six approved product keys), restart, confirm `/api/health` 200.
- [ ] Run one small controlled live STK checkout (bounded amount) and confirm receipt, booking
      status and ledger journal before announcing availability.
- [ ] B2C / driver withdrawals remain off (`MPESA_B2C_PRODUCT_APPROVED=false`,
      `MPESA_LIVE_PAYOUTS_ENABLED=false`) until the separate withdrawal release review passes:
      dedicated B2C initiator provisioned, security credential on the backend, verified
      beneficiary, settled funds, policy limits, and owner approval.
- [ ] Never enable FS-KYC-Monetized or Reversals.

## 6. Never do

- Never commit, paste, log, screenshot, email or send credential values in chat.
- Never pass secret values as command-line arguments.
- Never call `put-secret-value` with a freshly constructed object that omits existing keys — use
  the merge scripts.
- Never enable live mode, B2C or reversals by guessing approval exists; approval must be verified
  in the Daraja portal and released through the reviewed change window.
- Never run live payment or withdrawal tests during Stage 1 / automated verification.
