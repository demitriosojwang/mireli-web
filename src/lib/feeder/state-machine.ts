// Status state machines — the single authority for legal transitions.
// Statuses are now checked before every status write; free-text statuses are
// rejected. Import TRANSITIONS into tests freely (pure data + functions).

export const BOOKING_TRANSITIONS: Record<string, string[]> = {
  awaiting_payment: ['confirmed', 'cancelled', 'payment_failed'],
  confirmed: ['en_route', 'cancelled'],
  en_route: ['completed'],
  completed: [],
  cancelled: [],
  payment_failed: ['awaiting_payment', 'cancelled'],
};

export const TRIP_TRANSITIONS: Record<string, string[]> = {
  scheduled: ['en_route', 'cancelled'],
  en_route: ['completed'],
  completed: [],
  cancelled: [],
};

export const TRANSACTION_TRANSITIONS: Record<string, string[]> = {
  pending: ['stk_push_sent', 'failed'],
  stk_push_sent: ['confirmed', 'failed'],
  confirmed: ['refunded'],
  failed: [],
  refunded: [],
};

export type TransitionCheck = { allowed: true } | { allowed: false; reason: string };

export function checkTransition(
  table: 'booking' | 'trip' | 'transaction',
  from: string,
  to: string,
): TransitionCheck {
  const map =
    table === 'booking'
      ? BOOKING_TRANSITIONS
      : table === 'trip'
        ? TRIP_TRANSITIONS
        : TRANSACTION_TRANSITIONS;
  const legal = map[from];
  if (!legal) return { allowed: false, reason: `Unknown status "${from}"` };
  if (!legal.includes(to)) {
    return { allowed: false, reason: `Illegal ${table} transition ${from} → ${to}` };
  }
  return { allowed: true };
}

/** Must be called and respected before any status update in route handlers. */
export function assertTransition(
  table: 'booking' | 'trip' | 'transaction',
  from: string,
  to: string,
): void {
  const check = checkTransition(table, from, to);
  if (!check.allowed) throw new Error(check.reason);
}
