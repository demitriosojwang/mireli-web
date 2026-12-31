"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { useAdminData } from "@/components/admin/use-admin-data";
import { ApproverSelect } from "@/components/admin/approver-select";
import { api } from "@/lib/client";
import { formatKshMinor } from "@/lib/city-ride-pricing";
import { AlertTriangle, CalendarDays, CheckCircle2, RefreshCw, Users, Wallet } from "lucide-react";

type FounderKey = "mohammed" | "demitrios";

type Policy = {
  id: string;
  version: number;
  shares: { key: FounderKey; name: string; shareBps: number }[];
  retentionBps: number;
  disbursementDay: number;
  status: string;
  active: boolean;
  createdBy: string;
  approvedBy: string | null;
  approvedAt: string | null;
  activatedBy: string | null;
  note: string | null;
};

type Beneficiary = {
  founderKey: FounderKey;
  name: string;
  method: string;
  destinationMasked: string;
  status: string;
  version: number;
  requestedBy: string;
  approvedBy: string | null;
  approvedAt: string | null;
};

type StatementFounder = {
  founderKey: FounderKey;
  name: string;
  shareBps: number;
  amountMinor: number;
  status: string;
  payoutReference: string | null;
  payoutStatus: string | null;
  providerReceipt: string | null;
  paidAt: string | null;
  failureReason: string | null;
  retryCount: number;
  reconciliationRecords: {
    payoutReference: string;
    status: string;
    failureReason: string | null;
    requestedAt: string;
    attempts: { state: string; receipt: string | null; resultCode: string | null }[];
  }[];
};

type Statement = {
  period: string;
  settlementId: string;
  status: string;
  payoutStatus: string;
  closedAt: string | null;
  closedBy: string | null;
  approvedBy: string | null;
  reconciled: {
    passengerCollectionsMinor: number;
    driverOperatorPayablesMinor: number;
    driverPayoutsMinor: number;
    refundsMinor: number;
    operatingExpensesMinor: number;
    paymentChargesMinor: number;
    taxProvisionsMinor: number;
    reservesMinor: number;
    commissionRevenueMinor: number;
    feeRevenueMinor: number;
    grossCompanyRevenueMinor: number;
    eligibleProfitMinor: number;
    retentionBps: number;
    retainedMinor: number;
    distributableToFoundersMinor: number;
    companyClearedCashAtCloseMinor: number;
    providerFundsVerified: boolean;
  };
  calculation: { formula: string };
  founders: StatementFounder[];
};

type FoundersData = {
  policies: Policy[];
  activePolicy: Policy | null;
  beneficiaries: Beneficiary[];
  statements: Statement[];
  founders: { key: FounderKey; name: string; shareBps: number }[];
  defaults: { retentionBps: number; disbursementDay: number };
  approvers: string[];
  schedule: { dayOfMonth: number; phase: string; disbursementDay: number; approvalDay: number };
  gates: { automationSchedulerEnabled: boolean; autoDisbursementsEnabled: boolean; livePayoutsEnabled: boolean };
};

const PHASE_LABELS: Record<string, string> = {
  reconciliation: "Reconciliation window (days 1–3)",
  approval: "Approval window (day 4)",
  waiting_disbursement: "Waiting for disbursement day",
  disbursement: "Disbursement day reached",
};

function BeneficiaryCard({ founder, row, secondApprover, approvers, busy, onAction }: {
  founder: { key: FounderKey; name: string };
  row: Beneficiary | undefined;
  secondApprover: string;
  approvers: string[];
  busy: boolean;
  onAction: (body: Record<string, unknown>, title: string) => Promise<void>;
}) {
  const [method, setMethod] = useState<"mpesa" | "bank">("mpesa");
  const [phone, setPhone] = useState("");
  const [bankName, setBankName] = useState("");
  const [bankCode, setBankCode] = useState("");
  const [accountName, setAccountName] = useState(founder.name);
  const [accountNumber, setAccountNumber] = useState("");

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex flex-wrap items-center justify-between gap-2 text-base">
          <span>{founder.name}</span>
          <Badge variant="outline">{row?.status ?? "no account"}</Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-xs">
        <p className="text-muted-foreground">
          Current verified destination: <span className="font-mono">{row?.destinationMasked ?? "not set"}</span>
          {row?.approvedBy ? ` · approved by ${row.approvedBy}` : ""}
        </p>
        <div className="flex flex-wrap gap-1">
          <Button size="sm" variant={method === "mpesa" ? "default" : "outline"} onClick={() => setMethod("mpesa")}>M-Pesa</Button>
          <Button size="sm" variant={method === "bank" ? "default" : "outline"} onClick={() => setMethod("bank")}>Bank transfer</Button>
        </div>
        {method === "mpesa" ? (
          <label className="block font-medium text-muted-foreground">
            M-Pesa number
            <input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="07xx xxx xxx" className="mt-1 w-full rounded border px-2 py-1.5 text-sm text-foreground" />
          </label>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="font-medium text-muted-foreground">Bank name<input value={bankName} onChange={(event) => setBankName(event.target.value)} className="mt-1 w-full rounded border px-2 py-1.5 text-sm text-foreground" /></label>
            <label className="font-medium text-muted-foreground">Bank code<input value={bankCode} onChange={(event) => setBankCode(event.target.value)} className="mt-1 w-full rounded border px-2 py-1.5 text-sm text-foreground" /></label>
            <label className="font-medium text-muted-foreground">Account name<input value={accountName} onChange={(event) => setAccountName(event.target.value)} className="mt-1 w-full rounded border px-2 py-1.5 text-sm text-foreground" /></label>
            <label className="font-medium text-muted-foreground">Account number<input value={accountNumber} onChange={(event) => setAccountNumber(event.target.value)} className="mt-1 w-full rounded border px-2 py-1.5 text-sm text-foreground" /></label>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => onAction(
              method === "mpesa"
                ? { action: "upsert_beneficiary", founderKey: founder.key, method, phone }
                : { action: "upsert_beneficiary", founderKey: founder.key, method, bankName, bankCode, accountName, accountNumber },
              "Beneficiary change saved as pending approval",
            )}
          >
            Save change (needs approval)
          </Button>
          {row?.status === "pending_approval" && (
            <Button
              size="sm"
              disabled={busy || secondApprover.length < 5}
              onClick={() => onAction({ action: "approve_beneficiary", founderKey: founder.key, secondApproverEmail: secondApprover }, "Beneficiary approved")}
            >
              <CheckCircle2 className="h-3.5 w-3.5" /> Approve change
            </Button>
          )}
          {row && row.status !== "disabled" && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => onAction({ action: "disable_beneficiary", founderKey: founder.key }, "Beneficiary disabled")}>Disable</Button>
          )}
        </div>
        <p className="text-muted-foreground">A different administrator must save and approve changes. Bank-transfer payouts are not configured yet, so they stay blocked from payment.</p>
      </CardContent>
    </Card>
  );
}

export default function AdminFounders() {
  const { toast } = useToast();
  const { data, loading, error, refresh } = useAdminData<FoundersData>("/api/admin/finance/founders");
  const [busy, setBusy] = useState(false);
  const [retentionPercent, setRetentionPercent] = useState<string | null>(null);
  const [disbursementDay, setDisbursementDay] = useState<string | null>(null);
  const [secondApprover, setSecondApprover] = useState("");
  const [policyNote, setPolicyNote] = useState("");

  if (loading) return <p className="py-10 text-center text-sm text-muted-foreground">Loading founder settlements…</p>;
  if (error) return <p className="py-10 text-center text-sm text-red-700">{error}</p>;
  if (!data) return null;

  const retentionValue = retentionPercent ?? String((data.activePolicy?.retentionBps ?? data.defaults.retentionBps) / 100);
  const dayValue = disbursementDay ?? String(data.activePolicy?.disbursementDay ?? data.defaults.disbursementDay);

  async function run(body: Record<string, unknown>, successTitle: string) {
    setBusy(true);
    try {
      const result = await api<{ run?: { status: string; reason: string; explanation: string } }>("/api/admin/finance/founders", { body });
      toast({ title: successTitle, description: result.run ? `${result.run.status}: ${result.run.explanation}` : undefined });
      refresh();
    } catch (e) {
      toast({ title: "Not completed", description: e instanceof Error ? e.message : "Request failed", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  async function createDraft() {
    const percent = Number(retentionValue);
    const day = Number(dayValue);
    if (!Number.isFinite(percent) || percent < 0 || percent > 100 || !Number.isInteger(day) || day < 1 || day > 28) {
      toast({ title: "Check the policy values", description: "Retention must be 0–100% and the day must be 1–28.", variant: "destructive" });
      return;
    }
    await run({
      action: "create_policy_draft",
      retentionBps: Math.round(percent * 100),
      disbursementDay: day,
      note: policyNote || "Draft created from the Founders console",
    }, "Draft policy saved — still inactive");
    setPolicyNote("");
  }

  return (
    <div className="space-y-5 pt-2 sm:pt-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-accent">Finance · founder distributions</p>
          <h1 className="mt-1.5 text-2xl font-bold tracking-tight sm:text-3xl">Founders</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Monthly settlement for Mohammed and Demitrios: 50/50 of approved distributable profit after deductions and the
            approved retention policy. Statements are read-only and identical for both founders.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={refresh}><RefreshCw className="h-3.5 w-3.5" /> Refresh</Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Card>
          <CardContent className="p-3 text-xs">
            <p className="flex items-center gap-1.5 font-semibold"><CalendarDays className="h-4 w-4 text-primary" /> Schedule</p>
            <p className="mt-1">Kenya day {data.schedule.dayOfMonth} · {PHASE_LABELS[data.schedule.phase] ?? data.schedule.phase}</p>
            <p className="mt-1 text-muted-foreground">Close month-end, reconcile days 1–3, approve day {data.schedule.approvalDay}, automatic settlement day {data.schedule.disbursementDay}.</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 text-xs">
            <p className="flex items-center gap-1.5 font-semibold"><Users className="h-4 w-4 text-primary" /> Approved policy</p>
            {data.activePolicy ? (
              <p className="mt-1">v{data.activePolicy.version} · {data.activePolicy.retentionBps / 100}% retained · 50% / 50% split</p>
            ) : (
              <p className="mt-1 text-amber-800">No active approved policy. Automatic payments stay blocked.</p>
            )}
            <p className="mt-1 text-muted-foreground">Split: Mohammed 50% · Demitrios 50%. Policy changes need a second administrator.</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 text-xs">
            <p className="flex items-center gap-1.5 font-semibold"><Wallet className="h-4 w-4 text-primary" /> Payment gates</p>
            <p className="mt-1">Auto payouts: {data.gates.autoDisbursementsEnabled ? "on" : "off"} · Live payouts: {data.gates.livePayoutsEnabled ? "on" : "off"}</p>
            <p className="mt-1 text-muted-foreground">Scheduler: {data.gates.automationSchedulerEnabled ? "enabled" : "disabled"}. All gates must be open before any real payment.</p>
            <Button size="sm" variant="outline" className="mt-2" disabled={busy} onClick={() => run({ action: "run_monthly" }, "Monthly settlement run finished")}>Run monthly settlement now</Button>
          </CardContent>
        </Card>
      </div>

      {!data.activePolicy && (
        <Card className="border-amber-300 bg-amber-50/60">
          <CardContent className="flex items-start gap-2 p-3 text-sm text-amber-950">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-semibold">No approved founder policy</p>
              <p className="text-xs">Create a draft, have a different listed administrator approve it, then activate it. Until then the engine holds all founder payments.</p>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="text-base">Propose a policy version</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-xs">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="font-medium text-muted-foreground">
                Retention (% of eligible profit)
                <input type="number" min={0} max={100} step="0.01" value={retentionValue} onChange={(event) => setRetentionPercent(event.target.value)} className="mt-1 w-full rounded border px-2 py-1.5 text-sm tabular-nums text-foreground" />
              </label>
              <label className="font-medium text-muted-foreground">
                Automatic disbursement day (1–28)
                <input type="number" min={1} max={28} value={dayValue} onChange={(event) => setDisbursementDay(event.target.value)} className="mt-1 w-full rounded border px-2 py-1.5 text-sm tabular-nums text-foreground" />
              </label>
            </div>
            <label className="block font-medium text-muted-foreground">
              Note
              <input value={policyNote} onChange={(event) => setPolicyNote(event.target.value)} placeholder="Reason for this version" className="mt-1 w-full rounded border px-2 py-1.5 text-sm text-foreground" />
            </label>
            <p className="text-muted-foreground">Split is fixed at 50% Mohammed and 50% Demitrios. Retention applies to eligible profit after all deductions; any indivisible remainder is retained.</p>
            <Button size="sm" disabled={busy} onClick={createDraft}>Save new draft policy</Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">Second approver</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-xs">
            <p className="text-muted-foreground">Pick the other listed administrator who countersigns your changes. You cannot approve your own change alone.</p>
            <ApproverSelect
              value={secondApprover}
              onChange={setSecondApprover}
              approvers={data.approvers}
              label="Second approver"
            />
            <div className="space-y-2">
              {data.policies.map((policy) => (
                <div key={policy.id} className={`rounded-lg border p-2 ${policy.active ? "border-emerald-300 bg-emerald-50/60" : ""}`}>
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="font-semibold">Policy v{policy.version}</span>
                    <span className="flex gap-1">
                      <Badge variant="outline">{policy.status}</Badge>
                      {policy.active && <Badge variant="outline" className="border-emerald-300 bg-emerald-100 text-emerald-900">ACTIVE</Badge>}
                    </span>
                  </div>
                  <p className="mt-1 text-muted-foreground">{policy.retentionBps / 100}% retained · day {policy.disbursementDay} · 50/50 · created by {policy.createdBy}{policy.approvedBy ? ` · approved by ${policy.approvedBy}` : ""}</p>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {policy.status === "draft" && (
                      <Button size="sm" variant="outline" disabled={busy || secondApprover.length < 5} onClick={() => run({ action: "approve_policy", id: policy.id, secondApproverEmail: secondApprover }, `Policy v${policy.version} approved — not active yet`)}>Approve</Button>
                    )}
                    {policy.status === "approved" && !policy.active && (
                      <Button size="sm" disabled={busy} onClick={() => run({ action: "activate_policy", id: policy.id }, `Policy v${policy.version} activated`)}>Activate</Button>
                    )}
                    {policy.status !== "retired" && (
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => run({ action: "retire_policy", id: policy.id }, `Policy v${policy.version} retired`)}>Retire</Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {data.founders.map((founder) => (
          <BeneficiaryCard
            key={founder.key}
            founder={founder}
            row={data.beneficiaries.find((beneficiary) => beneficiary.founderKey === founder.key)}
            secondApprover={secondApprover}
            approvers={data.approvers}
            busy={busy}
            onAction={run}
          />
        ))}
      </div>

      <div className="space-y-3">
        <h2 className="text-base font-semibold">Read-only monthly statements</h2>
        {data.statements.length === 0 && <p className="rounded-lg border p-4 text-sm text-muted-foreground">No monthly statements yet.</p>}
        {data.statements.map((statement) => (
          <Card key={statement.settlementId}>
            <CardContent className="space-y-3 p-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold">{statement.period} <Badge variant="outline" className="ml-1">{statement.payoutStatus}</Badge></p>
                <p className="text-muted-foreground">Closed {statement.closedAt ?? "—"} by {statement.closedBy ?? "—"}{statement.approvedBy ? ` · approved by ${statement.approvedBy}` : ""}</p>
              </div>
              <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
                <p>Passenger collections: <span className="tabular-nums">{formatKshMinor(statement.reconciled.passengerCollectionsMinor)}</span></p>
                <p>Driver/operator payables owed: <span className="tabular-nums">{formatKshMinor(statement.reconciled.driverOperatorPayablesMinor)}</span></p>
                <p>Driver payouts in period: <span className="tabular-nums">{formatKshMinor(statement.reconciled.driverPayoutsMinor)}</span></p>
                <p>Refunds: <span className="tabular-nums">{formatKshMinor(statement.reconciled.refundsMinor)}</span></p>
                <p>Operating expenses: −<span className="tabular-nums">{formatKshMinor(statement.reconciled.operatingExpensesMinor)}</span></p>
                <p>Payment charges: −<span className="tabular-nums">{formatKshMinor(statement.reconciled.paymentChargesMinor)}</span></p>
                <p>Tax provisions: −<span className="tabular-nums">{formatKshMinor(statement.reconciled.taxProvisionsMinor)}</span></p>
                <p>Other reserves: −<span className="tabular-nums">{formatKshMinor(statement.reconciled.reservesMinor)}</span></p>
                <p>Company revenue (commission + fees): <span className="tabular-nums">{formatKshMinor(statement.reconciled.grossCompanyRevenueMinor)}</span></p>
                <p>Eligible profit: <span className="font-semibold tabular-nums">{formatKshMinor(statement.reconciled.eligibleProfitMinor)}</span></p>
                <p>Retained ({statement.reconciled.retentionBps / 100}%): <span className="tabular-nums">{formatKshMinor(statement.reconciled.retainedMinor)}</span></p>
                <p>Distributable to founders: <span className="font-semibold tabular-nums">{formatKshMinor(statement.reconciled.distributableToFoundersMinor)}</span></p>
              </div>
              <p className="text-muted-foreground">{statement.calculation.formula}</p>
              {statement.reconciled.distributableToFoundersMinor <= 0 ? (
                <p className="rounded border border-amber-200 bg-amber-50 p-2 text-amber-950">No distributable profit for this period. Neither founder is paid.</p>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2">
                  {statement.founders.map((founder) => (
                    <div key={founder.founderKey} className="rounded-lg border p-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold">{founder.name} · 50%</span>
                        <span className="font-semibold tabular-nums">{formatKshMinor(founder.amountMinor)}</span>
                      </div>
                      <p className="mt-1"><Badge variant="outline">{founder.status}</Badge>{founder.payoutStatus ? ` · payout ${founder.payoutStatus}` : ""}</p>
                      {founder.payoutReference && <p className="mt-1 font-mono text-[10px]">{founder.payoutReference}{founder.providerReceipt ? ` · receipt ${founder.providerReceipt}` : ""}</p>}
                      {founder.failureReason && <p className="mt-1 text-red-700">{founder.failureReason}</p>}
                      {founder.retryCount > 0 && <p className="mt-1 text-muted-foreground">Payout attempts: {founder.retryCount}</p>}
                      {founder.reconciliationRecords.length > 0 && (
                        <details className="mt-1">
                          <summary className="cursor-pointer text-muted-foreground">Reconciliation records ({founder.reconciliationRecords.length})</summary>
                          {founder.reconciliationRecords.map((record) => (
                            <p key={record.payoutReference} className="mt-1 text-[10px] text-muted-foreground">
                              {record.payoutReference}: {record.status}{record.failureReason ? ` — ${record.failureReason}` : ""}{record.attempts[0]?.receipt ? ` · ${record.attempts[0].receipt}` : ""}
                            </p>
                          ))}
                        </details>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
