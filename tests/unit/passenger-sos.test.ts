import { describe, it, expect, vi, beforeEach } from 'vitest';
import { POST as sosPost, GET as sosGet, PATCH as sosPatch, SOS_DUPLICATE_WINDOW_MS } from '@/app/api/safety/sos/route';

// Controllable auth + DB for the SOS route. The mock is hoisted; per-test
// reset happens in beforeEach below.
const sosState = vi.hoisted(() => ({
  session: null as Record<string, unknown> | null,
  adminSession: null as Record<string, unknown> | null,
  openEvents: [] as Array<Record<string, unknown>>,
  createdEvents: [] as Array<Record<string, unknown>>,
  bookings: {} as Record<string, Record<string, unknown>>,
  users: [] as Array<Record<string, unknown>>,
  audits: [] as Array<Record<string, unknown>>,
  opsSms: [] as string[],
}));

vi.mock('@/lib/server-auth', () => ({
  requireSession: vi.fn(async () =>
    sosState.session ? { session: sosState.session } : { res: Response.json({ error: 'Sign in to continue' }, { status: 401 }) },
  ),
  requireRole: vi.fn(async (role: string) => {
    if (role === 'admin') {
      return sosState.adminSession
        ? { session: sosState.adminSession }
        : { res: Response.json({ error: 'admin only' }, { status: 403 }) };
    }
    return sosState.session ? { session: sosState.session } : { res: Response.json({ error: 'unauthorized' }, { status: 401 }) };
  }),
  canTouchBooking: vi.fn((session: { user: { id: string; permissions: string[] } }, booking: { userId?: string | null; passengerPhone?: string | null }) => {
    if (session.user.permissions.includes('admin:read:all')) return true;
    if (booking.userId && booking.userId === session.user.id) return true;
    if (booking.passengerPhone && booking.passengerPhone === session.user.id) return true;
    return false;
  }),
}));

vi.mock('@/lib/db', () => ({
  db: {
    safetyEvent: {
      findFirst: vi.fn(async ({ where }: { where: { reportedBy: string; status: string } }) =>
        sosState.openEvents.find(e => e.reportedBy === where.reportedBy && e.status === 'open') ?? null,
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `evt-${sosState.createdEvents.length + 1}`, createdAt: new Date(), status: 'open', ...data };
        sosState.createdEvents.push(row);
        sosState.openEvents.push(row);
        return row;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = sosState.openEvents.find(e => e.id === where.id);
        if (!row) throw new Error('not found');
        Object.assign(row, data);
        return row;
      }),
      findMany: vi.fn(async () => sosState.openEvents),
    },
    booking: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => sosState.bookings[where.id] ?? null),
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.map((id: string) => sosState.bookings[id]).filter(Boolean),
      ),
    },
    user: {
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        sosState.users.filter(u => where.id.in.includes(u.id as string)),
      ),
    },
    auditLog: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        sosState.audits.push(data);
        return data;
      }),
    },
  },
}));

vi.mock('@/lib/feeder/sms-ops', () => ({
  sendRawSmsToOps: vi.fn(async (msg: string) => {
    sosState.opsSms.push(msg);
  }),
}));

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

const passengerSession = {
  user: { id: 'u-pax-1', identifier: '254711223344', roles: ['passenger'], permissions: [] as string[] },
};

function makeReq(body: unknown): Request {
  return new Request('http://localhost/api/safety/sos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  sosState.session = passengerSession;
  sosState.adminSession = null;
  sosState.openEvents = [];
  sosState.createdEvents = [];
  sosState.bookings = {};
  sosState.users = [];
  sosState.audits = [];
  sosState.opsSms = [];
});

// ─── Auth ───

describe('POST /api/safety/sos — auth', () => {
  it('rejects unauthenticated reports with 401', async () => {
    sosState.session = null;
    const res = await sosPost(makeReq({ kind: 'sos' }) as never);
    expect(res.status).toBe(401);
    expect(sosState.createdEvents).toHaveLength(0);
  });
});

// ─── Duplicate / spam guard ───

describe('POST /api/safety/sos — duplicate guard', () => {
  it('files the first SOS and returns its id', async () => {
    const res = await sosPost(makeReq({ kind: 'sos', lat: -4.04, lng: 39.66 }) as never);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.eventId).toBe('evt-1');
    expect(sosState.createdEvents).toHaveLength(1);
  });

  it('returns 429 with the existing event when one is already open inside the window', async () => {
    await sosPost(makeReq({ kind: 'sos' }) as never);
    const res = await sosPost(makeReq({ kind: 'accident' }) as never);
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.existingEventId).toBe('evt-1');
    expect(sosState.createdEvents).toHaveLength(1); // no second row
    expect(sosState.opsSms).toHaveLength(1); // no second ops alert
  });

  it('allows filing again after the duplicate window passes', async () => {
    await sosPost(makeReq({ kind: 'sos' }) as never);
    // Age the first event beyond the dedup window.
    sosState.openEvents[0].createdAt = new Date(Date.now() - SOS_DUPLICATE_WINDOW_MS - 1000);
    const res = await sosPost(makeReq({ kind: 'accident' }) as never);
    expect(res.status).toBe(201);
    expect(sosState.createdEvents).toHaveLength(2);
  });

  it('allows filing again once dispatch resolves the event', async () => {
    await sosPost(makeReq({ kind: 'sos' }) as never);
    sosState.openEvents[0].status = 'resolved';
    const res = await sosPost(makeReq({ kind: 'accident' }) as never);
    expect(res.status).toBe(201);
  });
});

// ─── Ownership ───

describe('POST /api/safety/sos — booking ownership', () => {
  it('accepts a booking owned by the reporter and takes the plate from the server', async () => {
    sosState.bookings['bkg-mine'] = {
      id: 'bkg-mine',
      userId: 'u-pax-1',
      passengerPhone: null,
      vehicle: { plateNumber: 'KDA 412M' },
    };
    const res = await sosPost(makeReq({ bookingId: 'bkg-mine' }) as never);
    expect(res.status).toBe(201);
    expect(sosState.createdEvents[0].plateNumber).toBe('KDA 412M');
  });

  it('rejects a booking that belongs to someone else with 403', async () => {
    sosState.bookings['bkg-other'] = {
      id: 'bkg-other',
      userId: 'u-someone-else',
      passengerPhone: '254700000000',
      vehicle: { plateNumber: 'KDX 999X' },
    };
    const res = await sosPost(makeReq({ bookingId: 'bkg-other' }) as never);
    expect(res.status).toBe(403);
    expect(sosState.createdEvents).toHaveLength(0);
  });

  it('files without a booking and leaves the plate to dispatch enrichment', async () => {
    const res = await sosPost(makeReq({ kind: 'harassment' }) as never);
    expect(res.status).toBe(201);
    expect(sosState.createdEvents[0].plateNumber).toBeNull();
    expect(sosState.createdEvents[0].bookingId).toBeNull();
  });
});

// ─── Input handling ───

describe('POST /api/safety/sos — input handling', () => {
  it('coerces a hostile body into safe defaults (no throw, no unvalidated fields)', async () => {
    const res = await sosPost(
      makeReq({
        kind: 'DROP TABLE users;',
        lat: 'not-a-number',
        lng: { $gt: '' },
        note: { evil: true },
        reportedBy: 'u-spoofed',
        status: 'resolved',
        id: 'evt-fake',
      }) as never,
    );
    expect(res.status).toBe(201);
    const created = sosState.createdEvents[0];
    expect(created.kind).toBe('sos'); // invalid kind → default
    expect(created.lat).toBeNull();
    expect(created.lng).toBeNull();
    expect(created.note).toBeNull();
    expect(created.reportedBy).toBe('u-pax-1'); // session identity, never body
    expect(created.status).toBe('open'); // never client-controlled
    expect(String(created.id)).not.toBe('evt-fake');
  });

  it('sanitizes and truncates long notes to 500 chars', async () => {
    const res = await sosPost(makeReq({ note: 'x'.repeat(900) + '<script>alert(1)</script>' }) as never);
    expect(res.status).toBe(201);
    const note = sosState.createdEvents[0].note as string;
    expect(note.length).toBeLessThanOrEqual(500);
    expect(note).not.toContain('<script>');
  });

  it('reports driver identity when the session is a driver', async () => {
    sosState.session = {
      user: { id: 'u-drv-1', identifier: '254722334455', roles: ['driver'], permissions: [] },
    };
    const res = await sosPost(makeReq({ kind: 'accident' }) as never);
    expect(res.status).toBe(201);
    expect(sosState.createdEvents[0].reporterRole).toBe('driver');
  });
});

// ─── Ops alert + audit ───

describe('POST /api/safety/sos — ops alert & audit', () => {
  it('alerts the ops channel with kind, plate and coordinates', async () => {
    sosState.bookings['bkg-mine'] = { id: 'bkg-mine', userId: 'u-pax-1', vehicle: { plateNumber: 'KDA 412M' } };
    await sosPost(makeReq({ bookingId: 'bkg-mine', kind: 'accident', lat: -4.0433, lng: 39.666 }) as never);
    expect(sosState.opsSms).toHaveLength(1);
    expect(sosState.opsSms[0]).toContain('ACCIDENT');
    expect(sosState.opsSms[0]).toContain('KDA 412M');
    expect(sosState.opsSms[0]).toContain('-4.0433');
  });

  it('writes an audit row with the real reporter identity', async () => {
    await sosPost(makeReq({ kind: 'sos', lat: -4.04, lng: 39.66 }) as never);
    expect(sosState.audits).toHaveLength(1);
    expect(sosState.audits[0].actorId).toBe('u-pax-1');
    expect(sosState.audits[0].action).toBe('safety.sos.raised');
    const meta = JSON.parse(sosState.audits[0].metadata as string);
    expect(meta.hasCoords).toBe(true);
  });
});

// ─── Admin feed ───

describe('GET /api/safety/sos — admin dispatch feed', () => {
  it('enriches events with reporter phone for call-back', async () => {
    sosState.adminSession = { user: { id: 'u-admin', roles: ['admin'], permissions: ['admin:read:all'] } };
    await sosPost(makeReq({ kind: 'sos' }) as never);
    sosState.users.push({ id: 'u-pax-1', phone: '254711223344', email: null, name: 'Asha Passenger' });

    const res = await sosGet();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.events).toHaveLength(1);
    expect(body.events[0].reporterPhone).toBe('254711223344');
    expect(body.events[0].reporterName).toBe('Asha Passenger');
  });

  it('prefers the booking passenger phone over the account phone', async () => {
    sosState.adminSession = { user: { id: 'u-admin', roles: ['admin'], permissions: ['admin:read:all'] } };
    // Guest-style booking: owned by the user, but the contact phone on the
    // booking belongs to the actual traveller (differs from account phone).
    sosState.bookings['bkg-guest'] = { id: 'bkg-guest', userId: 'u-pax-1', passengerPhone: '254733333333' };
    await sosPost(makeReq({ bookingId: 'bkg-guest' }) as never);
    sosState.users.push({ id: 'u-pax-1', phone: '254711223344', email: null, name: null });

    const res = await sosGet();
    const body = await res.json();
    expect(body.events[0].reporterPhone).toBe('254733333333');
  });

  it('denies non-admins', async () => {
    const res = await sosGet();
    expect(res.status).toBe(403);
  });
});

// ─── Admin PATCH ───

describe('PATCH /api/safety/sos — acknowledge/resolve', () => {
  beforeEach(() => {
    sosState.adminSession = { user: { id: 'u-admin', roles: ['admin'], permissions: ['admin:read:all'] } };
  });

  it('acknowledges then resolves an event', async () => {
    await sosPost(makeReq({ kind: 'sos' }) as never);
    const id = sosState.createdEvents[0].id as string;

    const ack = await sosPatch(
      new Request('http://localhost/api/safety/sos', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventId: id, status: 'acknowledged' }),
      }) as never,
    );
    expect(ack.status).toBe(200);

    const resolve = await sosPatch(
      new Request('http://localhost/api/safety/sos', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventId: id, status: 'resolved' }),
      }) as never,
    );
    expect(resolve.status).toBe(200);
    expect(sosState.openEvents[0].status).toBe('resolved');
  });

  it('rejects an invalid status with 400', async () => {
    const res = await sosPatch(
      new Request('http://localhost/api/safety/sos', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventId: 'evt-1', status: 'deleted' }),
      }) as never,
    );
    expect(res.status).toBe(400);
  });
});
