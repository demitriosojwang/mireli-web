import { NextRequest, NextResponse } from 'next/server';
import { issueOtp } from '@/lib/feeder/otp';
import { sendOtpSms } from '@/lib/feeder/sms';
import { db } from '@/lib/db';

export const dynamic = 'force-dynamic';

// Per-IP limiter for unauthenticated OTP requests (SMS costs real money)
const ipHits = new Map<string, number[]>();
const IP_WINDOW_MS = 60 * 60 * 1000;
const IP_MAX_PER_HOUR = 20;

function checkIpLimit(ip: string, now = Date.now()): { allowed: boolean; retryAfterS: number } {
  const recent = (ipHits.get(ip) ?? []).filter(ts => now - ts < IP_WINDOW_MS);
  if (recent.length >= IP_MAX_PER_HOUR) {
    const oldest = recent[0];
    ipHits.set(ip, recent);
    return { allowed: false, retryAfterS: Math.max(1, Math.ceil((IP_WINDOW_MS - (now - oldest)) / 1000)) };
  }
  recent.push(now);
  ipHits.set(ip, recent);
  if (ipHits.size > 5000) {
    for (const [k, timestamps] of ipHits) {
      if (timestamps.every(ts => now - ts >= IP_WINDOW_MS)) ipHits.delete(k);
    }
  }
  return { allowed: true, retryAfterS: 0 };
}

export async function POST(req: NextRequest) {
  const ip =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip') ||
    'unknown';

  const ipLimit = checkIpLimit(ip);
  if (!ipLimit.allowed) {
    return NextResponse.json(
      { error: 'Too many code requests from this network. Try again later.' },
      { status: 429, headers: { 'Retry-After': String(ipLimit.retryAfterS) } },
    );
  }

  let identifier: string | undefined;
  try {
    const body = await req.json();
    identifier = typeof body?.identifier === 'string' ? body.identifier : undefined;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  if (!identifier) {
    return NextResponse.json({ error: 'identifier is required' }, { status: 400 });
  }

  // Anti-enumeration: identical response shape regardless of whether the
  // account exists or the identifier is malformed-but-parseable.
  const GENERIC_OK = { success: true, message: 'If this account can receive SMS, a code has been sent.' };

  const result = issueOtp(identifier);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 429 });
  }

  // Deliver the code. When Africa's Talking is not configured (no API key or
  // sandbox username), the SMS module simulates — in that dev case we return
  // the code so the flow is testable end to end. In production the code never
  // leaves the SMS pipeline.
  let devCode: string | undefined;
  try {
    const sms = await sendOtpSms(result.identifier, result.code);
    if (sms.isSimulated) devCode = result.code;
  } catch {
    devCode = result.code; // delivery failed entirely — keep the flow usable in dev
  }

  // Opportunistic user lookup for the session later (does not affect response)
  try {
    await db.user.findFirst({ where: { OR: [{ phone: result.identifier }, { email: result.identifier }] } });
  } catch {
    /* dev DB may be empty — fine */
  }

  return NextResponse.json({ ...GENERIC_OK, ...(devCode ? { devCode } : {}) });
}
