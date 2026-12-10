// Canonical reference data + pure helpers.
//
// This module is the single SOURCE OF TRUTH for what the DB is seeded with
// (prisma/seed.ts writes it verbatim) and for date/geo helpers shared by the
// pure engines. It is NOT a runtime fallback: no server route may read the
// fleet from here — every production decision reads the database. The static
// catalog exists only so the seeder, tests, and UI labels agree by
// construction.

import type { Settings, Stage, Train } from './types';

// Canonical platform settings — also written to the AppSettings row by the
// seeder; the admin pricing console edits the DB row from there.
export const DEFAULT_SETTINGS: Settings = {
  securityBufferMin: 15,
  ticketingBufferMin: 20,
  checkInBufferMin: 10,
  minFillThreshold: 0.7,
  lockCutoffMin: 30,
  nudgeDiscountPct: 10,
  nudgeWindowMin: 60,
  // Fare model — user spec
  baseFareStage: 450,           // KSh 450 base for stage pickup
  offStageSurchargePerKm: 50,   // +KSh 50 per km beyond the stage
  offStageMaxRadiusKm: 3,       // beyond 3km → "meet at nearest stage"
  charterMultiplier: 1.3,       // charter = base × capacity × 1.3
};

// Stages — the agreed SGR waiting/collection points.
// Coordinates are approximate real GPS positions around Mombasa.
// Mombasa Terminus (Miritini) is at approximately -4.0250, 39.5950
export const STAGES: Stage[] = [
  // --- SOUTH COAST: Likoni cluster ---
  { id: 's-likoni-ferry',  name: 'Likoni Ferry Container', area: 'Likoni', coast: 'south', travelMin: 35, peakAdjustMin: 15, landmark: 'Main SGR collection point, Likoni', lat: -4.0710, lng: 39.6660 },
  { id: 's-fayaz',         name: 'Fayaz (Kona Mpya)',      area: 'Likoni', coast: 'south', travelMin: 38, peakAdjustMin: 15, landmark: 'Kona Mpya junction', lat: -4.0780, lng: 39.6720 },
  { id: 's-shikaadabu',    name: 'ShikaAdabu (Checkpoint)', area: 'Likoni', coast: 'south', travelMin: 42, peakAdjustMin: 20, landmark: 'Checkpoint stage', lat: -4.0850, lng: 39.6790 },

  // --- SOUTH COAST: Diani cluster ---
  { id: 's-kombani',       name: 'Kombani',                 area: 'Kombani', coast: 'south', travelMin: 50, peakAdjustMin: 20, landmark: 'Kombani junction', lat: -4.2430, lng: 39.5630 },
  { id: 's-naivas-diani',  name: 'Naivas Diani',            area: 'Ukunda',  coast: 'south', travelMin: 60, peakAdjustMin: 25, landmark: 'Naivas Diani supermarket', lat: -4.2780, lng: 39.5720 },

  // --- NORTH COAST ---
  { id: 's-kimbeni',       name: 'Kimbeni',                 area: 'Bamburi', coast: 'north', travelMin: 45, peakAdjustMin: 20, landmark: 'Kimbeni stage, Bamburi', lat: -3.9950, lng: 39.7180 },
  { id: 's-mtambo',        name: 'Mtambo',                  area: 'Bamburi', coast: 'north', travelMin: 48, peakAdjustMin: 20, landmark: 'Mtambo stage, Bamburi', lat: -3.9980, lng: 39.7250 },
  { id: 's-mtwapa',        name: 'Mtwapa',                  area: 'Mtwapa',  coast: 'north', travelMin: 55, peakAdjustMin: 25, landmark: 'Mtwapa town stage', lat: -3.9530, lng: 39.7440 },

  // North Coast stage further out — specific location TBD by operator
  { id: 's-malindi',       name: 'Malindi',                 area: 'Malindi', coast: 'north', travelMin: 120, peakAdjustMin: 30, landmark: 'Malindi town (location TBD)', lat: -3.9390, lng: 39.8490 },
];

// Mombasa Terminus GPS position (for route calculations)
export const TERMINUS_GPS = { lat: -4.0250, lng: 39.5950 };

// Trains — Madaraka Express (real schedule from Kenya Railways)
// MTM = Mombasa Terminus to Nairobi (departures)
// NTM = Nairobi Terminus to Mombasa (arrivals at Mombasa)
export const TRAINS: Train[] = [
  // MTM departures — passengers heading TO the terminus to catch these
  { id: 't-dep-1', code: 'Inter-County', time: '08:00', direction: 'inbound',  origin: 'Mombasa Terminus', destination: 'Nairobi' },
  { id: 't-dep-2', code: 'Express',      time: '15:00', direction: 'inbound',  origin: 'Mombasa Terminus', destination: 'Nairobi' },
  { id: 't-dep-3', code: 'Night Train',  time: '22:00', direction: 'inbound',  origin: 'Mombasa Terminus', destination: 'Nairobi' },

  // NTM arrivals — passengers OFFBOARDING at Mombasa, connecting to cabs home
  { id: 't-arr-1', code: 'Night Train',  time: '03:55', direction: 'outbound', origin: 'Nairobi', destination: 'Mombasa Terminus' },
  { id: 't-arr-2', code: 'Inter-County', time: '14:00', direction: 'outbound', origin: 'Nairobi', destination: 'Mombasa Terminus' },
  { id: 't-arr-3', code: 'Express',      time: '20:30', direction: 'outbound', origin: 'Nairobi', destination: 'Mombasa Terminus' },
];

export const TRAINS_BY_DIR = {
  inbound: TRAINS.filter(t => t.direction === 'inbound'),
  outbound: TRAINS.filter(t => t.direction === 'outbound'),
};

// Simulated "now" — fixed for deterministic prototype.
// Set to 13:00 so the 15:00 departure + 14:00 arrival are both "live".
export const SIM_NOW = (() => {
  const d = new Date();
  d.setHours(13, 0, 0, 0);
  return d.getTime();
})();

// Helper: today at HH:MM as epoch ms
export function atTime(hhmm: string, dayOffset = 0): number {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date();
  d.setDate(d.getDate() + dayOffset);
  d.setHours(h, m, 0, 0);
  return d.getTime();
}

// Helper: specific date (YYYY-MM-DD) at HH:MM as epoch ms
export function atTimeOnDate(hhmm: string, dateStr: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  const [y, mo, da] = dateStr.split('-').map(Number);
  const d = new Date(y, mo - 1, da, h, m, 0, 0);
  return d.getTime();
}

// Today as YYYY-MM-DD
export function todayStr(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const da = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${da}`;
}

// Format a YYYY-MM-DD date for display: "Mon 19 Aug"
export function fmtDateShort(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${days[date.getDay()]} ${d} ${months[date.getMonth()]}`;
}

export function isToday(dateStr: string): boolean {
  return dateStr === todayStr();
}

export function isTomorrow(dateStr: string): boolean {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const da = String(d.getDate()).padStart(2, '0');
  return dateStr === `${y}-${m}-${da}`;
}
