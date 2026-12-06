/**
 * Address hails are a feeder service: the cab still has to meet or catch an
 * SGR train. These rules keep a handful of detours from eating the slack the
 * timetable was built on, and say so plainly before the passenger pays.
 */

/** How many address pickups/drop-offs one cab accepts on a single run. */
export const OFFSTAGE_MAX_HAILS_PER_TRIP = 2;

/** Urban average for a door detour; conservative on purpose. */
export const OFFSTAGE_DETOUR_SPEED_KMH = 25;

/** Below this much slack the cab is cutting it fine, but still makes it. */
export const OFFSTAGE_TIGHT_SLACK_MINUTES = 15;

/** A post-train drop-off this long starts to squeeze the next feeder run. */
export const OFFSTAGE_TURNAROUND_WARN_MINUTES = 10;

export function estimateDetourMinutes(
  distanceMeters: number,
  speedKmh = OFFSTAGE_DETOUR_SPEED_KMH,
): number {
  if (!Number.isFinite(distanceMeters) || distanceMeters <= 0 || !Number.isFinite(speedKmh) || speedKmh <= 0) return 0;
  return Math.ceil((distanceMeters / 1000) * (60 / speedKmh));
}

export type TrainFeasibility = {
  level: "ok" | "tight" | "late" | "turnaround";
  detourMinutes: number;
  /** Minutes left before the train after the detour (TO_TERMINUS only). */
  slackMinutes: number | null;
  message: string | null;
  /** True when the detour is certain to miss the train. */
  blocksBooking: boolean;
};

/**
 * TO_TERMINUS (home pickup): the cab plans to reach the terminus
 * `terminusArrivalBufferMinutes` before the train. A door pickup spends part of
 * that buffer, so that is the slack the detour is measured against.
 *
 * FROM_TERMINUS (home drop-off): the train has already been caught; the cost is
 * the cab's next feeder run, so this only ever warns.
 */
export function assessTrainFeasibility(params: {
  direction: "FROM_TERMINUS" | "TO_TERMINUS";
  detourMeters: number;
  terminusArrivalBufferMinutes: number;
}): TrainFeasibility {
  const detourMinutes = estimateDetourMinutes(params.detourMeters);
  if (detourMinutes === 0) {
    return { level: "ok", detourMinutes: 0, slackMinutes: null, message: null, blocksBooking: false };
  }

  if (params.direction === "FROM_TERMINUS") {
    if (detourMinutes < OFFSTAGE_TURNAROUND_WARN_MINUTES) {
      return { level: "ok", detourMinutes, slackMinutes: null, message: null, blocksBooking: false };
    }
    return {
      level: "turnaround",
      detourMinutes,
      slackMinutes: null,
      message: `This drop-off adds about ${detourMinutes} min of driving after the train. The cab may start its next feeder run late.`,
      blocksBooking: false,
    };
  }

  const buffer = Number.isFinite(params.terminusArrivalBufferMinutes) && params.terminusArrivalBufferMinutes >= 0
    ? Math.round(params.terminusArrivalBufferMinutes)
    : 0;
  const slackMinutes = buffer - detourMinutes;

  if (slackMinutes < 0) {
    return {
      level: "late",
      detourMinutes,
      slackMinutes,
      message: `This pickup adds about ${detourMinutes} min of driving, but the cab only plans to reach the terminus ${buffer} min before the train. It would miss this train — choose the SGR stage or an earlier cab.`,
      blocksBooking: true,
    };
  }
  if (slackMinutes < OFFSTAGE_TIGHT_SLACK_MINUTES) {
    return {
      level: "tight",
      detourMinutes,
      slackMinutes,
      message: `This pickup adds about ${detourMinutes} min of driving, leaving only ${slackMinutes} min before the train. The driver may need to skip the stage stop and call you.`,
      blocksBooking: false,
    };
  }
  return {
    level: "ok",
    detourMinutes,
    slackMinutes,
    message: null,
    blocksBooking: false,
  };
}
