// Cancellation policy — server-enforced, unit-testable.
//
// Passengers may cancel freely up to CANCELLATION_CUTOFF_HOURS before the
// train's departure. Inside the window the seat was held and the driver is
// staging, so cancellation is blocked (dispatch discretion remains with ops).

export const CANCELLATION_CUTOFF_HOURS = 2;

export type CancellationWindow = {
  hoursToDeparture: number;
  departed: boolean;
  blocked: boolean;
};

export function computeCancellationWindow(
  trainTimeHHMM: string,
  now = Date.now(),
): CancellationWindow {
  const [h, m] = trainTimeHHMM.split(':').map(Number);
  const departure = new Date();
  departure.setHours(h, m, 0, 0);
  // If that time is far in the past, the train departs "tomorrow"
  if (departure.getTime() < now - 12 * 60 * 60 * 1000) {
    departure.setDate(departure.getDate() + 1);
  }
  const hoursToDeparture = (departure.getTime() - now) / 3_600_000;
  return {
    hoursToDeparture,
    departed: hoursToDeparture < 0,
    blocked: hoursToDeparture >= 0 && hoursToDeparture < CANCELLATION_CUTOFF_HOURS,
  };
}
