import crypto from "crypto";
import { isLocalDemoEnabled, resolvePaymentMode } from "@/lib/runtime-mode";
import { db } from "@/lib/db";

/**
 * M-Pesa Daraja client — dual mode.
 *
 * RESOLUTION ORDER for credentials: environment variables first, then the
 * credentials saved in Admin → Payments (PlatformConfig). When the four core
 * fields exist (consumer key, consumer secret, shortcode, passkey) the client
 * uses Safaricom Daraja. Missing credentials fail closed outside explicitly
 * enabled local development; only that local preview may use the simulator.
 *
 * Applying real credentials is therefore zero-code: paste them in the admin
 * console (or set the env vars) and press "Test connection". Nothing else
 * changes — result-code contracts are identical in both modes.
 *
 * Capabilities (same contract in both modes):
 *   - stkPush            → fare collection (Lipa na M-Pesa Online / STK push)
 *   - queryStkResult     → poll the outcome of a push (verify step)
 *   - transactionStatus  → missed-callback recovery sweep
 *   - reversal           → full refunds inside the short window
 *   - b2c                → policy refunds outside the window + driver payouts
 *
 * Environment variables (all optional, override the saved credentials):
 *   MPESA_MODE                force "mock" even when credentials exist
 *   MPESA_ENVIRONMENT         sandbox | production
 *   MPESA_CONSUMER_KEY        Daraja app consumer key
 *   MPESA_CONSUMER_SECRET     Daraja app consumer secret
 *   MPESA_SHORTCODE           collection (head) shortcode — fares land here
 *   MPESA_PASSKEY             Lipa na M-Pesa Online passkey
 *   MPESA_STK_TRANSACTION_TYPE  CustomerPayBillOnline (default) | CustomerBuyGoodsOnline
 *   MPESA_STK_PARTY_B         receiving Till for Buy Goods, if different from the shortcode
 *   MPESA_MANUAL_PAYBILL_ENABLED  false for STK-only checkout
 *   MPESA_CALLBACK_BASE_URL   public https base, e.g. https://mireli.co.ke
 *   MPESA_B2C_SHORTCODE       initiator shortcode for B2C/reversal (optional)
 *   MPESA_INITIATOR_NAME      API operator username for B2C/reversal
 *   MPESA_INITIATOR_PASSWORD  encrypted with the Safaricom cert at call time
 *   MPESA_SECURITY_CREDENTIAL OR a pre-encrypted security credential
 *   MPESA_CERT                Safaricom public certificate (PEM)
 *
 * Demo-simulator extras (mock mode only):
 *   - Any receiver whose number is in INVALID_B2C_NUMBERS fails B2C with code
 *     "1001" — demonstrates payout-failure handling (flagged, never retried).
 *   - The admin Reconciliation page can inject one refund/payout failure and
 *     a "missed callback" the nightly Transaction Status sweep recovers.
 */

export const RESULT_CODES = {
  SUCCESS: "0",
  CANCELLED: "1032", // Request cancelled by user
  INSUFFICIENT: "1", // Insufficient funds
  INVALID_RECEIVER: "1001", // B2C: invalid/deregistered receiver number
  INVALID_INITIATOR: "2001", // Bad initiator credentials
  TIMEOUT: "1007", // Timeout — cannot be confirmed (also used for network errors)
} as const;

// Drivers whose payout will deliberately fail in demo mode (invalid number demo)
export const INVALID_B2C_NUMBERS = new Set(["+254700000013"]);

/** Internal checkout intent ids are stored before the external STK request so
 *  a callback can still find the payment if persisting Daraja's response fails. */
export const PAYMENT_INTENT_PREFIX = "mireli-intent:";

export function isPaymentIntentId(value: string): boolean {
  return value.startsWith(PAYMENT_INTENT_PREFIX);
}

function callbackSigningKey(): string {
  const key = process.env.SESSION_SECRET;
  if (key && key.length >= 32) return key;
  if (isLocalDemoEnabled()) return "mireli-local-preview-only-not-a-production-key";
  throw new Error("SESSION_SECRET must contain at least 32 characters to sign M-Pesa callback URLs.");
}

function callbackToken(scope: string): string {
  return crypto.createHmac("sha256", callbackSigningKey()).update(`mireli-daraja:${scope}`).digest("hex");
}

/** Safaricom callbacks do not include a request signature. Sign callback URLs
 *  so public routes cannot confirm fabricated payments from a customer request. */
export function verifyCallbackToken(scope: string, token: string | null): boolean {
  if (!token || !/^[a-f\d]{64}$/i.test(token)) return false;
  try {
    const actual = Buffer.from(token, "hex");
    const expected = Buffer.from(callbackToken(scope), "hex");
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function securedCallbackUrl(url: string, scope: string): string {
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}mireli_token=${callbackToken(scope)}`;
}

// ─── Identifiers (same format in both modes — used by mock + fallbacks) ─────

export function generateCheckoutRequestId(): string {
  return `ws_CO_${Date.now()}${crypto.randomInt(100, 999)}`;
}
export function generateMerchantRequestId(): string {
  return `${Date.now()}-${crypto.randomInt(1000, 9999)}`;
}
// Real M-Pesa receipts look like "SJK41S7Y8D" (10 chars, uppercase alnum)
export function generateMpesaReceipt(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ0123456789";
  let s = "";
  for (let i = 0; i < 10; i++) s += chars[crypto.randomInt(chars.length)];
  return s;
}
export function generateBookingCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  for (let i = 0; i < 6; i++) s += chars[crypto.randomInt(chars.length)];
  return `MR-${s}`;
}

// ─── Demo failure injection (mock mode only) ────────────────────────────────

interface DarajaState {
  injectNextRefundFailure: boolean;
  injectNextPayoutFailure: boolean;
}

const g = globalThis as unknown as { __darajaState?: DarajaState };
if (!g.__darajaState) {
  g.__darajaState = {
    injectNextRefundFailure: false,
    injectNextPayoutFailure: false,
  };
}
const state = g.__darajaState;

export function setRefundFailureInjection(on: boolean) {
  state.injectNextRefundFailure = on;
}
export function setPayoutFailureInjection(on: boolean) {
  state.injectNextPayoutFailure = on;
}

// ─── Credential resolution ───────────────────────────────────────────────────

export interface DarajaCredentials {
  source: "environment" | "database" | "none";
  mode: "mock" | "live";
  environment: string; // sandbox | production
  consumerKey: string;
  consumerSecret: string;
  shortcode: string;
  passkey: string;
  callbackBaseUrl: string;
  b2cShortcode: string;
  initiatorName: string;
  initiatorPassword: string;
  securityCredential: string;
  cert: string;
}

function envCredentials(): Partial<DarajaCredentials> {
  const e = process.env;
  return {
    environment: e.MPESA_ENVIRONMENT?.trim() || undefined,
    consumerKey: e.MPESA_CONSUMER_KEY?.trim() || undefined,
    consumerSecret: e.MPESA_CONSUMER_SECRET?.trim() || undefined,
    shortcode: e.MPESA_SHORTCODE?.trim() || undefined,
    passkey: e.MPESA_PASSKEY?.trim() || undefined,
    callbackBaseUrl: e.MPESA_CALLBACK_BASE_URL?.trim() || undefined,
    b2cShortcode: e.MPESA_B2C_SHORTCODE?.trim() || undefined,
    initiatorName: e.MPESA_INITIATOR_NAME?.trim() || undefined,
    initiatorPassword: e.MPESA_INITIATOR_PASSWORD?.trim() || undefined,
    securityCredential: e.MPESA_SECURITY_CREDENTIAL?.trim() || undefined,
    cert: e.MPESA_CERT?.trim() || undefined,
  };
}

/** Resolve credentials: env vars override the admin-saved ones. */
export async function resolveDaraja(): Promise<DarajaCredentials> {
  const cfg = await db.platformConfig.findUnique({ where: { id: "main" } });
  const env = envCredentials();

  const pick = (envVal: string | undefined, dbVal: string | undefined | null) =>
    envVal !== undefined && envVal !== "" ? envVal : dbVal || "";

  const creds: DarajaCredentials = {
    source: env.consumerKey ? "environment" : cfg?.mpesaConsumerKey ? "database" : "none",
    mode: "mock", // final value decided below
    environment: (pick(env.environment, cfg?.mpesaEnvironment) || "sandbox") as string,
    consumerKey: pick(env.consumerKey, cfg?.mpesaConsumerKey),
    consumerSecret: pick(env.consumerSecret, cfg?.mpesaConsumerSecret),
    shortcode: pick(env.shortcode, cfg?.mpesaShortcode),
    passkey: pick(env.passkey, cfg?.mpesaPasskey),
    callbackBaseUrl: pick(env.callbackBaseUrl, cfg?.mpesaCallbackBaseUrl),
    b2cShortcode: pick(env.b2cShortcode, cfg?.mpesaB2CShortcode),
    initiatorName: pick(env.initiatorName, cfg?.mpesaInitiatorName),
    initiatorPassword: pick(env.initiatorPassword, cfg?.mpesaInitiatorPassword),
    securityCredential: pick(env.securityCredential, cfg?.mpesaSecurityCredential),
    cert: pick(env.cert, cfg?.mpesaCert),
  };

  const forcedMock = (process.env.MPESA_MODE || "").trim().toLowerCase() === "mock";
  const complete =
    !!creds.consumerKey && !!creds.consumerSecret && !!creds.shortcode && !!creds.passkey;
  creds.mode = resolvePaymentMode(complete, forcedMock);
  return creds;
}

/** Public pay-side facts for the passenger Pay Sheet. */
export async function getPublicPayOptions(): Promise<{
  paybill: string | null;
  methods: string[];
}> {
  const creds = await resolveDaraja();
  const stk = stkCollection(creds);
  if (!isLocalDemoEnabled()) {
    // STK availability includes the signed callback URL that Safaricom needs
    // to confirm a payment. Do not advertise a method that can only fail after
    // the passenger has created an unpaid booking.
    const urls = callbackUrls(creds);
    if (!urls.base) throw new Error("M-Pesa callback base URL is not configured.");
    let callbackBase: URL;
    try {
      callbackBase = new URL(urls.base);
    } catch {
      throw new Error("M-Pesa callback base URL is invalid.");
    }
    if (callbackBase.protocol !== "https:") {
      throw new Error("M-Pesa callbacks require a public HTTPS origin.");
    }
  }
  const paybill = stk.transactionType === "CustomerPayBillOnline" && process.env.MPESA_MANUAL_PAYBILL_ENABLED !== "false"
    ? creds.shortcode || null : null;
  return { paybill, methods: ["mpesa_stk", ...(paybill ? ["mpesa_paybill"] : [])] };
}

function stkCollection(creds: DarajaCredentials) {
  const transactionType = process.env.MPESA_STK_TRANSACTION_TYPE?.trim() || "CustomerPayBillOnline";
  if (transactionType !== "CustomerPayBillOnline" && transactionType !== "CustomerBuyGoodsOnline") {
    throw new Error("Invalid M-Pesa Express transaction type.");
  }
  const partyB = transactionType === "CustomerBuyGoodsOnline"
    ? process.env.MPESA_STK_PARTY_B?.trim() || creds.shortcode : creds.shortcode;
  if (creds.mode === "live" && (!/^\d{5,7}$/.test(creds.shortcode) || !/^\d{5,7}$/.test(partyB))) {
    throw new Error("Invalid M-Pesa Express shortcode or receiving Till.");
  }
  return { transactionType, partyB };
}

/** Daraja callback endpoints derived from the configured public base URL. */
export function callbackUrls(creds: DarajaCredentials) {
  const base = creds.callbackBaseUrl.replace(/\/+$/, "");
  return {
    base,
    stkResult: securedCallbackUrl(`${base}/api/pay/mpesa/callback`, "stk"),
    stkTimeout: securedCallbackUrl(`${base}/api/pay/mpesa/timeout`, "stk-timeout"),
    c2bConfirmation: securedCallbackUrl(`${base}/api/pay/mpesa/c2b`, "c2b"),
    b2cResult: securedCallbackUrl(`${base}/api/pay/mpesa/b2c/result`, "b2c"),
  };
}

function apiBase(creds: DarajaCredentials): string {
  return creds.environment === "production"
    ? "https://api.safaricom.co.ke"
    : "https://sandbox.safaricom.co.ke";
}

/** 07XX / 2547XX / +2547XX → 2547XXXXXXXX (Daraja format), null if invalid. */
export function toMpesaMsISDN(input: string): string | null {
  const digits = input.replace(/\D/g, "");
  if (/^254(7|1)\d{8}$/.test(digits)) return digits;
  if (/^0(7|1)\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
  if (/^(7|1)\d{8}$/.test(digits)) return `254${digits}`;
  return null;
}

/** Daraja timestamps are Nairobi time (EAT, UTC+3): YYYYMMDDHHmmss */
function mpesaTimestamp(): string {
  const eat = new Date(Date.now() + 3 * 60 * 60 * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `${eat.getUTCFullYear()}${p(eat.getUTCMonth() + 1)}${p(eat.getUTCDate())}` +
    `${p(eat.getUTCHours())}${p(eat.getUTCMinutes())}${p(eat.getUTCSeconds())}`
  );
}

function stkPassword(creds: DarajaCredentials, timestamp: string): string {
  return Buffer.from(`${creds.shortcode}${creds.passkey}${timestamp}`).toString("base64");
}

/** Security credential for B2C/Reversal: pre-encrypted, or encrypt the
 *  initiator password with the Safaricom public cert (RSA PKCS#1 v1.5). */
function securityCredential(creds: DarajaCredentials): string | null {
  if (creds.securityCredential) return creds.securityCredential;
  if (creds.initiatorPassword && creds.cert) {
    try {
      const encrypted = crypto.publicEncrypt(
        { key: certsToPemKey(creds.cert), padding: crypto.constants.RSA_PKCS1_PADDING },
        Buffer.from(creds.initiatorPassword, "utf8"),
      );
      return encrypted.toString("base64");
    } catch {
      return null;
    }
  }
  return null;
}

/** Safaricom publishes a X.509 CERT; crypto wants a public key — extract it. */
function certsToPemKey(certPem: string): string {
  if (certPem.includes("BEGIN PUBLIC KEY")) return certPem;
  try {
    const x509 = new crypto.X509Certificate(certPem);
    return x509.publicKey.export({ type: "spki", format: "pem" }).toString();
  } catch {
    return certPem; // let publicEncrypt surface the real error
  }
}

// ─── Live HTTP plumbing ──────────────────────────────────────────────────────

interface TokenCache {
  key: string;
  token: string;
  expiresAt: number;
}
const gToken = globalThis as unknown as { __darajaToken?: TokenCache };

async function darajaFetch(url: string, init: RequestInit): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20_000);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal, cache: "no-store" });
  } finally {
    clearTimeout(timer);
  }
}

/** OAuth access token — cached until ~60s before expiry. Throws on failure. */
export async function getAccessToken(creds: DarajaCredentials): Promise<string> {
  const cacheKey = `${creds.environment}:${creds.consumerKey}`;
  const cached = gToken.__darajaToken;
  if (cached && cached.key === cacheKey && cached.expiresAt > Date.now()) return cached.token;

  const auth = Buffer.from(`${creds.consumerKey}:${creds.consumerSecret}`).toString("base64");
  const res = await darajaFetch(`${apiBase(creds)}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${auth}` },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Daraja OAuth failed (${res.status}): ${text.slice(0, 200)}`);
  }
  const data = (await res.json()) as { access_token: string; expires_in: string };
  gToken.__darajaToken = {
    key: cacheKey,
    token: data.access_token,
    expiresAt: Date.now() + (parseInt(data.expires_in || "3599", 10) - 60) * 1000,
  };
  return data.access_token;
}

// ─── STK Push (Lipa na M-Pesa Online) ────────────────────────────────────────

export interface StkPushResult {
  ok: boolean;
  checkoutRequestId: string;
  merchantRequestId: string;
  responseCode: string;
  responseDescription: string;
}

/** Initiates the STK push. Mock: accepted instantly (the Pay Sheet's verify
 *  step simulates the customer). Live: real Daraja request; the customer
 *  answers on their phone and Daraja posts the result to our callback. */
export async function stkPush(phone: string, amount: number, ref: string, intentId?: string): Promise<StkPushResult> {
  if (amount <= 0) throw new Error("STK push amount must be positive");
  const creds = await resolveDaraja();

  if (creds.mode === "mock") {
    return {
      ok: true,
      checkoutRequestId: generateCheckoutRequestId(),
      merchantRequestId: generateMerchantRequestId(),
      responseCode: "0",
      responseDescription: `Success. Request accepted for processing — ref ${ref}`,
    };
  }

  const party = toMpesaMsISDN(phone);
  if (!party) {
    return {
      ok: false,
      checkoutRequestId: "",
      merchantRequestId: "",
      responseCode: "400",
      responseDescription: "Invalid M-Pesa number — use 07XX or 2547XX format",
    };
  }
  let urls: ReturnType<typeof callbackUrls>;
  try {
    urls = callbackUrls(creds);
  } catch (e) {
    return {
      ok: false,
      checkoutRequestId: "",
      merchantRequestId: "",
      responseCode: "400",
      responseDescription: e instanceof Error ? e.message : "M-Pesa callback security is not configured",
    };
  }
  if (!urls.base) {
    return {
      ok: false,
      checkoutRequestId: "",
      merchantRequestId: "",
      responseCode: "400",
      responseDescription: "Callback base URL is not configured — set it in Admin → Payments",
    };
  }
  const stkResultUrl = intentId
    ? `${urls.stkResult}&intent=${encodeURIComponent(intentId)}`
    : urls.stkResult;
  const timestamp = mpesaTimestamp();
  try {
    const { transactionType, partyB } = stkCollection(creds);
    const token = await getAccessToken(creds);
    const res = await darajaFetch(`${apiBase(creds)}/mpesa/stkpush/v1/processrequest`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        BusinessShortCode: creds.shortcode,
        Password: stkPassword(creds, timestamp),
        Timestamp: timestamp,
        TransactionType: transactionType,
        Amount: Math.round(amount),
        PartyA: party,
        PartyB: partyB,
        PhoneNumber: party,
        CallBackURL: stkResultUrl,
        AccountReference: ref.slice(0, 12),
        TransactionDesc: `Mi-Reli fare ${ref}`.slice(0, 20),
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ResponseCode?: string;
      ResponseDescription?: string;
      errorMessage?: string;
      CheckoutRequestID?: string;
      MerchantRequestID?: string;
    };
    if (data.ResponseCode === "0" && data.CheckoutRequestID) {
      return {
        ok: true,
        checkoutRequestId: data.CheckoutRequestID,
        merchantRequestId: data.MerchantRequestID || "",
        responseCode: "0",
        responseDescription: data.ResponseDescription || "Success. Request accepted for processing",
      };
    }
    return {
      ok: false,
      checkoutRequestId: "",
      merchantRequestId: "",
      responseCode: data.ResponseCode || String(res.status),
      responseDescription: data.errorMessage || data.ResponseDescription || "STK push rejected by Daraja",
    };
  } catch (e) {
    return {
      ok: false,
      checkoutRequestId: "",
      merchantRequestId: "",
      responseCode: RESULT_CODES.TIMEOUT,
      responseDescription: `Could not reach Daraja: ${e instanceof Error ? e.message : "network error"}`,
    };
  }
}

export interface StkQueryResult {
  resultCode: string;
  resultDesc: string;
  mpesaReceipt?: string;
  /** True when Daraja has no terminal result yet (still processing / unknown) —
   *  callers must NOT mark the transaction failed in this case. */
  pending?: boolean;
}

function extractReceipt(items: { Name: string; Value?: unknown }[] | undefined): string | undefined {
  const hit = items?.find((i) => i.Name === "MpesaReceiptNumber");
  return typeof hit?.Value === "string" ? hit.Value : undefined;
}

/** Poll the outcome of an STK push.
 *  Mock: always succeeds (the demo "verify" tap = the customer's PIN).
 *  Live: real stkpushquery — pending while the customer hasn't acted. */
export async function queryStkResult(checkoutRequestId: string): Promise<StkQueryResult> {
  const creds = await resolveDaraja();
  if (creds.mode === "mock") {
    return {
      resultCode: RESULT_CODES.SUCCESS,
      resultDesc: "The service request is processed successfully.",
      mpesaReceipt: generateMpesaReceipt(),
    };
  }
  const timestamp = mpesaTimestamp();
  try {
    const token = await getAccessToken(creds);
    const res = await darajaFetch(`${apiBase(creds)}/mpesa/stkpushquery/v1/query`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        BusinessShortCode: creds.shortcode,
        Password: stkPassword(creds, timestamp),
        Timestamp: timestamp,
        CheckoutRequestID: checkoutRequestId,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ResultCode?: string;
      ResultDesc?: string;
      errorMessage?: string;
      errorCode?: string;
      CallbackMetadata?: { Item?: { Name: string; Value?: unknown }[] };
    };
    if (typeof data.ResultCode === "string") {
      return {
        resultCode: data.ResultCode,
        resultDesc: data.ResultDesc || "Query result",
        mpesaReceipt:
          data.ResultCode === RESULT_CODES.SUCCESS
            ? extractReceipt(data.CallbackMetadata?.Item)
            : undefined,
      };
    }
    // No terminal result yet — the customer hasn't answered (or ID unknown yet)
    return {
      resultCode: "",
      resultDesc: data.errorMessage || data.errorCode || "Still processing — try again shortly",
      pending: true,
    };
  } catch (e) {
    return {
      resultCode: "",
      resultDesc: `Could not reach Daraja: ${e instanceof Error ? e.message : "network error"}`,
      pending: true,
    };
  }
}

// ─── Transaction Status (missed-callback recovery) ───────────────────────────

/** Resolve an ambiguous payment. ws_CO_* ids are polled via stkpushquery;
 *  M-Pesa receipts go through the Transaction Status endpoint.
 *  Mock: always resolves as paid — the demo point is that the sweep recovers
 *  what a lost webhook would have dropped. */
export async function transactionStatus(
  transactionId: string,
): Promise<StkQueryResult> {
  const creds = await resolveDaraja();
  if (creds.mode === "mock") {
    return {
      resultCode: RESULT_CODES.SUCCESS,
      resultDesc: `Transaction completed successfully (recovered via status query for ${transactionId})`,
      mpesaReceipt: generateMpesaReceipt(),
    };
  }
  if (transactionId.startsWith("ws_CO_")) return queryStkResult(transactionId);

  const initiator = securityCredential(creds);
  if (!creds.initiatorName || !initiator) {
    return {
      resultCode: RESULT_CODES.INVALID_INITIATOR,
      resultDesc: "Transaction Status needs the B2C initiator name + security credential (Admin → Payments)",
    };
  }
  const urls = callbackUrls(creds);
  try {
    const token = await getAccessToken(creds);
    const res = await darajaFetch(`${apiBase(creds)}/mpesa/transactionstatus/v1/query`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        Initiator: creds.initiatorName,
        SecurityCredential: initiator,
        CommandID: "TransactionStatusQuery",
        TransactionID: transactionId,
        PartyA: creds.b2cShortcode || creds.shortcode,
        IdentifierType: "4",
        ResultURL: urls.b2cResult,
        QueueTimeOutURL: urls.stkTimeout,
        Remarks: "Mi-Reli reconciliation sweep",
        Occasion: "reconciliation",
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ResponseCode?: string;
      ResponseDescription?: string;
      errorMessage?: string;
    };
    if (data.ResponseCode === "0") {
      // Accepted — the authoritative result lands on the b2c result webhook.
      return {
        resultCode: "",
        resultDesc: "Status query accepted — result will arrive on the webhook",
        pending: true,
      };
    }
    return {
      resultCode: data.ResponseCode || RESULT_CODES.TIMEOUT,
      resultDesc: data.errorMessage || data.ResponseDescription || "Status query rejected",
    };
  } catch (e) {
    return {
      resultCode: "",
      resultDesc: `Could not reach Daraja: ${e instanceof Error ? e.message : "network error"}`,
      pending: true,
    };
  }
}

// ─── Reversal (full refund, short window) ────────────────────────────────────

export interface DarajaResultCode {
  settled?: boolean;
  conversationId?: string;
  originatorId?: string;
  receipt?: string;
  resultCode: string;
  resultDesc: string;
}

export async function reversal(params: {
  transactionId: string; // original M-Pesa receipt
  amount: number;
  resultUrl?: string;
  timeoutUrl?: string;
  remarks?: string;
}): Promise<DarajaResultCode> {
  const creds = await resolveDaraja();
  if (creds.mode !== "mock" && (!params.resultUrl || !params.timeoutUrl)) {
    return { resultCode: "NOT_CONFIGURED", resultDesc: "Live refunds require a durable attempt and correlated callback URLs. No reversal was sent." };
  }
  if (creds.mode === "mock") {
    if (state.injectNextRefundFailure) {
      state.injectNextRefundFailure = false;
      return {
        resultCode: RESULT_CODES.INVALID_INITIATOR,
        resultDesc: "Reversal rejected: invalid initiator credentials (simulated failure)",
      };
    }
    return {
      resultCode: RESULT_CODES.SUCCESS,
      resultDesc: `Reversal of KSh ${params.amount} on ${params.transactionId} accepted`,
      settled: true,
      receipt: generateMpesaReceipt(),
    };
  }

  const initiator = securityCredential(creds);
  if (!creds.initiatorName || !initiator) {
    return {
      resultCode: RESULT_CODES.INVALID_INITIATOR,
      resultDesc: "Reversal needs the B2C initiator name + security credential (Admin → Payments)",
    };
  }
  try {
    const token = await getAccessToken(creds);
    const res = await darajaFetch(`${apiBase(creds)}/mpesa/reversal/v1/request`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        Initiator: creds.initiatorName,
        SecurityCredential: initiator,
        CommandID: "TransactionReversal",
        TransactionID: params.transactionId,
        Amount: Math.round(params.amount),
        ReceiverParty: creds.b2cShortcode || creds.shortcode,
        RecieverIdentifierType: "11", // Safaricom's spelling — do not "fix"
        ResultURL: params.resultUrl,
        QueueTimeOutURL: params.timeoutUrl,
        Remarks: (params.remarks || "Mi-Reli refund").slice(0, 100),
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ResponseCode?: string;
      ResponseDescription?: string;
      errorMessage?: string;
      ConversationID?: string;
      OriginatorConversationID?: string;
    };
    if (data.ResponseCode === "0") {
      return {
        resultCode: "ACCEPTED",
        resultDesc: data.ResponseDescription || "Reversal accepted",
        settled: false,
        conversationId: data.ConversationID,
        originatorId: data.OriginatorConversationID,
      };
    }
    return {
      resultCode: data.ResponseCode || RESULT_CODES.TIMEOUT,
      resultDesc: data.errorMessage || data.ResponseDescription || "Reversal rejected",
    };
  } catch (e) {
    return {
      resultCode: RESULT_CODES.TIMEOUT,
      resultDesc: `Could not reach Daraja: ${e instanceof Error ? e.message : "network error"}`,
    };
  }
}

// ─── B2C (policy refunds outside the window + driver payouts) ────────────────

export async function b2c(params: {
  receiverPhone: string;
  amount: number;
  remarks?: string;
  resultUrl?: string;
  timeoutUrl?: string;
  originatorId?: string;
  apiVersion?: "v1" | "v3";
}): Promise<DarajaResultCode> {
  const creds = await resolveDaraja();
  const apiVersion = params.apiVersion ?? "v3";
  if (creds.mode !== "mock" && !b2cProductApproved()) {
    return {
      resultCode: "B2C_NOT_APPROVED",
      resultDesc: "B2C is not enabled: product approval and a dedicated payout initiator must be verified first. No money was sent.",
    };
  }
  if (creds.mode !== "mock" && (!params.resultUrl || !params.timeoutUrl || (apiVersion === "v3" && !params.originatorId))) {
    throw new Error("B2C requires a durable settlement attempt and correlated callback endpoints.");
  }
  if (creds.mode === "mock") {
    if (state.injectNextPayoutFailure) {
      state.injectNextPayoutFailure = false;
      return {
        resultCode: RESULT_CODES.INVALID_RECEIVER,
        resultDesc: "B2C rejected: invalid receiver number (simulated failure)",
      };
    }
    if (INVALID_B2C_NUMBERS.has(params.receiverPhone)) {
      return {
        resultCode: RESULT_CODES.INVALID_RECEIVER,
        resultDesc: `B2C rejected: receiver ${params.receiverPhone} is invalid or deregistered`,
      };
    }
    return {
      resultCode: RESULT_CODES.SUCCESS,
      resultDesc: "Local simulated settlement confirmed",
      settled: true,
      receipt: generateMpesaReceipt(),
    };
  }

  const party = toMpesaMsISDN(params.receiverPhone);
  if (!party) {
    return {
      resultCode: RESULT_CODES.INVALID_RECEIVER,
      resultDesc: `B2C rejected: receiver ${params.receiverPhone} is not a valid Safaricom number`,
    };
  }
  const initiator = securityCredential(creds);
  if (!creds.initiatorName || !initiator) {
    return {
      resultCode: RESULT_CODES.INVALID_INITIATOR,
      resultDesc: "B2C needs the initiator name + security credential (Admin → Payments)",
    };
  }
  try {
    const token = await getAccessToken(creds);
    const res = await darajaFetch(`${apiBase(creds)}/mpesa/b2c/${apiVersion}/paymentrequest`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(apiVersion === "v3" ? { OriginatorConversationID: params.originatorId } : {}),
        InitiatorName: creds.initiatorName,
        SecurityCredential: initiator,
        CommandID: "BusinessPayment",
        Amount: Math.round(params.amount),
        PartyA: creds.b2cShortcode || creds.shortcode,
        PartyB: party,
        Remarks: (params.remarks || "Mi-Reli payout").slice(0, 100),
        QueueTimeOutURL: params.timeoutUrl,
        ResultURL: params.resultUrl,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ResponseCode?: string;
      ResponseDescription?: string;
      errorMessage?: string;
      ConversationID?: string;
      OriginatorConversationID?: string;
    };
    if (data.ResponseCode === "0") {
      return {
        resultCode: "ACCEPTED",
        resultDesc: data.ResponseDescription || "B2C accepted",
        settled: false,
        conversationId: data.ConversationID,
        originatorId: apiVersion === "v1" ? data.OriginatorConversationID : params.originatorId,
      };
    }
    return {
      resultCode: data.ResponseCode || RESULT_CODES.TIMEOUT,
      resultDesc: data.errorMessage || data.ResponseDescription || "B2C rejected",
    };
  } catch (e) {
    return {
      resultCode: RESULT_CODES.TIMEOUT,
      resultDesc: `Could not reach Daraja: ${e instanceof Error ? e.message : "network error"}`,
    };
  }
}

export function driverPayoutProviderReady(creds: DarajaCredentials): boolean {
  if (creds.mode === "mock") return isLocalDemoEnabled();
  if (!b2cProductApproved()) return false;
  if (process.env.MPESA_LIVE_PAYOUTS_ENABLED !== "true" || creds.environment !== "production" ||
    !/^\d{5,7}$/.test(creds.b2cShortcode) || !creds.initiatorName) return false;
  try {
    return new URL(creds.callbackBaseUrl).protocol === "https:" && Boolean(securityCredential(creds));
  } catch {
    return false;
  }
}

// ─── Product approval & additional approved Daraja products ──────────────────

/**
 * Products the platform owner has confirmed are approved on the Daraja app.
 * This is an operational allow-list, not a capability claim: a product that is
 * not listed here (or explicitly flagged) is refused before any HTTP request.
 * B2C is deliberately NOT in the default list — its approval and initiator
 * must be verified separately and enabled explicitly.
 */
export const DARAJA_PRODUCTS = [
  "stk_push",
  "c2b",
  "dynamic_qr",
  "transaction_status",
  "account_balance",
  "pull_transactions",
  "b2c",
  "reversal",
] as const;
export type DarajaProduct = (typeof DARAJA_PRODUCTS)[number];
export const DEFAULT_APPROVED_PRODUCTS: readonly DarajaProduct[] = [
  "stk_push",
  "c2b",
  "dynamic_qr",
  "transaction_status",
  "account_balance",
  "pull_transactions",
];

function approvedProductSet(): Set<string> {
  const raw = process.env.MPESA_APPROVED_PRODUCTS;
  if (raw === undefined || raw.trim() === "") return new Set(DEFAULT_APPROVED_PRODUCTS);
  return new Set(raw.split(",").map((value) => value.trim().toLowerCase()).filter(Boolean));
}

export function isDarajaProductApproved(product: DarajaProduct): boolean {
  return approvedProductSet().has(product);
}

/** B2C payouts need an explicit approval flag as well as live credential gates. */
export function b2cProductApproved(): boolean {
  return process.env.MPESA_B2C_PRODUCT_APPROVED === "true" || isDarajaProductApproved("b2c");
}

export type DarajaProductState = {
  product: DarajaProduct;
  approved: boolean;
  implemented: boolean;
  liveConfigured: boolean;
  ready: boolean;
  note: string;
};

/** Read-only readiness table for admin/ops display. Never calls Daraja. */
export function darajaProductStatus(creds: DarajaCredentials): DarajaProductState[] {
  const initiator = Boolean(creds.initiatorName && securityCredential(creds));
  const shortcodeOk = /^\d{5,7}$/.test(creds.shortcode);
  const collectionConfigured = creds.mode === "live" && shortcodeOk && Boolean(creds.consumerKey && creds.consumerSecret && creds.passkey);
  const queryConfigured = creds.mode === "live" && shortcodeOk && Boolean(creds.consumerKey && creds.consumerSecret) && initiator;
  const row = (
    product: DarajaProduct,
    approved: boolean,
    liveConfigured: boolean,
    note: string,
    implemented = true,
    enabled = true,
  ): DarajaProductState => ({
    product,
    approved,
    implemented,
    liveConfigured,
    ready: enabled && approved && implemented && liveConfigured,
    note,
  });
  return [
    row("stk_push", isDarajaProductApproved("stk_push"), collectionConfigured, "Lipa na M-Pesa Online (passenger fares)."),
    row("c2b", isDarajaProductApproved("c2b"), collectionConfigured, "Paybill confirmations routed to bookings and City Rides."),
    row("dynamic_qr", isDarajaProductApproved("dynamic_qr"), collectionConfigured, "Dynamic QR generation for passenger checkout."),
    row("transaction_status", isDarajaProductApproved("transaction_status"), queryConfigured, "Missed-callback recovery sweep (needs initiator)."),
    row("account_balance", isDarajaProductApproved("account_balance"), queryConfigured, "Read-only float balance query (needs initiator)."),
    row("pull_transactions", isDarajaProductApproved("pull_transactions"), queryConfigured, "Read-only transaction reconciliation pull (needs initiator)."),
    row("b2c", b2cProductApproved(), driverPayoutProviderReady(creds), "Driver/founder payouts. Requires explicit approval, dedicated initiator and MPESA_LIVE_PAYOUTS_ENABLED=true."),
    row("reversal", false, false, "Reversals are intentionally disabled for this pilot.", true, false),
  ];
}

/** Register the C2B v2 confirmation/validation URLs with Safaricom. */
export async function registerC2bUrls(): Promise<{ ok: boolean; mode: string; responseCode?: string; responseDescription: string }> {
  const creds = await resolveDaraja();
  if (!isDarajaProductApproved("c2b")) {
    return { ok: false, mode: creds.mode, responseCode: "PRODUCT_NOT_APPROVED", responseDescription: "C2B is not in the approved Daraja product list." };
  }
  if (creds.mode === "mock") {
    return { ok: true, mode: "mock", responseCode: "0", responseDescription: "Simulated C2B v2 URL registration (no request sent)." };
  }
  const urls = callbackUrls(creds);
  try {
    if (new URL(urls.base).protocol !== "https:") {
      return { ok: false, mode: creds.mode, responseCode: "400", responseDescription: "C2B URLs require a public HTTPS callback base." };
    }
  } catch {
    return { ok: false, mode: creds.mode, responseCode: "400", responseDescription: "Callback base URL is invalid." };
  }
  try {
    const token = await getAccessToken(creds);
    const res = await darajaFetch(`${apiBase(creds)}/mpesa/c2b/v2/registerurl`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        ShortCode: creds.shortcode,
        ResponseType: "Completed",
        ConfirmationURL: urls.c2bConfirmation,
        ValidationURL: urls.c2bConfirmation,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { ResponseCode?: string; ResponseDescription?: string; errorMessage?: string };
    const ok = data.ResponseCode === "0";
    return {
      ok,
      mode: creds.mode,
      responseCode: data.ResponseCode || String(res.status),
      responseDescription: ok ? data.ResponseDescription || "C2B URLs registered" : data.errorMessage || data.ResponseDescription || "C2B registration rejected",
    };
  } catch (e) {
    return { ok: false, mode: creds.mode, responseCode: RESULT_CODES.TIMEOUT, responseDescription: `Could not reach Daraja: ${e instanceof Error ? e.message : "network error"}` };
  }
}

/** Generate a Dynamic QR for a payer. The QR payload is returned to the caller only. */
export async function generateDynamicQr(params: {
  amount: number;
  refNo: string;
  merchantName?: string;
  trxCode?: string;
}): Promise<{ ok: boolean; mode: string; qrData?: string; responseCode: string; responseDescription: string }> {
  const creds = await resolveDaraja();
  const amount = Math.round(params.amount);
  const refNo = (params.refNo || "").trim();
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    return { ok: false, mode: creds.mode, responseCode: "400", responseDescription: "QR amount must be a positive whole shilling value." };
  }
  if (!refNo || refNo.length > 12) {
    return { ok: false, mode: creds.mode, responseCode: "400", responseDescription: "QR reference must be 1–12 characters." };
  }
  if (!isDarajaProductApproved("dynamic_qr")) {
    return { ok: false, mode: creds.mode, responseCode: "PRODUCT_NOT_APPROVED", responseDescription: "Dynamic QR is not in the approved Daraja product list." };
  }
  if (creds.mode === "mock") {
    return { ok: true, mode: "mock", qrData: `SIM-QR:${refNo}:KES${amount}`, responseCode: "0", responseDescription: "Simulated dynamic QR (no request sent)." };
  }
  try {
    const token = await getAccessToken(creds);
    const res = await darajaFetch(`${apiBase(creds)}/mpesa/qrcode/v1/generate`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        MerchantName: (params.merchantName || "MIRELI").slice(0, 30),
        RefNo: refNo,
        Amount: amount,
        TrxCode: params.trxCode || process.env.MPESA_QR_TRX_CODE?.trim() || "BG",
        CPI: creds.shortcode,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { ResponseCode?: string; ResponseDescription?: string; QRCode?: string; errorMessage?: string };
    if (data.ResponseCode === "0" && data.QRCode) {
      return { ok: true, mode: creds.mode, qrData: data.QRCode, responseCode: "0", responseDescription: data.ResponseDescription || "QR generated" };
    }
    return { ok: false, mode: creds.mode, responseCode: data.ResponseCode || String(res.status), responseDescription: data.errorMessage || data.ResponseDescription || "QR generation rejected" };
  } catch (e) {
    return { ok: false, mode: creds.mode, responseCode: RESULT_CODES.TIMEOUT, responseDescription: `Could not reach Daraja: ${e instanceof Error ? e.message : "network error"}` };
  }
}

/** Request the M-Pesa float balance. Result is delivered asynchronously to the callback. */
export async function accountBalance(params?: { resultUrl?: string; timeoutUrl?: string }): Promise<{
  ok: boolean; mode: string; pending: boolean; responseCode: string; responseDescription: string; conversationId?: string;
}> {
  const creds = await resolveDaraja();
  if (!isDarajaProductApproved("account_balance")) {
    return { ok: false, mode: creds.mode, pending: false, responseCode: "PRODUCT_NOT_APPROVED", responseDescription: "Account Balance is not in the approved Daraja product list." };
  }
  if (creds.mode === "mock") {
    return { ok: true, mode: "mock", pending: false, responseCode: "0", responseDescription: "Simulated Account Balance query (no request sent; no balance was read)." };
  }
  const initiator = securityCredential(creds);
  if (!creds.initiatorName || !initiator) {
    return { ok: false, mode: creds.mode, pending: false, responseCode: RESULT_CODES.INVALID_INITIATOR, responseDescription: "Account Balance needs an initiator name + security credential." };
  }
  const urls = callbackUrls(creds);
  const resultUrl = params?.resultUrl || urls.b2cResult;
  const timeoutUrl = params?.timeoutUrl || urls.stkTimeout;
  try {
    const token = await getAccessToken(creds);
    const res = await darajaFetch(`${apiBase(creds)}/mpesa/accountbalance/v1/query`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        Initiator: creds.initiatorName,
        SecurityCredential: initiator,
        CommandID: "AccountBalance",
        PartyA: creds.b2cShortcode || creds.shortcode,
        IdentifierType: "4",
        ResultURL: resultUrl,
        QueueTimeOutURL: timeoutUrl,
        Remarks: "Mi-Reli reconciliation balance",
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { ResponseCode?: string; ResponseDescription?: string; errorMessage?: string; ConversationID?: string };
    if (data.ResponseCode === "0") {
      return { ok: true, mode: creds.mode, pending: true, responseCode: "0", responseDescription: data.ResponseDescription || "Account Balance request accepted", conversationId: data.ConversationID };
    }
    return { ok: false, mode: creds.mode, pending: false, responseCode: data.ResponseCode || String(res.status), responseDescription: data.errorMessage || data.ResponseDescription || "Account Balance rejected" };
  } catch (e) {
    return { ok: false, mode: creds.mode, pending: false, responseCode: RESULT_CODES.TIMEOUT, responseDescription: `Could not reach Daraja: ${e instanceof Error ? e.message : "network error"}` };
  }
}

/** Pull transaction history for reconciliation. Dates use "YYYY-MM-DD HH:mm:ss" (EAT). */
export async function pullTransactions(params: {
  startDate: string;
  endDate: string;
  offsetValue?: number;
  shortcode?: string;
  resultUrl?: string;
  timeoutUrl?: string;
}): Promise<{ ok: boolean; mode: string; pending: boolean; responseCode: string; responseDescription: string; conversationId?: string }> {
  const creds = await resolveDaraja();
  if (!isDarajaProductApproved("pull_transactions")) {
    return { ok: false, mode: creds.mode, pending: false, responseCode: "PRODUCT_NOT_APPROVED", responseDescription: "Pull Transactions is not in the approved Daraja product list." };
  }
  const stamp = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
  if (!stamp.test(params.startDate) || !stamp.test(params.endDate)) {
    return { ok: false, mode: creds.mode, pending: false, responseCode: "400", responseDescription: 'Dates must use "YYYY-MM-DD HH:mm:ss".' };
  }
  if (creds.mode === "mock") {
    return { ok: true, mode: "mock", pending: false, responseCode: "0", responseDescription: "Simulated Pull Transactions (no request sent; no transactions returned)." };
  }
  const initiator = securityCredential(creds);
  if (!creds.initiatorName || !initiator) {
    return { ok: false, mode: creds.mode, pending: false, responseCode: RESULT_CODES.INVALID_INITIATOR, responseDescription: "Pull Transactions needs an initiator name + security credential." };
  }
  const urls = callbackUrls(creds);
  try {
    const token = await getAccessToken(creds);
    const res = await darajaFetch(`${apiBase(creds)}/mpesa/pulltransactions/v1/query`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        ShortCode: params.shortcode || creds.shortcode,
        StartDate: params.startDate,
        EndDate: params.endDate,
        OffsetValue: String(Math.max(0, Math.trunc(params.offsetValue ?? 0))),
        CommandID: "PullTransactions",
        IdentifierType: "4",
        ResultURL: params.resultUrl || urls.b2cResult,
        QueueTimeOutURL: params.timeoutUrl || urls.stkTimeout,
        Initiator: creds.initiatorName,
        SecurityCredential: initiator,
        Remarks: "Mi-Reli transaction reconciliation",
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { ResponseCode?: string; ResponseDescription?: string; errorMessage?: string; ConversationID?: string };
    if (data.ResponseCode === "0") {
      return { ok: true, mode: creds.mode, pending: true, responseCode: "0", responseDescription: data.ResponseDescription || "Pull Transactions accepted", conversationId: data.ConversationID };
    }
    return { ok: false, mode: creds.mode, pending: false, responseCode: data.ResponseCode || String(res.status), responseDescription: data.errorMessage || data.ResponseDescription || "Pull Transactions rejected" };
  } catch (e) {
    return { ok: false, mode: creds.mode, pending: false, responseCode: RESULT_CODES.TIMEOUT, responseDescription: `Could not reach Daraja: ${e instanceof Error ? e.message : "network error"}` };
  }
}

// ─── Admin connection test ───────────────────────────────────────────────────

export async function testConnection(): Promise<{ ok: boolean; message: string; mode: string }> {
  const creds = await resolveDaraja();
  if (creds.mode === "mock") {
    const missing = [
      !creds.consumerKey && "Consumer Key",
      !creds.consumerSecret && "Consumer Secret",
      !creds.shortcode && "Shortcode (Paybill)",
      !creds.passkey && "Passkey",
    ].filter(Boolean) as string[];
    return {
      ok: false,
      mode: "mock",
      message: missing.length
        ? `Still in demo simulation — missing: ${missing.join(", ")}. Save the credentials, then test again.`
        : "Forced to demo simulation by MPESA_MODE=mock.",
    };
  }
  try {
    const token = await getAccessToken(creds);
    const urls = callbackUrls(creds);
    const warnings: string[] = [];
    if (!urls.base) warnings.push("no callback base URL set (STK push results would be lost — set it before going live)");
    if (!creds.initiatorName || !securityCredential(creds)) warnings.push("B2C/Reversal initiator not configured (payouts and cash refunds would fail)");
    return {
      ok: true,
      mode: creds.mode,
      message:
        `OAuth OK — token acquired from ${creds.environment} (${token.slice(0, 6)}…). ` +
        (warnings.length ? `Note: ${warnings.join("; ")}.` : "Callbacks and initiator are configured."),
    };
  } catch (e) {
    return {
      ok: false,
      mode: creds.mode,
      message: `Connection failed: ${e instanceof Error ? e.message : "unknown error"}`,
    };
  }
}
