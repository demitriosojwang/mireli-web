import { DriverError } from "@/lib/driver/errors";

/**
 * Mireli's SMS transport: error302 Connect (our own gateway), never a public
 * aggregator. The API key stays on the server. Public Mireli clients cannot
 * call Connect directly, and generic SMS is disabled for this project.
 */
export function connectConfigured(): boolean {
  return !!process.env.E302_CONNECT_BASE_URL?.trim() && !!process.env.E302_API_KEY?.trim();
}

export function connectNotConfiguredError(): DriverError {
  return new DriverError(503, "SMS_NOT_CONFIGURED", "Phone verification is not configured yet.");
}

/** One POST helper. verify/consume distinguish 401 (bad code) from 503
 *  (Connect down); request maps every failure to 503. */
async function connectPost<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const base = process.env.E302_CONNECT_BASE_URL!.replace(/\/$/, "");
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.E302_API_KEY}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const result = (await response.json().catch(() => null)) as T | null;
  if (!response.ok || !result) {
    const errCode = (result as { code?: string } | null)?.code;
    // A bad/expired/already-used code is INVALID_CHALLENGE (bad code, not an
    // outage). Any other failure (revoked key, 5xx, network) stays 503.
    if (errCode === "INVALID_CHALLENGE") {
      throw new DriverError(401, "INVALID_CHALLENGE", "The code is invalid or expired.");
    }
    throw new DriverError(503, "SMS_UNAVAILABLE", "The verification message could not be sent. Try again later.");
  }
  return result;
}

export type ConnectOtpRequest = {
  ok: boolean;
  challengeId: string;
  expiresAt: string;
  cooldownSeconds: number;
  messageId: string;
};

export type ConnectOtpVerify = {
  ok: boolean;
  verified: boolean;
  challengeId: string;
  phone: string;
  purpose: string;
};

/** Ask Connect to create a challenge and queue the SMS. The code never touches Mireli. */
export async function connectRequestOtp(phone: string, purpose: string, appName: string): Promise<ConnectOtpRequest> {
  return connectPost<ConnectOtpRequest>("/v1/otp/request", { phone, purpose, appName, locale: "en" });
}

/** Verify a code with Connect once. Returns the verified phone/purpose. */
export async function connectVerifyOtp(challengeId: string, code: string, purpose?: string): Promise<ConnectOtpVerify> {
  const result = await connectPost<ConnectOtpVerify>("/v1/otp/verify", {
    challengeId, code, ...(purpose ? { purpose } : {}),
  });
  if (!result.verified) {
    throw new DriverError(401, "INVALID_CHALLENGE", "The code is invalid or expired.");
  }
  return result;
}

/**
 * Mark a verified challenge consumed so it cannot be replayed for a second
 * account action. Explicit, not best-effort: if Connect cannot consume, the
 * caller must fail closed (session creation is rolled back / not released).
 */
export async function connectConsumeOtp(challengeId: string): Promise<void> {
  await connectPost("/v1/otp/consume", { challengeId });
}

/**
 * Undo a verify whose account action did not finish (e.g. first-time setup
 * still needs a name). Returns the challenge to PENDING so the same code can
 * be presented once more at the setup step. Best-effort: if undo fails the
 * challenge expires unused rather than being reusable.
 */
export async function connectUndoVerifyOtp(challengeId: string): Promise<void> {
  await connectPost("/v1/otp/undo-verify", { challengeId }).catch(() => undefined);
}

/** Best-effort cancel of a queued code (e.g. when delivery setup failed). */
export async function connectCancelOtp(challengeId: string): Promise<void> {
  await connectPost("/v1/otp/cancel", { challengeId }).catch(() => undefined);
}
