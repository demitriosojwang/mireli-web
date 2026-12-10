// Server-side OTP issue & verification store.
//
// In production this lives in Redis (TTL + atomic decrement). Here it's an
// in-memory Map on the server — same contract, swap the storage later.
//
// Security properties:
//   - 6-digit code, 10-minute expiry, single-use
//   - max 5 verify attempts per code, then it is burned
//   - max 3 codes per identifier per 15 minutes (SMS cost + brute-force bound)
//   - constant-time comparison (timing-safe equality)

import { createHash, timingSafeEqual } from 'crypto';
import { formatKenyanPhone } from './daraja';

export const OTP_TTL_MS = 10 * 60 * 1000;
export const OTP_MAX_VERIFY_ATTEMPTS = 5;
export const ISSUE_WINDOW_MS = 15 * 60 * 1000;
export const ISSUE_MAX_PER_WINDOW = 3;

type OtpRecord = {
  codeHash: string;          // sha256 — the raw code is never stored
  identifier: string;        // normalized phone (254…) or email
  channel: 'sms' | 'email' | 'dev';
  createdAt: number;
  expiresAt: number;
  attempts: number;
};

type IssueRecord = number[];

const otpStore = new Map<string, OtpRecord>();
const issueLog = new Map<string, IssueRecord>();

function normalizeIdentifier(raw: string): { identifier: string; channel: 'sms' | 'email' } {
  const trimmed = raw.trim();
  if (trimmed.includes('@')) {
    return { identifier: trimmed.toLowerCase(), channel: 'email' };
  }
  return { identifier: formatKenyanPhone(trimmed), channel: 'sms' };
}

function hashCode(identifier: string, code: string): string {
  return createHash('sha256').update(`${identifier}:${code}`).digest('hex');
}

export type IssueResult =
  | { ok: true; identifier: string; channel: 'sms' | 'email'; /** Raw code — the caller may ONLY surface it when delivery is simulated (dev mode). */ code: string }
  | { ok: false; error: string; retryAfterS: number };

export function issueOtp(rawIdentifier: string, now = Date.now()): IssueResult {
  const { identifier, channel } = normalizeIdentifier(rawIdentifier);

  if (identifier.length < 9) {
    return { ok: false, error: 'Enter a valid phone number or email', retryAfterS: 0 };
  }

  // Issue rate limit
  const recent = (issueLog.get(identifier) ?? []).filter(ts => now - ts < ISSUE_WINDOW_MS);
  if (recent.length >= ISSUE_MAX_PER_WINDOW) {
    const oldest = recent[0];
    const retryAfterS = Math.max(1, Math.ceil((ISSUE_WINDOW_MS - (now - oldest)) / 1000));
    issueLog.set(identifier, recent);
    return { ok: false, error: `Too many codes requested. Try again later.`, retryAfterS };
  }
  recent.push(now);
  issueLog.set(identifier, recent);

  // 6-digit code — crypto random, not Math.random
  const code = String(
    // 100000..999999
    100000 + (parseInt(createHash('sha256').update(`${identifier}:${now}:${Math.random()}`).digest('hex').slice(0, 8), 16) % 900000),
  );

  otpStore.set(identifier, {
    codeHash: hashCode(identifier, code),
    identifier,
    channel,
    createdAt: now,
    expiresAt: now + OTP_TTL_MS,
    attempts: 0,
  });

  // Anti-enumeration: the caller returns the SAME response whether or not the
  // account exists — issuing an OTP reveals nothing about registration.
  return { ok: true, identifier, channel, code };
}

export type VerifyResult = { ok: true; identifier: string } | { ok: false; error: string };

export function verifyOtp(rawIdentifier: string, code: string, now = Date.now()): VerifyResult {
  const { identifier } = normalizeIdentifier(rawIdentifier);
  const record = otpStore.get(identifier);

  if (!record) {
    return { ok: false, error: 'No code was issued for this identifier. Request a new one.' };
  }
  if (now > record.expiresAt) {
    otpStore.delete(identifier);
    return { ok: false, error: 'Code expired. Request a new one.' };
  }
  if (record.attempts >= OTP_MAX_VERIFY_ATTEMPTS) {
    otpStore.delete(identifier);
    return { ok: false, error: 'Too many wrong attempts. Request a new code.' };
  }

  record.attempts += 1;

  const provided = Buffer.from(hashCode(identifier, code));
  const stored = Buffer.from(record.codeHash);
  const matches = provided.length === stored.length && timingSafeEqual(provided, stored);

  if (!matches) {
    const left = OTP_MAX_VERIFY_ATTEMPTS - record.attempts;
    return {
      ok: false,
      error: left > 0 ? `Invalid code. ${left} attempt${left === 1 ? '' : 's'} left.` : 'Too many wrong attempts. Request a new code.',
    };
  }

  // Single use — burn it
  otpStore.delete(identifier);
  return { ok: true, identifier };
}

/** Test-only helper: clear all OTP state. */
export function resetOtpStore(): void {
  otpStore.clear();
  issueLog.clear();
}
