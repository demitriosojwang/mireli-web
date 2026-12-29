import { describe, expect, it } from "vitest";
import {
  PILOT_COAST_REGIONS,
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

  it("marks the existing SGR, airport and City Ride pilot services as implemented", () => {
    expect(SERVICE_DEFINITIONS.filter((service) => service.implemented).map((service) => service.key)).toEqual(["sgr", "airport", "ride"]);
  });

  it("never exposes an unapproved, disabled or unbuilt service to the public", () => {
    expect(isServicePubliclyAvailable({ key: "sgr", enabled: true, approvalStatus: "approved" })).toBe(true);
    expect(isServicePubliclyAvailable({ key: "sgr", enabled: false, approvalStatus: "approved" })).toBe(false);
    expect(isServicePubliclyAvailable({ key: "airport", enabled: true, approvalStatus: "draft" })).toBe(false);
    expect(isServicePubliclyAvailable({ key: "ride", enabled: false, approvalStatus: "approved" })).toBe(false);
    expect(isServicePubliclyAvailable({ key: "ride", enabled: true, approvalStatus: "draft" })).toBe(false);
    expect(isServicePubliclyAvailable({ key: "ride", enabled: true, approvalStatus: "approved" })).toBe(true);
    expect(isServicePubliclyAvailable({ key: "reserve", enabled: true, approvalStatus: "approved" })).toBe(false);
    expect(isServicePubliclyAvailable({ key: "unknown", enabled: true, approvalStatus: "approved" })).toBe(false);
  });

  it("allows approval for built services and blocks services that are not built yet", () => {
    expect(canApproveService("sgr")).toBe(true);
    expect(canApproveService("airport")).toBe(true);
    expect(canApproveService("ride")).toBe(true);
    expect(canApproveService("reserve")).toBe(false);
    expect(canApproveService("fleet")).toBe(false);
    expect(canApproveService("not-a-service")).toBe(false);
  });

  it("parses stored region lists safely and documents the pilot coast regions", () => {
    expect(parseRegions('["Mombasa","Diani"]')).toEqual(["Mombasa", "Diani"]);
    expect(parseRegions("not json")).toEqual([]);
    expect(parseRegions(null)).toEqual([]);
    expect(PILOT_COAST_REGIONS).toContain("Mombasa");
    expect(PILOT_COAST_REGIONS).toContain("Diani");
  });
});
