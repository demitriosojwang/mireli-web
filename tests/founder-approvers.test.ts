import { afterEach, describe, expect, it } from "vitest";
import { eligibleApprovers, envApproverEmails, isApprover, mergeApprovers } from "@/lib/finance/approvers";

const saved = { ...process.env };

afterEach(() => {
  process.env = { ...saved };
});

describe("second-approver allowlist", () => {
  it("merges DB adminEmails with the staff sign-in env lists", () => {
    process.env.MIRELI_ADMIN_EMAILS = "CoFounder@Mireli.co.ke, other@mireli.co.ke";
    process.env.DRIVER_FINANCE_REVIEWERS = "finance@mireli.co.ke";
    const approvers = mergeApprovers(JSON.stringify(["legacy@mireli.co.ke"]));
    expect(approvers).toContain("legacy@mireli.co.ke");
    expect(approvers).toContain("cofounder@mireli.co.ke");
    expect(approvers).toContain("finance@mireli.co.ke");
  });

  it("lets a co-founder who signs in via env approve another listed admin", () => {
    process.env.MIRELI_ADMIN_EMAILS = "mohammed@mireli.co.ke,demitrios@mireli.co.ke";
    process.env.DRIVER_FINANCE_REVIEWERS = "";
    const approvers = mergeApprovers(null);
    expect(isApprover(approvers, "demitrios@mireli.co.ke")).toBe(true);
    // The caller never approves their own change.
    expect(eligibleApprovers(approvers, "mohammed@mireli.co.ke")).toEqual(["demitrios@mireli.co.ke"]);
  });

  it("still rejects an outsider who is on no list", () => {
    process.env.MIRELI_ADMIN_EMAILS = "mohammed@mireli.co.ke";
    process.env.DRIVER_FINANCE_REVIEWERS = "";
    const approvers = mergeApprovers(JSON.stringify(["mohammed@mireli.co.ke"]));
    expect(isApprover(approvers, "outsider@example.com")).toBe(false);
  });

  it("ignores malformed entries and de-duplicates", () => {
    process.env.MIRELI_ADMIN_EMAILS = "a@b.co, not-an-email, A@B.CO";
    process.env.DRIVER_FINANCE_REVIEWERS = "";
    expect(envApproverEmails()).toEqual(["a@b.co"]);
  });
});
