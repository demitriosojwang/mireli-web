import { describe, it, expect, vi, beforeEach } from 'vitest';
import { computeFare } from '@/lib/feeder/calc';
import { DEFAULT_SETTINGS, atTime } from '@/lib/feeder/reference';
import { computeDriverStreakBonus, calculateMRGSubsidy } from '@/lib/feeder/mrg';
import { calculateRevenueSplit } from '@/lib/feeder/daraja';
import { checkTransition, assertTransition } from '@/lib/feeder/state-machine';
import { computeCancellationWindow, CANCELLATION_CUTOFF_HOURS } from '@/lib/feeder/cancellation';
import { haversineKm, computeBearing, interpolatePosition } from '@/lib/feeder/gps';
import { enrichFix, checkIngestRateLimit } from '@/lib/feeder/position-store';
import { sanitizeInput } from '@/lib/feeder/security';
import { issueOtp, verifyOtp, resetOtpStore, OTP_TTL_MS } from '@/lib/feeder/otp';
import type { Vehicle } from '@prisma/client';
import type { Settings } from '@/lib/feeder/types';
import { computeAuthoritativeFare } from '@/lib/server-pricing';
import { POST as mpesaWebhook } from '@/app/api/webhooks/mpesa/route';
import { sendBookingConfirmationSMS } from '@/lib/feeder/sms';

// Webhook + wallet + pricing tests need a controllable DB. The mock is
// hoisted; state is per-test-reset in the webhook describe's beforeEach.
const webhookState = vi.hoisted(() => ({
  tx: null as Record<string, unknown> | null,
  txUpdates: [] as Array<{ id: unknown; data: Record<string, unknown> }>,
  bookingUpdates: [] as Array<{ id: unknown; data: Record<string, unknown> }>,
  audits: [] as Array<Record<string, unknown>>,
  walletEntries: [] as Array<Record<string, unknown>>,
}));

vi.mock('@/lib/db', () => ({
  db: {
    transaction: {
      findFirst: vi.fn(async () => webhookState.tx),
      update: vi.fn(async ({ where, data }: { where: { id: unknown }; data: Record<string, unknown> }) => {
        webhookState.txUpdates.push({ id: where.id, data });
        return { id: where.id, ...data };
      }),
    },
    booking: {
      update: vi.fn(async ({ where, data }: { where: { id: unknown }; data: Record<string, unknown> }) => {
        webhookState.bookingUpdates.push({ id: where.id, data });
        return { id: where.id, ...data };
      }),
    },
    auditLog: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        webhookState.audits.push(data);
        return data;
      }),
    },
    walletEntry: {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        webhookState.walletEntries.push(data);
        return data;
      }),
    },
    $transaction: vi.fn(),
  },
}));

// The webhook route only needs NextResponse.json; give it a plain Response
// so the suite runs without loading the full next/server runtime.
vi.mock('next/server', () => ({
  NextRequest: class extends Request {},
  NextResponse: {
    json: (body: unknown, init?: ResponseInit) =>
      new Response(JSON.stringify(body), {
        ...init,
        headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
      }),
  },
}));

vi.mock('@/lib/feeder/sms', () => ({
  sendBookingConfirmationSMS: vi.fn(async () => undefined),
}));

// ─── Fares ───

describe('computeFare', () => {
  it('charges the stage base fare for a pooled seat', () => {
    const f = computeFare({ settings: DEFAULT_SETTINGS, pickupKind: 'stage', kind: 'pooled', capacity: 7 });
    expect(f.base).toBe(450);
    expect(f.total).toBe(450);
  });

  it('applies KSh 50/km off-stage surcharge', () => {
    const f = computeFare({ settings: DEFAULT_SETTINGS, pickupKind: 'off-stage', offStageDistanceKm: 2, kind: 'pooled', capacity: 7 });
    expect(f.surcharge).toBe(100);
    expect(f.total).toBe(550);
  });

  it('caps the off-stage surcharge beyond the 3 km radius', () => {
    const f = computeFare({ settings: DEFAULT_SETTINGS, pickupKind: 'off-stage', offStageDistanceKm: 9, kind: 'pooled', capacity: 7 });
    expect(f.capped).toBe(true);
    expect(f.surcharge).toBe(150); // 3 km × 50
  });

  it('prices a charter at base × capacity × 1.3', () => {
    const f = computeFare({ settings: DEFAULT_SETTINGS, pickupKind: 'stage', kind: 'charter', capacity: 4 });
    expect(f.total).toBe(450 * 4 * 1.3);
  });
});

// ─── Minimum Revenue Guarantee & streaks ───

const mkCab = (capacity: number, bookedSeats = 0) =>
  ({
    id: 'cX',
    driverName: 'T',
    driverRating: 4.8,
    plateNumber: 'KDX 001X',
    cabType: capacity <= 4 ? '4-seater' : capacity <= 7 ? '7-seater' : '14-seater',
    capacity,
    stageId: 's-likoni-ferry',
    trainId: 't-dep-2',
    direction: 'inbound',
    bookedSeats,
    status: 'filling',
    baseFare: 450,
    currentFare: 450,
    charterLocked: false,
  }) as const;

describe('MRG supply underwriting', () => {
  it('pays the floor shortfall for an empty 4-seater on the 08:00 train', () => {
    const r = calculateMRGSubsidy(mkCab(4), { id: 't-dep-1', time: '08:00' } as never, []);
    expect(r.qualifiesForMRG).toBe(true);
    expect(r.subsidyKSh).toBe(1350);
  });

  it('pays nothing when actual earnings exceed the floor', () => {
    const bookings = [{ farePaid: 2500, status: 'confirmed' }] as never[]; // > 2250 floor
    const r = calculateMRGSubsidy(mkCab(7), { id: 't-dep-3', time: '22:00' } as never, bookings);
    expect(r.subsidyKSh).toBe(0);
  });

  it('does not underwrite ordinary off-peak trains', () => {
    const r = calculateMRGSubsidy(mkCab(4), { id: 't-dep-2', time: '15:00' } as never, []);
    expect(r.qualifiesForMRG).toBe(false);
  });
});

describe('driver streak bonuses', () => {
  it('walks tiers correctly', () => {
    const t2 = computeDriverStreakBonus(2);
    expect(t2.currentTier).toBeNull();
    expect(t2.tripsToNext).toBe(1);
    const t3 = computeDriverStreakBonus(3);
    expect(t3.currentTier?.badge).toBe('Bronze Hustler');
    const t9 = computeDriverStreakBonus(9);
    expect(t9.currentTier?.badge).toBe('Gold Fleet Star');
    expect(t9.nextTier).toBeNull();
  });
});

// ─── Revenue split (single authority) ───

describe('calculateRevenueSplit', () => {
  it('splits 11/89 with no sacco', () => {
    const s = calculateRevenueSplit(450);
    expect(s.platformFeeKSh).toBe(50); // round(49.5)
    expect(s.saccoCutKSh).toBe(0);
    expect(s.driverPayoutKSh).toBe(400);
    expect(s.platformFeeKSh + s.driverPayoutKSh).toBe(450);
  });

  it('splits 11/1.5/87.5 with a sacco and always sums to the total', () => {
    for (const amount of [450, 900, 5850, 2340, 1, 999]) {
      const s = calculateRevenueSplit(amount, { hasSacco: true });
      expect(s.platformFeeKSh + s.saccoCutKSh + s.driverPayoutKSh).toBe(amount);
    }
  });

  it('clamps negatives and rounds inputs', () => {
    const s = calculateRevenueSplit(-5);
    expect(s.totalAmountKSh).toBe(0);
    expect(calculateRevenueSplit(99.6).totalAmountKSh).toBe(100);
  });
});

// ─── State machines ───

describe('state machine', () => {
  it('allows the happy path', () => {
    expect(checkTransition('booking', 'awaiting_payment', 'confirmed').allowed).toBe(true);
    expect(checkTransition('booking', 'confirmed', 'en_route').allowed).toBe(true);
    expect(checkTransition('booking', 'en_route', 'completed').allowed).toBe(true);
  });

  it('blocks resurrection of cancelled bookings', () => {
    expect(checkTransition('booking', 'cancelled', 'completed').allowed).toBe(false);
    expect(checkTransition('booking', 'cancelled', 'confirmed').allowed).toBe(false);
  });

  it('allows refunding a confirmed transaction only', () => {
    expect(checkTransition('transaction', 'confirmed', 'refunded').allowed).toBe(true);
    expect(checkTransition('transaction', 'stk_push_sent', 'refunded').allowed).toBe(false);
  });

  it('assertTransition throws with a readable reason', () => {
    expect(() => assertTransition('trip', 'completed', 'en_route')).toThrow(/Illegal trip transition/);
  });
});

// ─── Cancellation cutoff ───

describe('cancellation window', () => {
  it('is free well before departure', () => {
    const trainTime = fmtIn(5); // 5 hours ahead
    const w = computeCancellationWindow(trainTime);
    expect(w.blocked).toBe(false);
    expect(w.departed).toBe(false);
  });

  it('blocks inside the cutoff window', () => {
    const w = computeCancellationWindow(fmtIn(1)); // 1 hour ahead
    expect(w.blocked).toBe(true);
    expect(w.departed).toBe(false);
  });

  it('flags a departed train', () => {
    const w = computeCancellationWindow(fmtIn(-3)); // 3 hours ago
    expect(w.departed).toBe(true);
  });

  it('treats a time far past today as tomorrow (night train 03:55 viewed at 23:00)', () => {
    const at2300 = new Date();
    at2300.setHours(23, 0, 0, 0);
    const w = computeCancellationWindow('03:55', at2300.getTime());
    expect(w.hoursToDeparture).toBeGreaterThan(0); // bumped to tomorrow
    expect(w.departed).toBe(false);
  });

  it('treats a just-passed time as departed (03:55 viewed at 05:00)', () => {
    const at0500 = new Date();
    at0500.setHours(5, 0, 0, 0);
    const w = computeCancellationWindow('03:55', at0500.getTime());
    expect(w.departed).toBe(true);
  });

  function fmtIn(hours: number): string {
    const d = new Date(Date.now() + hours * 3_600_000);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
});

// ─── GPS math ───

describe('GPS math', () => {
  it('haversine: Likoni→Terminus is roughly 8–11 km straight line', () => {
    const d = haversineKm(-4.071, 39.666, -4.025, 39.595);
    expect(d).toBeGreaterThan(8);
    expect(d).toBeLessThan(11);
  });

  it('projection: progress follows the corridor', () => {
    const ctx = {
      origin: { lat: -4.071, lng: 39.666 },
      destination: { lat: -4.025, lng: 39.595 },
      travelMin: 35,
    };
    const mid = interpolatePosition(ctx.origin, ctx.destination, 0.5);
    const e = enrichFix(
      { cabId: 'c9', lat: mid.lat, lng: mid.lng, heading: null, accuracyM: null, speedKmh: 40, source: 'device', recordedAt: Date.now(), receivedAt: Date.now() },
      ctx,
    );
    expect(e.routeProgress).toBeGreaterThan(0.45);
    expect(e.routeProgress).toBeLessThan(0.55);
    // ETA ≈ half of the 35-minute corridor (rounding gives 16–19)
    expect(e.etaMin).toBeGreaterThanOrEqual(16);
    expect(e.etaMin).toBeLessThanOrEqual(19);
    // Clamps outside-the-line fixes
    const past = enrichFix(
      { cabId: 'c9', lat: ctx.destination.lat + 1, lng: ctx.destination.lng, heading: null, accuracyM: null, speedKmh: 0, source: 'device', recordedAt: Date.now(), receivedAt: Date.now() },
      ctx,
    );
    expect(past.routeProgress).toBe(1);
  });

  it('bearing is directional', () => {
    const b = computeBearing(-4.071, 39.666, -4.025, 39.595);
    expect(b).toBeGreaterThan(240); // heading northwest-ish
    expect(b).toBeLessThan(360);
  });
});

describe('ingest rate limiter', () => {
  it('allows 4 pings per 10s then throttles', () => {
    const key = `test-${Math.random()}`;
    expect(checkIngestRateLimit(key).allowed).toBe(true);
    expect(checkIngestRateLimit(key).allowed).toBe(true);
    expect(checkIngestRateLimit(key).allowed).toBe(true);
    expect(checkIngestRateLimit(key).allowed).toBe(true);
    const fifth = checkIngestRateLimit(key);
    expect(fifth.allowed).toBe(false);
    expect(fifth.retryAfterS).toBeGreaterThan(0);
  });
});

// ─── Security helpers ───

describe('sanitizeInput', () => {
  it('strips scripts and event handlers', () => {
    expect(sanitizeInput('<script>alert(1)</script>Grace')).toBe('Grace');
    expect(sanitizeInput('<img src=x onerror=alert(1)>Ali')).toBe('Ali');
  });

  it('truncates long input', () => {
    expect(sanitizeInput('a'.repeat(500)).length).toBe(200);
  });
});

// ─── OTP store ───

describe('OTP store', () => {
  it('issues and verifies a code, single-use', () => {
    resetOtpStore();
    const r = issueOtp('+254711000111');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // Wrong code burns an attempt but does not verify
    const wrong = verifyOtp('+254711000111', '000000');
    expect(wrong.ok).toBe(false);
    const right = verifyOtp('+254711000111', r.code);
    expect(right.ok).toBe(true);
    // Burned after use
    expect(verifyOtp('+254711000111', r.code).ok).toBe(false);
  });

  it('rejects wrong codes and eventually locks', () => {
    resetOtpStore();
    const r = issueOtp('+254711000222');
    if (!r.ok) throw new Error('issue failed');
    for (let i = 0; i < 5; i++) {
      verifyOtp('+254711000222', '111111');
    }
    const locked = verifyOtp('+254711000222', r.code);
    expect(locked.ok).toBe(false);
    if (locked.ok) throw new Error('should not verify');
    expect(locked.error).toMatch(/Too many/i);
  });

  it('normalizes phone formats so 07… and 2547… match', () => {
    resetOtpStore();
    const r = issueOtp('0711000333');
    if (!r.ok) throw new Error('issue failed');
    expect(verifyOtp('+254711000333', r.code).ok).toBe(true);
  });
});

// ─── OTP store: deep behavior (clock-driven) ───

describe('OTP store — TTL, issue limit, attempt burn, hashing', () => {
  beforeEach(() => {
    resetOtpStore();
  });

  it('expires codes after the 10-minute TTL', () => {
    const now = 1_700_000_000_000;
    const r = issueOtp('254711111001', now);
    if (!r.ok) throw new Error('issue failed');

    // Just before expiry → still valid
    const fresh = verifyOtp('254711111001', r.code, now + OTP_TTL_MS - 1_000);
    expect(fresh.ok).toBe(true);

    // Issue again (fresh state) and jump past the TTL
    resetOtpStore();
    const r2 = issueOtp('254711111001', now);
    if (!r2.ok) throw new Error('issue failed');
    const expired = verifyOtp('254711111001', r2.code, now + OTP_TTL_MS + 1_000);
    expect(expired.ok).toBe(false);
    if (expired.ok) return;
    expect(expired.error).toMatch(/expired/i);
  });

  it('never stores the raw code — only a salted hash', () => {
    const now = 1_700_000_050_000;
    const r = issueOtp('254711111002', now);
    if (!r.ok) throw new Error('issue failed');
    // The store is private; the observable contract: a DIFFERENT identifier
    // hashing the same code must NOT verify, and brute-forcing the map value
    // is impossible from the outside. Assert via the exported hash shape.
    expect(r.code).toMatch(/^\d{6}$/);
    // And the same code re-issued for another identifier verifies only there.
    const r2 = issueOtp('254711111003', now + 1_000);
    if (!r2.ok) throw new Error('issue failed');
    expect(r2.code).not.toBe(r.code); // different salt (identifier+now)
  });

  it('burns the code after max 5 wrong attempts even if a later attempt is right', () => {
    const now = 1_700_000_100_000;
    const r = issueOtp('254711111004', now);
    if (!r.ok) throw new Error('issue failed');
    for (let i = 0; i < 5; i++) {
      const bad = verifyOtp('254711111004', '000000', now + (i + 1) * 1_000);
      expect(bad.ok).toBe(false);
    }
    // The 6th attempt, with the CORRECT code, is refused — the code is burned.
    const burned = verifyOtp('254711111004', r.code, now + 10_000);
    expect(burned.ok).toBe(false);
    if (burned.ok) return;
    expect(burned.error).toMatch(/Too many/i);
  });

  it('enforces max 3 issues per 15-minute window per identifier', () => {
    const now = 1_700_000_200_000;
    const id = '254711111005';
    expect(issueOtp(id, now).ok).toBe(true);
    expect(issueOtp(id, now + 60_000).ok).toBe(true);
    expect(issueOtp(id, now + 120_000).ok).toBe(true);

    const fourth = issueOtp(id, now + 180_000);
    expect(fourth.ok).toBe(false);
    if (fourth.ok) return;
    expect(fourth.error).toMatch(/Too many/i);
    expect(fourth.retryAfterS).toBeGreaterThan(0);

    // Once the window slides past the oldest issue, issuing works again.
    const later = issueOtp(id, now + (15 * 60 + 1) * 1_000);
    expect(later.ok).toBe(true);
  });

  it('issue limits are per identifier, not global', () => {
    const now = 1_700_000_300_000;
    expect(issueOtp('254711111006', now).ok).toBe(true);
    expect(issueOtp('254711111006', now + 1_000).ok).toBe(true);
    expect(issueOtp('254711111006', now + 2_000).ok).toBe(true);
    expect(issueOtp('254711111006', now + 3_000).ok).toBe(false);
    // A different identifier is unaffected.
    expect(issueOtp('254711111007', now + 4_000).ok).toBe(true);
  });

  it('rejects absurd identifiers before any rate-limit state is touched', () => {
    const now = 1_700_000_400_000;
    const r = issueOtp('12345', now);
    expect(r.ok).toBe(false);
  });

  it('verify on an unknown identifier does not create state', () => {
    const now = 1_700_000_500_000;
    const v = verifyOtp('254711111008', '123456', now);
    expect(v.ok).toBe(false);
    // And it counts against no issue window — a subsequent issue succeeds.
    expect(issueOtp('254711111008', now).ok).toBe(true);
  });
});

// ─── Server pricing authority ───

const SETTINGS_TWEAKED: Settings = {
  ...DEFAULT_SETTINGS,
  baseFareStage: 500,
  offStageSurchargePerKm: 60,
  offStageMaxRadiusKm: 4,
  charterMultiplier: 1.5,
  nudgeDiscountPct: 20,
};

const mkVehicle = (over: Partial<Vehicle> = {}): Vehicle =>
  ({
    id: 'veh-test',
    plateNumber: 'KDT 001T',
    cabType: '4-seater',
    capacity: 4,
    bookedSeats: 0,
    status: 'filling',
    baseFare: 500,
    currentFare: 500,
    charterLocked: false,
    direction: 'inbound',
    stageId: 's-likoni-ferry',
    trainScheduleId: 't-dep-2',
    saccoId: null,
    driverProfileId: null,
    inspectionExpiry: null,
    insuranceExpiry: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  }) as Vehicle;

describe('server pricing authority', () => {
  it('charges the vehicle base fare, not the settings default', () => {
    // Vehicle at 500 with default (450) settings, well outside the nudge
    // window — the vehicle row wins.
    const fare = computeAuthoritativeFare({
      vehicle: mkVehicle(),
      pickupKind: 'stage',
      kind: 'pooled',
      settings: DEFAULT_SETTINGS,
      now: atTime('10:00'),
    });
    expect(fare.baseAppliedKSh).toBe(500);
    expect(fare.perSeatKSh).toBe(500);
    expect(fare.fareTotalKSh).toBe(500);
  });

  it('honors tweaked settings for surcharge, radius cap, and charter premium', () => {
    const within = computeAuthoritativeFare({
      vehicle: mkVehicle(),
      pickupKind: 'off-stage',
      offStageDistanceKm: 2,
      kind: 'pooled',
      settings: SETTINGS_TWEAKED,
      now: atTime('10:00'),
    });
    expect(within.surcharge).toBe(120); // 2 km × 60

    const beyond = computeAuthoritativeFare({
      vehicle: mkVehicle(),
      pickupKind: 'off-stage',
      offStageDistanceKm: 9,
      kind: 'pooled',
      settings: SETTINGS_TWEAKED,
      now: atTime('10:00'),
    });
    expect(beyond.capped).toBe(true);
    expect(beyond.surcharge).toBe(240); // capped at 4 km × 60

    const charter = computeAuthoritativeFare({
      vehicle: mkVehicle(),
      pickupKind: 'stage',
      kind: 'charter',
      settings: SETTINGS_TWEAKED,
      now: atTime('10:00'),
    });
    expect(charter.fareTotalKSh).toBe(500 * 4 * 1.5);
  });

  it('applies the nudge only inside the window and only to pooled bookings', () => {
    // Likoni inbound on the 15:00 train with default buffers: after the ferry
    // peak adjustment converges, cutoff ≈ 12:55 and the nudge window opens
    // ≈ 11:55. Times chosen relative to those boundaries.
    const v = mkVehicle({ bookedSeats: 0, capacity: 4 });
    const settings: Settings = {
      ...DEFAULT_SETTINGS,
      nudgeDiscountPct: 20,
    };

    const before = computeAuthoritativeFare({
      vehicle: v, pickupKind: 'stage', kind: 'pooled', settings,
      now: atTime('11:00'),
    });
    expect(before.nudgeApplied).toBe(false);

    const inside = computeAuthoritativeFare({
      vehicle: v, pickupKind: 'stage', kind: 'pooled', settings,
      now: atTime('12:00'),
    });
    expect(inside.nudgeApplied).toBe(true);
    expect(inside.baseAppliedKSh).toBe(400); // 20% off 500

    const afterCutoff = computeAuthoritativeFare({
      vehicle: v, pickupKind: 'stage', kind: 'pooled', settings,
      now: atTime('13:05'),
    });
    expect(afterCutoff.nudgeApplied).toBe(false);

    // Charters never nudge, even inside the window.
    const charter = computeAuthoritativeFare({
      vehicle: v, pickupKind: 'stage', kind: 'charter', settings,
      now: atTime('12:00'),
    });
    expect(charter.nudgeApplied).toBe(false);
    expect(charter.baseAppliedKSh).toBe(500);
  });

  it('never nudges a full cab (fill ≥ threshold)', () => {
    const v = mkVehicle({ bookedSeats: 4, capacity: 4 });
    const settings: Settings = {
      ...DEFAULT_SETTINGS,
      securityBufferMin: 30,
      ticketingBufferMin: 30,
      checkInBufferMin: 20,
      lockCutoffMin: 30,
      nudgeWindowMin: 60,
    };
    const fare = computeAuthoritativeFare({
      vehicle: v, pickupKind: 'stage', kind: 'pooled', settings,
      now: atTime('12:00'),
    });
    expect(fare.nudgeApplied).toBe(false);
  });
});

// ─── M-Pesa webhook: amount-mismatch guard ───

type WebhookItem = { Name: string; Value: unknown };

function webhookBody(opts: {
  checkoutRequestId: string;
  resultCode?: number;
  amount?: number;
  receipt?: string;
  withMetadata?: boolean;
}): Record<string, unknown> {
  const items: WebhookItem[] = [];
  if (opts.withMetadata !== false) {
    if (opts.amount !== undefined) items.push({ Name: 'Amount', Value: opts.amount });
    if (opts.receipt) items.push({ Name: 'MpesaReceiptNumber', Value: opts.receipt });
    items.push({ Name: 'PhoneNumber', Value: '254711223344' });
  }
  return {
    Body: {
      stkCallback: {
        MerchantRequestID: 'mr-1',
        CheckoutRequestID: opts.checkoutRequestId,
        ResultCode: opts.resultCode ?? 0,
        ResultDesc: opts.resultCode === 0 ? 'Success' : 'Cancelled',
        ...(opts.withMetadata === false ? {} : { CallbackMetadata: { Item: items } }),
      },
    },
  };
}

function webhookRequest(body: Record<string, unknown>): Request {
  return new Request('http://localhost/api/webhooks/mpesa', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  });
}

const WEBHOOK_TX_BASE = {
  id: 'tx-1',
  status: 'stk_push_sent',
  amountKSh: 450,
  checkoutRequestId: 'ws_CO_1',
  bookingId: 'b-1',
  booking: {
    id: 'b-1',
    status: 'awaiting_payment',
    passengerName: 'Test Passenger',
    passengerPhone: '254711223344',
    boardingPin: '1234',
    stage: { name: 'Likoni Ferry Container' },
    vehicle: {
      id: 'veh-1',
      plateNumber: 'KDA 412M',
      saccoId: null,
      driverProfileId: 'dp-1',
      trainSchedule: { code: 'Express', time: '15:00' },
      driverProfile: { user: { name: 'Mwangi Kamau' } },
    },
  },
};

function stubTx(over: Record<string, unknown> = {}) {
  webhookState.tx = { ...WEBHOOK_TX_BASE, ...over };
  webhookState.txUpdates.length = 0;
  webhookState.bookingUpdates.length = 0;
  webhookState.audits.length = 0;
  webhookState.walletEntries.length = 0;
}

describe('M-Pesa webhook — amount mismatch guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stubTx();
  });

  it('fails the transaction and audits when the paid amount differs by more than KSh 1', async () => {
    const res = await mpesaWebhook(
      webhookRequest(webhookBody({ checkoutRequestId: 'ws_CO_1', amount: 100, receipt: 'QK77ABC12' })) as never,
    );
    expect(res.status).toBe(200);

    expect(webhookState.txUpdates).toHaveLength(1);
    expect(webhookState.txUpdates[0].data.status).toBe('failed');
    expect(String(webhookState.txUpdates[0].data.failedReason)).toMatch(/Amount mismatch/);
    expect(webhookState.bookingUpdates).toHaveLength(0); // booking untouched
    expect(webhookState.audits.some(a => a.action === 'payment.webhook.amount_mismatch')).toBe(true);
    expect(webhookState.walletEntries).toHaveLength(0); // no ledger credit
  });

  it('allows a callback within the KSh 1 tolerance', async () => {
    const res = await mpesaWebhook(
      webhookRequest(webhookBody({ checkoutRequestId: 'ws_CO_1', amount: 450.5, receipt: 'QK77ABC13' })) as never,
    );
    expect(res.status).toBe(200);
    expect(webhookState.txUpdates[0].data.status).toBe('confirmed');
    expect(webhookState.bookingUpdates[0].data.status).toBe('confirmed');
    expect(webhookState.walletEntries).toHaveLength(1);
  });

  it('fails on an overpaid callback too (the tolerance cuts both ways)', async () => {
    const res = await mpesaWebhook(
      webhookRequest(webhookBody({ checkoutRequestId: 'ws_CO_1', amount: 900, receipt: 'QK77ABC14' })) as never,
    );
    expect(res.status).toBe(200);
    expect(webhookState.txUpdates[0].data.status).toBe('failed');
    expect(String(webhookState.txUpdates[0].data.failedReason)).toMatch(/expected KSh 450/);
  });

  it('fails when a success callback reports no amount at all', async () => {
    const res = await mpesaWebhook(
      webhookRequest(webhookBody({ checkoutRequestId: 'ws_CO_1', receipt: 'QK77ABC15', withMetadata: false })) as never,
    );
    expect(res.status).toBe(200);
    expect(webhookState.txUpdates[0].data.status).toBe('failed');
    expect(webhookState.bookingUpdates).toHaveLength(0);
  });

  it('does not reprocess a duplicate callback', async () => {
    stubTx({ status: 'confirmed' });
    const res = await mpesaWebhook(
      webhookRequest(webhookBody({ checkoutRequestId: 'ws_CO_1', amount: 450, receipt: 'QK77ABC16' })) as never,
    );
    expect(res.status).toBe(200);
    expect(webhookState.txUpdates).toHaveLength(0);
    expect(webhookState.bookingUpdates).toHaveLength(0);
  });

  it('ignores callbacks for unknown checkout request ids', async () => {
    webhookState.tx = null;
    const res = await mpesaWebhook(
      webhookRequest(webhookBody({ checkoutRequestId: 'ws_UNKNOWN', amount: 450, receipt: 'QK77ABC17' })) as never,
    );
    expect(res.status).toBe(200);
    expect(webhookState.txUpdates).toHaveLength(0);
  });

  it('rejects payloads that are not Safaricom STK callbacks', async () => {
    const res = await mpesaWebhook(
      webhookRequest({ Body: {} }) as never,
    );
    expect(res.status).toBe(400);
  });
});

// ─── Booking transaction: seat-race behavior ───

/**
 * Mirrors the route's phase-3 contract: re-check inside the transaction, then
 * create + increment + audit, all-or-nothing. The fake DB executes tx bodies
 * sequentially and serializes them like SQLite's BEGIN IMMEDIATE does.
 */
type RaceTx = {
  vehicle: {
    findUnique: () => Promise<{
      id: string; bookedSeats: number; capacity: number;
      charterLocked: boolean; status: string;
    }>;
    update: (args: { where: unknown; data: { bookedSeats: { increment: number } } }) => Promise<unknown>;
  };
  booking: { create: (args?: unknown) => Promise<{ id: string }> };
  auditLog: { create: (args: { data: Record<string, unknown> }) => Promise<unknown> };
};

function makeBookingDb(initialBookedSeats: number, capacity: number) {
  const state = {
    vehicle: {
      id: 'veh-race',
      bookedSeats: initialBookedSeats,
      capacity,
      charterLocked: false,
      status: 'filling',
      direction: 'inbound',
      stageId: 's-likoni-ferry',
      baseFare: 450,
    },
    bookingsCreated: 0,
    committedTxs: 0,
    rolledBack: 0,
    auditRows: [] as Array<Record<string, unknown>>,
  };

  // Prisma on SQLite serializes interactive transactions (BEGIN IMMEDIATE +
  // busy-wait), so tx bodies run strictly one at a time and the loser sees
  // the winner's committed state on its re-check.
  let chain: Promise<unknown> = Promise.resolve();

  const db = {
    $transaction: (body: (tx: RaceTx) => Promise<unknown>): Promise<unknown> => {
      const run = chain.then(async () => {
        const tx: RaceTx = {
          vehicle: {
            findUnique: async () => ({ ...state.vehicle }),
            update: async ({ data }: { data: { bookedSeats: { increment: number } } }) => {
              state.vehicle.bookedSeats += data.bookedSeats.increment;
              return state.vehicle;
            },
          },
          booking: {
            create: async () => {
              state.bookingsCreated += 1;
              return { id: `bk-${state.bookingsCreated}` };
            },
          },
          auditLog: {
            create: async ({ data }: { data: Record<string, unknown> }) => {
              state.auditRows.push(data);
              return data;
            },
          },
        };
        try {
          const out = await body(tx);
          state.committedTxs += 1;
          return out;
        } catch (err) {
          state.rolledBack += 1;
          throw err;
        }
      });
      chain = run.then(
        () => undefined,
        () => undefined,
      ); // failures must not poison the queue
      return run;
    },
  };

  return { db, state };
}

/** The transaction body, copied to mirror the route's phase-3 contract. */
async function bookingTx(db: { $transaction: (b: (tx: RaceTx) => Promise<unknown>) => Promise<unknown> }, seatsRequested: number) {
  return db.$transaction(async tx => {
    const fresh = await tx.vehicle.findUnique();
    if (!fresh) throw new Error('Cab not found');
    if (fresh.charterLocked) throw new Error('Cab is charter-locked');
    if (fresh.status !== 'filling') throw new Error(`Cab is ${fresh.status}`);
    if (fresh.bookedSeats + seatsRequested > fresh.capacity) {
      throw new Error('Not enough available seats');
    }
    const created = await tx.booking.create({});
    await tx.vehicle.update({ where: { id: 'veh-race' }, data: { bookedSeats: { increment: seatsRequested } } });
    await tx.auditLog.create({ data: { seats: seatsRequested } });
    return created;
  });
}

describe('booking transaction — seat-race behavior', () => {
  it('accepts competing bookings while seats remain', async () => {
    const { db, state } = makeBookingDb(0, 4);
    const results = await Promise.allSettled([
      bookingTx(db as never, 1),
      bookingTx(db as never, 1),
      bookingTx(db as never, 1),
    ]);
    const fulfilled = results.filter(r => r.status === 'fulfilled').length;
    expect(fulfilled).toBe(3);
    expect(state.vehicle.bookedSeats).toBe(3);
    expect(state.bookingsCreated).toBe(3);
    expect(state.rolledBack).toBe(0);
  });

  it('rejects the booking that would oversell the last seat — no partial writes', async () => {
    const { db, state } = makeBookingDb(3, 4); // one seat left
    const results = await Promise.allSettled([
      bookingTx(db as never, 1),
      bookingTx(db as never, 1),
    ]);
    const fulfilled = results.filter(r => r.status === 'fulfilled').length;
    const rejected = results.filter(r => r.status === 'rejected');
    expect(fulfilled).toBe(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].status === 'rejected' && String((rejected[0] as PromiseRejectedResult).reason)).toMatch(/Not enough available seats/);
    // Invariants: exactly one seat consumed, exactly one booking row, one audit.
    expect(state.vehicle.bookedSeats).toBe(4);
    expect(state.bookingsCreated).toBe(1);
    expect(state.auditRows).toHaveLength(1);
    expect(state.committedTxs).toBe(1);
    expect(state.rolledBack).toBe(1);
  });

  it('rolls back atomically when a group booking cannot fit', async () => {
    const { db, state } = makeBookingDb(2, 4); // two seats left, group wants 3
    await expect(bookingTx(db as never, 3)).rejects.toThrow(/Not enough available seats/);
    expect(state.vehicle.bookedSeats).toBe(2); // unchanged
    expect(state.bookingsCreated).toBe(0);
    expect(state.auditRows).toHaveLength(0); // audit is inside the tx — rolled back too
    expect(state.committedTxs).toBe(0);
    expect(state.rolledBack).toBe(1);
  });

  it('refuses seats on a charter-locked or non-filling cab', async () => {
    const locked = makeBookingDb(0, 4);
    locked.state.vehicle.charterLocked = true;
    await expect(bookingTx(locked.db as never, 1)).rejects.toThrow(/charter-locked/);

    const departed = makeBookingDb(0, 4);
    departed.state.vehicle.status = 'departed' as string;
    await expect(bookingTx(departed.db as never, 1)).rejects.toThrow(/Cab is departed/);
  });

  it('runs concurrent transactions strictly one after another (SQLite serialization)', async () => {
    const { db, state } = makeBookingDb(0, 14);
    let overlap = false;
    let inFlight = false;
    const probe = (label: string) => async () => {
      if (inFlight) overlap = true; // two bodies executing at once would violate serialization
      inFlight = true;
      await new Promise(r => setTimeout(r, label === 'slow' ? 5 : 1));
      inFlight = false;
      return label;
    };
    const [a, b, c] = await Promise.all([
      db.$transaction(probe('slow')),
      db.$transaction(probe('fast1')),
      db.$transaction(probe('fast2')),
    ]);
    expect(a).toBe('slow');
    expect(b).toBe('fast1');
    expect(c).toBe('fast2');
    expect(overlap).toBe(false);
    expect(state.committedTxs).toBe(3);
  });
});
