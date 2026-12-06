import { describe, expect, it } from "vitest";
import {
  OFFSTAGE_MAX_HAILS_PER_TRIP,
  OFFSTAGE_TURNAROUND_WARN_MINUTES,
  assessTrainFeasibility,
  estimateDetourMinutes,
} from "@/lib/offstage-schedule";

describe("detour driving time", () => {
  it("converts metres at the urban average", () => {
    expect(estimateDetourMinutes(2400)).toBe(6);
    expect(estimateDetourMinutes(6000)).toBe(15);
  });

  it("treats missing or impossible distances as no detour", () => {
    expect(estimateDetourMinutes(0)).toBe(0);
    expect(estimateDetourMinutes(-5)).toBe(0);
    expect(estimateDetourMinutes(Number.NaN)).toBe(0);
  });
});

describe("train feasibility", () => {
  it("keeps a cab with plenty of terminus buffer", () => {
    const feasibility = assessTrainFeasibility({
      direction: "TO_TERMINUS",
      detourMeters: 2400,
      terminusArrivalBufferMinutes: 60,
    });

    expect(feasibility).toMatchObject({ level: "ok", detourMinutes: 6, slackMinutes: 54, blocksBooking: false });
    expect(feasibility.message).toBeNull();
  });

  it("warns without blocking when slack gets thin", () => {
    const feasibility = assessTrainFeasibility({
      direction: "TO_TERMINUS",
      detourMeters: 20_000,
      terminusArrivalBufferMinutes: 60,
    });

    expect(feasibility.level).toBe("tight");
    expect(feasibility.slackMinutes).toBe(12);
    expect(feasibility.blocksBooking).toBe(false);
    expect(feasibility.message).toContain("only 12 min before the train");
  });

  it("blocks a pickup the cab cannot make the train for", () => {
    const feasibility = assessTrainFeasibility({
      direction: "TO_TERMINUS",
      detourMeters: 20_000,
      terminusArrivalBufferMinutes: 30,
    });

    expect(feasibility.level).toBe("late");
    expect(feasibility.slackMinutes).toBe(-18);
    expect(feasibility.blocksBooking).toBe(true);
    expect(feasibility.message).toContain("would miss this train");
  });

  it("only warns after the train, because the next run is what suffers", () => {
    expect(assessTrainFeasibility({
      direction: "FROM_TERMINUS",
      detourMeters: 2400,
      terminusArrivalBufferMinutes: 60,
    })).toMatchObject({ level: "ok", message: null });

    const turnaround = assessTrainFeasibility({
      direction: "FROM_TERMINUS",
      detourMeters: 10_000,
      terminusArrivalBufferMinutes: 60,
    });
    expect(turnaround.level).toBe("turnaround");
    expect(turnaround.blocksBooking).toBe(false);
    expect(turnaround.message).toContain("next feeder run");
    expect(turnaround.detourMinutes).toBeGreaterThanOrEqual(OFFSTAGE_TURNAROUND_WARN_MINUTES);
  });

  it("never blocks a stage-only trip", () => {
    expect(assessTrainFeasibility({
      direction: "TO_TERMINUS",
      detourMeters: 0,
      terminusArrivalBufferMinutes: 0,
    }).blocksBooking).toBe(false);
  });

  it("caps address hails per cab run", () => {
    expect(OFFSTAGE_MAX_HAILS_PER_TRIP).toBe(2);
  });
});
