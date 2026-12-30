import { describe, expect, it } from "vitest";
import { SGR_TERMINUSES, terminusForRoute, trainDepartsAtTerminus, trainsForTerminus } from "@/lib/sgr-terminus";

describe("SGR termini (Mireli dispatches drivers on both sides of the line)", () => {
  it("detects Nairobi routes from the route name or origin stage", () => {
    expect(terminusForRoute({ name: "Nairobi Terminus ↔ Westlands" })).toBe("NTM");
    expect(terminusForRoute({ name: "Mombasa Terminus ↔ Nyali (Mtwapa · Malindi)" })).toBe("MTM");
    expect(terminusForRoute({ name: "Sample route", stages: [{ order: 0, name: "Nairobi Terminus" }] })).toBe("NTM");
    expect(terminusForRoute({ name: "Sample route", stages: [{ order: 0, name: "Mombasa Terminus" }] })).toBe("MTM");
    expect(terminusForRoute({ name: "Nairobi Terminus ↔ Westlands", stages: [{ order: 0, name: "Nairobi Terminus" }] })).toBe("NTM");
    expect(SGR_TERMINUSES.MTM.name).toBe("Mombasa Terminus");
    expect(SGR_TERMINUSES.NTM.name).toBe("Nairobi Terminus");
  });

  it("maps journey directions to the trains that serve each terminus", () => {
    expect(trainsForTerminus("MTM", "FROM_TERMINUS")).toBe("NBO_TO_MBA");
    expect(trainsForTerminus("MTM", "TO_TERMINUS")).toBe("MBA_TO_NBO");
    expect(trainsForTerminus("NTM", "FROM_TERMINUS")).toBe("MBA_TO_NBO");
    expect(trainsForTerminus("NTM", "TO_TERMINUS")).toBe("NBO_TO_MBA");
    expect(trainDepartsAtTerminus("MTM", "MBA_TO_NBO")).toBe(true);
    expect(trainDepartsAtTerminus("MTM", "NBO_TO_MBA")).toBe(false);
    expect(trainDepartsAtTerminus("NTM", "NBO_TO_MBA")).toBe(true);
    expect(trainDepartsAtTerminus("NTM", "MBA_TO_NBO")).toBe(false);
  });
});
