import { describe, expect, it } from "vitest";
import { sharedAddressBrief } from "@/lib/address-privacy";

describe("sharedAddressBrief", () => {
  it("keeps only the area of a shared drop-off", () => {
    expect(sharedAddressBrief("12 Links Road, Nyali, Mombasa")).toBe("Links Road area");
    expect(sharedAddressBrief("Nyali Estate, Mombasa")).toBe("Nyali Estate area");
  });

  it("does not repeat an existing area suffix", () => {
    expect(sharedAddressBrief("Bamburi area, Mombasa")).toBe("Bamburi area");
  });

  it("returns null for missing addresses", () => {
    expect(sharedAddressBrief(null)).toBeNull();
    expect(sharedAddressBrief(undefined)).toBeNull();
    expect(sharedAddressBrief("   ")).toBeNull();
  });

  it("clips long labels", () => {
    const brief = sharedAddressBrief("A".repeat(80));
    expect(brief?.length ?? 0).toBeLessThanOrEqual(58);
    expect(brief?.endsWith("area")).toBe(true);
  });
});
