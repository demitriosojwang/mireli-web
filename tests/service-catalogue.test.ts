import { describe, expect, it } from "vitest";
import {
  KENYA_SERVICE_REGIONS,
  SERVICE_DEFINITIONS,
  SERVICE_KEYS,
  canApproveService,
  isServicePubliclyAvailable,
  parseRegions,
} from "@/lib/services/catalogue";

describe("shared Mireli service catalogue", () => {
  it("defines all fourteen services once, in rollout phases 1 to 4", () => {
    expect(SERVICE_DEFINITIONS).toHaveLength(14);
    expect(new Set(SERVICE_DEFINITIONS.map((service) => service.key)).size).toBe(14);
    expect(SERVICE_DEFINITIONS.map((service) => service.key)).toEqual([...SERVICE_KEYS]);
    expect(new Set(SERVICE_DEFINITIONS.map((service) => service.rolloutPhase))).toEqual(new Set([1, 2, 3, 4]));
  });

  it("marks every passenger-bookable service implemented; Fleet stays an operator console", () => {
    expect(SERVICE_DEFINITIONS.filter((service) => service.implemented).map((service) => service.key)).toEqual([
      "sgr", "airport", "ride", "reserve", "hire", "shuttle", "executive",
      "events", "tours", "business", "partners", "intercity", "delivery",
    ]);
    // Fleet is an operator view (Admin -> Fleet), not a bookable service: it
    // has no quote/booking/payment path, so it never becomes public inventory.
    expect(SERVICE_DEFINITIONS.filter((service) => !service.implemented).map((service) => service.key)).toEqual(["fleet"]);
  });

  it("never exposes an unapproved, disabled or unbuilt service to the public", () => {
    expect(isServicePubliclyAvailable({ key: "sgr", enabled: true, approvalStatus: "approved" })).toBe(true);
    expect(isServicePubliclyAvailable({ key: "sgr", enabled: false, approvalStatus: "approved" })).toBe(false);
    expect(isServicePubliclyAvailable({ key: "airport", enabled: true, approvalStatus: "draft" })).toBe(false);
    expect(isServicePubliclyAvailable({ key: "ride", enabled: false, approvalStatus: "approved" })).toBe(false);
    expect(isServicePubliclyAvailable({ key: "ride", enabled: true, approvalStatus: "draft" })).toBe(false);
    expect(isServicePubliclyAvailable({ key: "ride", enabled: true, approvalStatus: "approved" })).toBe(true);
    expect(isServicePubliclyAvailable({ key: "reserve", enabled: true, approvalStatus: "approved" })).toBe(true);
    expect(isServicePubliclyAvailable({ key: "reserve", enabled: false, approvalStatus: "approved" })).toBe(false);
    expect(isServicePubliclyAvailable({ key: "unknown", enabled: true, approvalStatus: "approved" })).toBe(false);
  });

  it("allows approval for built services and blocks services that are not built yet", () => {
    expect(canApproveService("sgr")).toBe(true);
    expect(canApproveService("airport")).toBe(true);
    expect(canApproveService("ride")).toBe(true);
    expect(canApproveService("reserve")).toBe(true);
    expect(canApproveService("fleet")).toBe(false);
    expect(canApproveService("not-a-service")).toBe(false);
  });

  it("parses stored region lists safely and covers all 47 Kenyan counties", () => {
    expect(parseRegions('["Mombasa","Diani"]')).toEqual(["Mombasa", "Diani"]);
    expect(parseRegions("not json")).toEqual([]);
    expect(parseRegions(null)).toEqual([]);
    expect(KENYA_SERVICE_REGIONS).toHaveLength(47);
    for (const county of ["Mombasa", "Kwale", "Nairobi", "Kisumu", "Nakuru", "Uasin Gishu", "Garissa", "Turkana"]) {
      expect(KENYA_SERVICE_REGIONS).toContain(county);
    }
  });
});
