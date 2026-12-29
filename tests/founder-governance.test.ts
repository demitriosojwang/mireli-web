import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  platformConfigFindUnique: vi.fn(),
  policyFindFirst: vi.fn(),
  policyFindUnique: vi.fn(),
  policyCreate: vi.fn(),
  policyUpdate: vi.fn(),
  policyUpdateMany: vi.fn(),
  beneficiaryFindUnique: vi.fn(),
  beneficiaryCreate: vi.fn(),
  beneficiaryUpdate: vi.fn(),
  transaction: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    platformConfig: { findUnique: mocks.platformConfigFindUnique },
    founderPolicy: { findFirst: mocks.policyFindFirst, findUnique: mocks.policyFindUnique },
    founderBeneficiary: {
      findUnique: mocks.beneficiaryFindUnique,
      create: mocks.beneficiaryCreate,
      update: mocks.beneficiaryUpdate,
    },
    $transaction: mocks.transaction,
  },
}));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/daraja", () => ({ toMpesaMsISDN: (value: string) => value.replace(/\D/g, "") }));

import {
  activateFounderPolicy,
  approveFounderBeneficiary,
  approveFounderPolicy,
  createFounderPolicyDraft,
  upsertFounderBeneficiary,
} from "@/lib/finance/founders";

const admin1 = { id: "u1", name: "Admin One", identifier: "admin1@mireli.co.ke" };
const admin2 = { id: "u2", name: "Admin Two", identifier: "admin2@mireli.co.ke" };

const draftRow = {
  id: "policy-1",
  version: 2,
  sharesJson: JSON.stringify([
    { key: "mohammed", name: "Mohammed", shareBps: 5000 },
    { key: "demitrios", name: "Demitrios", shareBps: 5000 },
  ]),
  retentionBps: 3000,
  disbursementDay: 5,
  status: "draft",
  active: false,
  createdBy: "admin1@mireli.co.ke",
  approvedBy: null,
  secondApproverId: null,
  approvedAt: null,
  activatedBy: null,
  activatedAt: null,
  note: null,
  createdAt: new Date("2026-12-29T09:00:00+03:00"),
};

const pendingBeneficiaryRow = {
  founderKey: "mohammed",
  name: "Mohammed",
  method: "mpesa",
  phone: "254712345678",
  bankName: null,
  bankCode: null,
  accountName: null,
  accountNumber: null,
  status: "pending_approval",
  version: 1,
  requestedBy: "admin1@mireli.co.ke",
  approvedBy: null,
  secondApproverId: null,
  approvedAt: null,
  updatedAt: new Date("2026-12-29T09:00:00+03:00"),
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.platformConfigFindUnique.mockResolvedValue({
    adminEmails: JSON.stringify(["admin1@mireli.co.ke", "admin2@mireli.co.ke", "second@mireli.co.ke"]),
  });
  mocks.policyFindFirst.mockResolvedValue({ version: 1 });
  mocks.policyFindUnique.mockResolvedValue(draftRow);
  mocks.policyCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    ...draftRow, ...data, id: "policy-2", approvedBy: null, secondApproverId: null, approvedAt: null,
    activatedBy: null, activatedAt: null, createdAt: new Date(),
  }));
  mocks.policyUpdate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ ...draftRow, ...data }));
  mocks.policyUpdateMany.mockResolvedValue({ count: 1 });
  mocks.transaction.mockImplementation(async (work: (tx: unknown) => unknown) =>
    work({
      founderPolicy: {
        findFirst: mocks.policyFindFirst,
        findUnique: mocks.policyFindUnique,
        create: mocks.policyCreate,
        update: mocks.policyUpdate,
        updateMany: mocks.policyUpdateMany,
      },
    }),
  );
  mocks.beneficiaryFindUnique.mockResolvedValue(null);
  mocks.beneficiaryCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    ...data, approvedBy: null, secondApproverId: null, approvedAt: null, updatedAt: new Date(),
  }));
  mocks.beneficiaryUpdate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    ...pendingBeneficiaryRow, ...data, updatedAt: new Date(),
  }));
  mocks.audit.mockResolvedValue(undefined);
});

describe("founder policy governance", () => {
  it("creates a draft with the fixed 50/50 split and never active", async () => {
    const policy = await createFounderPolicyDraft({ retentionBps: 3000, disbursementDay: 5 }, admin1);
    expect(policy.status).toBe("draft");
    expect(policy.active).toBe(false);
    expect(policy.version).toBe(2);
    expect(policy.shares).toEqual([
      { key: "mohammed", name: "Mohammed", shareBps: 5000 },
      { key: "demitrios", name: "Demitrios", shareBps: 5000 },
    ]);
    const created = mocks.policyCreate.mock.calls[0][0].data as { sharesJson: string; status: string; active: boolean; createdBy: string };
    expect(JSON.parse(created.sharesJson).map((share: { shareBps: number }) => share.shareBps)).toEqual([5000, 5000]);
    expect(created).toMatchObject({ status: "draft", active: false, createdBy: "admin1@mireli.co.ke" });
  });

  it("rejects a draft that tries to change the 50/50 split", async () => {
    await expect(createFounderPolicyDraft({
      shares: [
        { key: "mohammed", name: "Mohammed", shareBps: 7000 },
        { key: "demitrios", name: "Demitrios", shareBps: 3000 },
      ],
    }, admin1)).rejects.toMatchObject({ code: "INVALID_FOUNDER_POLICY" });
    expect(mocks.policyCreate).not.toHaveBeenCalled();
  });

  it("requires a different listed administrator to approve a policy", async () => {
    // The creator cannot approve their own draft.
    await expect(approveFounderPolicy("policy-1", { secondApproverEmail: "admin2@mireli.co.ke" }, admin1))
      .rejects.toMatchObject({ code: "SEPARATION_OF_DUTIES" });
    // The actor cannot be the second approver too.
    await expect(approveFounderPolicy("policy-1", { secondApproverEmail: "admin2@mireli.co.ke" }, admin2))
      .rejects.toMatchObject({ code: "SEPARATION_OF_DUTIES" });
    // Approver must be listed.
    await expect(approveFounderPolicy("policy-1", { secondApproverEmail: "outsider@example.com" }, admin2))
      .rejects.toMatchObject({ code: "SECOND_APPROVER_REQUIRED" });
    expect(mocks.policyUpdate).not.toHaveBeenCalled();

    const approved = await approveFounderPolicy("policy-1", { secondApproverEmail: "admin1@mireli.co.ke" }, admin2);
    expect(approved.status).toBe("approved");
    expect(approved.approvedBy).toBe("admin2@mireli.co.ke");
    expect(approved.secondApproverId).toBe("admin1@mireli.co.ke");
    expect(mocks.policyUpdate.mock.calls[0][0].data).toMatchObject({
      status: "approved",
      approvedBy: "admin2@mireli.co.ke",
      secondApproverId: "admin1@mireli.co.ke",
    });
  });

  it("only activates an approved policy and deactivates the previous active version", async () => {
    await expect(activateFounderPolicy("policy-1", admin1)).rejects.toMatchObject({ code: "POLICY_NOT_APPROVED" });
    mocks.policyFindUnique.mockResolvedValue({ ...draftRow, status: "approved" });
    const active = await activateFounderPolicy("policy-1", admin1);
    expect(active.active).toBe(true);
    expect(mocks.policyUpdateMany).toHaveBeenCalledWith({
      where: { active: true, id: { not: "policy-1" } },
      data: { active: false },
    });
  });

  it("creates a beneficiary change as pending approval and masks the destination", async () => {
    const pending = await upsertFounderBeneficiary({ founderKey: "mohammed", method: "mpesa", phone: "0712345678" }, admin1);
    expect(pending.status).toBe("pending_approval");
    expect(pending.destinationMasked).not.toContain("712345678");
    expect(pending.destinationMasked).toMatch(/[•*]{3}/);
    expect(pending.requestedBy).toBe("admin1@mireli.co.ke");
  });

  it("requires a second administrator to approve a beneficiary account", async () => {
    mocks.beneficiaryFindUnique.mockResolvedValue(pendingBeneficiaryRow);
    await expect(approveFounderBeneficiary("mohammed", { secondApproverEmail: "admin2@mireli.co.ke" }, admin1))
      .rejects.toMatchObject({ code: "SEPARATION_OF_DUTIES" });
    await expect(approveFounderBeneficiary("mohammed", { secondApproverEmail: "admin1@mireli.co.ke" }, admin2))
      .resolves.toMatchObject({ status: "approved", approvedBy: "admin2@mireli.co.ke" });
    expect(mocks.beneficiaryUpdate.mock.calls[0][0].data).toMatchObject({
      status: "approved",
      approvedBy: "admin2@mireli.co.ke",
      secondApproverId: "admin1@mireli.co.ke",
    });
  });

  it("blocks a bank beneficiary approval from bypassing separate checks", async () => {
    await expect(upsertFounderBeneficiary({
      founderKey: "demitrios", method: "bank", bankName: "Equity Bank", bankCode: "068",
      accountName: "Demitrios", accountNumber: "12$34",
    }, admin1)).rejects.toMatchObject({ code: "INVALID_ACCOUNT" });
  });
});
