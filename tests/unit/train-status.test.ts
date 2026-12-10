import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getStatusMode,
  fetchLiveStatuses,
  buildSimulatedStatuses,
} from '@/lib/feeder/train-status';

// ─── Status mode resolution ───

describe('train status mode', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
  });

  it('defaults to off', () => {
    vi.stubEnv('MSAFIRI_TRAIN_STATUS_MODE', '');
    vi.stubEnv('MSAFIRI_KRC_STATUS_URL', '');
    expect(getStatusMode()).toBe('off');
  });

  it('live requires both mode and feed URL', () => {
    vi.stubEnv('MSAFIRI_TRAIN_STATUS_MODE', 'live');
    vi.stubEnv('MSAFIRI_KRC_STATUS_URL', '');
    expect(getStatusMode()).toBe('off'); // no feed URL → refuses live

    vi.stubEnv('MSAFIRI_KRC_STATUS_URL', 'https://feed.example/status.json');
    expect(getStatusMode()).toBe('live');
  });

  it('sim needs no feed URL', () => {
    vi.stubEnv('MSAFIRI_TRAIN_STATUS_MODE', 'sim');
    expect(getStatusMode()).toBe('sim');
  });
});

// ─── Live feed normalization ───

describe('live status feed', () => {
  it('normalizes valid items and drops junk rows', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          trains: [
            { code: 'Express', time: '15:00', delayMinutes: 25, status: 'delayed' },
            { code: 'Night Train', time: '22:00', status: 'on_time' },
            { code: 'Inter-County', time: '14:00' }, // no delay, no status → dropped
            { time: '08:00', delayMinutes: 10 }, // missing code → dropped
            { code: 'X', time: '25:99', delayMinutes: 5 }, // bad time → dropped
            { code: 'Y', time: '03:55', delayMinutes: -5 }, // negative delay → dropped
          ],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const reports = await fetchLiveStatuses('https://feed.example/status.json');
    expect(reports).toHaveLength(2);
    expect(reports[0]).toMatchObject({ code: 'Express', time: '15:00', delayMinutes: 25, status: 'delayed' });
    expect(reports[1]).toMatchObject({ code: 'Night Train', time: '22:00', delayMinutes: null, status: 'on_time' });
  });

  it('accepts a bare array body and clamps huge delays', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify([{ code: 'Express', time: '15:00', delayMinutes: 9999 }]), { status: 200 }),
      ),
    );
    const reports = await fetchLiveStatuses('https://feed.example/status.json');
    expect(reports[0].delayMinutes).toBe(600); // clamp
  });

  it('throws on HTTP failure so the poll is auditable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('boom', { status: 503 })));
    await expect(fetchLiveStatuses('https://feed.example/status.json')).rejects.toThrow(/503/);
  });

  it('throws on shape garbage rather than reporting on-time', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"nope":1}', { status: 200 })));
    await expect(fetchLiveStatuses('https://feed.example/status.json')).rejects.toThrow(/shape invalid/);
  });
});

// ─── Simulation windows ───

describe('simulated statuses', () => {
  const trains = [
    { code: 'Express', time: '15:00', direction: 'inbound' },
    { code: 'Night Train', time: '22:00', direction: 'inbound' },
    { code: 'Inter-County', time: '14:00', direction: 'outbound' },
  ];

  function atLocalHHMM(h: number, m: number): Date {
    const d = new Date();
    d.setHours(h, m, 0, 0);
    return d;
  }

  it('is quiet on most polls (deterministic trigger)', () => {
    // The sim triggers when UTC hours % 10 === 7; pick a local time whose UTC
    // hour is NOT ≡ 7 (mod 10) — e.g. try several and assert at least one quiet.
    const quiet = [6, 8, 9, 10, 11].some(h =>
      buildSimulatedStatuses(trains, atLocalHHMM(h, 15)).length === 0,
    );
    expect(quiet).toBe(true);
  });

  it('never reports past services or delays outside 20-35 min', () => {
    for (let m = 0; m < 60; m += 7) {
      const reports = buildSimulatedStatuses(trains, atLocalHHMM(13, m));
      for (const r of reports) {
        expect(r.delayMinutes).toBeGreaterThanOrEqual(20);
        expect(r.delayMinutes).toBeLessThanOrEqual(35);
        const train = trains.find(t => t.code === r.code);
        expect(train && train.time >= '13:00').toBe(true); // upcoming only
      }
    }
  });

  it('at most one affected train per poll', () => {
    for (let m = 0; m < 60; m += 5) {
      const reports = buildSimulatedStatuses(trains, atLocalHHMM(12, m));
      expect(reports.length).toBeLessThanOrEqual(1);
    }
  });
});
