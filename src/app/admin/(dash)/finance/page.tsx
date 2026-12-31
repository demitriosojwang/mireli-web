"use client";

import { useState } from "react";
import { useAdminData } from "@/components/admin/use-admin-data";
import { ApproverSelect } from "@/components/admin/approver-select";
import { StatCard } from "@/components/admin/stat-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/client";
import { fmtDateTime, ksh } from "@/lib/format";
import { AlertTriangle, Download, PiggyBank, ShieldAlert, Wallet } from "lucide-react";

/** Minor units (KSh × 100) to the console's KSh formatter. */
const minor = (value: number | undefined) => ksh((value ?? 0) / 100);

type Overview = {
  generatedAt: string;
  money: {
    passengerCollectionsMinor: number;
    unsettledFaresMinor: number;
    inTransitMinor: number;
    driverAvailableMinor: number;
    driverReservedMinor: number;
    driverLiabilityMinor: number;
    founderPayableMinor: number;
    commissionRevenueMinor: number;
    feeRevenueMinor: number;
    operatingExpensesMinor: number;
    distributableMinor: number;
    freeCompanyCashMinor: number;
    liquidityCoverageRatio: number | null;
  };
  payouts: {
    byStatus: Record<string, { count: number; amountMinor: number }>;
    openCount: number;
    unresolved: { id: string; reference: string; kind: string; status: string; amountMinor: number; requestedAt: string; failureReason: string | null; driver: string | null; plate: string | null }[];
  };
  settlements: { id: string; period: string; status: string; distributableMinor: number; providerFundsVerified: boolean; distributions: number }[];
  period: { period: string; commissionMinor?: number; feesMinor?: number; operatingExpensesMinor?: number; distributableMinor?: number };
  reconciliation: { ledgerBalanced: boolean; walletDriftMinor: number; walletReservedDriftMinor: number; unbalancedJournals: { id: string; reference: string }[] };
};

type Controls = {
  controls: {
    driverWalletEnabled: boolean;
    payoutsPaused: boolean;
    withdrawalMinMinor: number;
    withdrawalMaxMinor: number;
    withdrawalFeeMinor: number;
    withdrawalDailyLimitMinor: number;
    withdrawalDailyCount: number;
    settlementDay: number;
    founderShares: { name: string; shareBps: number }[];
    administrators: string[];
  };
};

type WithdrawalRow = {
  id: string;
  reference: string;
  kind: string;
  driver: string | null;
  plate: string | null;
  amountMinor: number;
  feeMinor: number;
  status: string;
  destinationMasked: string;
  requestedAt: string;
  failureReason: string | null;
  receipt: string | null;
  attemptState: string | null;
};

function OverviewTab() {
  const { data, loading, error, refresh } = useAdminData<Overview>("/api/admin/finance/overview");
  if (loading) return <p className="py-10 text-center text-sm text-muted-foreground">Loading the company books…</p>;
  if (error) return <p className="py-10 text-center text-sm text-red-700">{error}</p>;
  if (!data) return null;
  const { money, payouts, reconciliation, period } = data;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <StatCard label="Collected (net)" value={minor(money.passengerCollectionsMinor)} sub="Provider-held funds, less refunds and payouts" tone="info" />
        <StatCard label="Owed to drivers" value={minor(money.driverLiabilityMinor)} sub={`${minor(money.driverAvailableMinor)} withdrawable · ${minor(money.driverReservedMinor)} reserved`} tone="warn" />
        <StatCard label="Unsettled fares" value={minor(money.unsettledFaresMinor)} sub="Paid trips not yet completed" />
        <StatCard label="Free company cash" value={minor(money.freeCompanyCashMinor)} sub="Collections minus every liability" tone={money.freeCompanyCashMinor < 0 ? "bad" : "good"} />
        <StatCard label="Commission revenue" value={minor(money.commissionRevenueMinor)} tone="good" />
        <StatCard label="Fee revenue" value={minor(money.feeRevenueMinor)} />
        <StatCard label="Operating expenses" value={minor(money.operatingExpensesMinor)} tone="bad" />
        <StatCard label="Distributable" value={minor(money.distributableMinor)} sub="Commission + fees − expenses" tone="good" />
      </div>

      <Card>
        <CardContent className="space-y-2 p-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">Ledger & wallet reconciliation</span>
            <Badge variant="outline" className={reconciliation.ledgerBalanced && reconciliation.walletDriftMinor === 0 ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-red-200 bg-red-50 text-red-900"}>
              {reconciliation.ledgerBalanced ? "balanced" : "out of balance"}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Wallet drift {minor(reconciliation.walletDriftMinor)} · reserved drift {minor(reconciliation.walletReservedDriftMinor)} ·
            unbalanced journals {reconciliation.unbalancedJournals.length}
          </p>
          <p className="text-xs text-muted-foreground">
            Liquidity coverage {money.liquidityCoverageRatio === null ? "no driver liability" : `${money.liquidityCoverageRatio}×`} ·
            open payouts {payouts.openCount} · generated {fmtDateTime(data.generatedAt)}
          </p>
          <p className="text-xs text-muted-foreground">
            Last closed period {period.period}: commission {minor(period.commissionMinor)}, fees {minor(period.feesMinor)},
            expenses {minor(period.operatingExpensesMinor)}, distributable {minor(period.distributableMinor)}.
          </p>
          <Button size="sm" variant="outline" onClick={refresh}>Refresh</Button>
        </CardContent>
      </Card>

      <div>
        <p className="mb-2 text-sm font-semibold">Needs a human</p>
        <div className="space-y-2">
          {payouts.unresolved.length === 0 && <p className="rounded-lg border p-4 text-sm text-muted-foreground">No unresolved payouts.</p>}
          {payouts.unresolved.map((row) => (
            <Card key={row.id} className="border-amber-300">
              <CardContent className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                <div>
                  <p className="font-mono text-xs font-semibold">{row.reference}</p>
                  <p className="text-xs text-muted-foreground">{row.driver ?? "unknown driver"}{row.plate ? ` · ${row.plate}` : ""} · {row.status} · {fmtDateTime(row.requestedAt)}</p>
                  {row.failureReason && <p className="text-xs text-amber-900">{row.failureReason}</p>}
                </div>
                <p className="font-semibold">{minor(row.amountMinor)}</p>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>
    </div>
  );
}

function WithdrawalsTab() {
  const { toast } = useToast();
  const { data, loading, error, refresh } = useAdminData<{ withdrawals: WithdrawalRow[] }>("/api/admin/finance/withdrawals");
  const [busy, setBusy] = useState<string | null>(null);
  const [receipts, setReceipts] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState("");

  async function resolve(id: string, action: "succeeded" | "failed" | "submit") {
    setBusy(id);
    try {
      await api("/api/admin/finance/withdrawals", {
        body: { id, action, receipt: receipts[id], note: action === "failed" ? "Provider statement shows the transfer did not complete." : "Reconciled against the M-PESA provider statement." },
      });
      toast({ title: action === "failed" ? "Reservation released" : action === "succeeded" ? "Payout recorded" : "Payout submitted" });
      refresh();
    } catch (e) {
      toast({ title: "Could not reconcile", description: e instanceof Error ? e.message : "Request failed", variant: "destructive" });
    } finally {
      setBusy(null);
    }
  }

  const rows = (data?.withdrawals ?? []).filter((row) => !filter || row.status === filter);
  if (loading) return <p className="py-10 text-center text-sm text-muted-foreground">Loading payouts…</p>;
  if (error) return <p className="py-10 text-center text-sm text-red-700">{error}</p>;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5">
        {["", "unknown", "review_required", "processing", "submitted", "failed", "succeeded", "reversed"].map((status) => (
          <button key={status || "all"} onClick={() => setFilter(status)} className={`rounded-full border px-3 py-1 text-xs font-medium ${filter === status ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}>
            {status || "all"}
          </button>
        ))}
      </div>
      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr className="text-left text-xs uppercase text-muted-foreground">
              <th className="p-3">Reference</th>
              <th className="p-3">Driver</th>
              <th className="p-3 text-right">Amount</th>
              <th className="p-3 text-right">Fee</th>
              <th className="p-3">Status</th>
              <th className="p-3">Destination</th>
              <th className="p-3">Requested</th>
              <th className="p-3"></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className={["unknown", "review_required"].includes(row.status) ? "border-t bg-amber-50/60" : "border-t"}>
                <td className="p-3 font-mono text-xs">
                  {row.reference}
                  {row.kind === "founder" && <Badge variant="outline" className="ml-1 text-[10px]">founder</Badge>}
                  {row.receipt && <span className="block text-[10px] text-muted-foreground">{row.receipt}</span>}
                </td>
                <td className="p-3 text-xs">{row.driver ?? "—"}{row.plate && <span className="block text-muted-foreground">{row.plate}</span>}</td>
                <td className="p-3 text-right font-medium">{minor(row.amountMinor)}</td>
                <td className="p-3 text-right text-xs">{row.feeMinor ? minor(row.feeMinor) : "—"}</td>
                <td className="p-3"><Badge variant="outline">{row.status}</Badge></td>
                <td className="p-3 font-mono text-xs">{row.destinationMasked}</td>
                <td className="p-3 text-xs">{fmtDateTime(row.requestedAt)}</td>
                <td className="p-3">
                  {["unknown", "review_required", "processing"].includes(row.status) && (
                    <div className="flex flex-wrap items-center gap-1">
                      <input
                        value={receipts[row.id] ?? ""}
                        onChange={(event) => setReceipts((prev) => ({ ...prev, [row.id]: event.target.value.toUpperCase() }))}
                        placeholder="M-PESA receipt"
                        className="w-28 rounded border px-2 py-1 font-mono text-xs"
                        aria-label={`M-PESA receipt for ${row.reference}`}
                      />
                      <Button size="sm" variant="outline" disabled={busy === row.id || (receipts[row.id] ?? "").length < 8} onClick={() => resolve(row.id, "succeeded")}>Paid</Button>
                      <Button size="sm" variant="outline" disabled={busy === row.id} onClick={() => resolve(row.id, "failed")}>Release</Button>
                    </div>
                  )}
                  {row.status === "reserved" && (
                    <Button size="sm" variant="outline" disabled={busy === row.id} onClick={() => resolve(row.id, "submit")}>Submit</Button>
                  )}
                </td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={8} className="p-8 text-center text-muted-foreground">No payouts in this state.</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted-foreground">
        A timeout or an unknown result keeps the driver&apos;s reservation. Confirm the outcome on the M-PESA
        statement and record it here: only that, or the provider&apos;s own callback, can release or finalize funds.
      </p>
      <a href="/api/admin/finance/export?type=withdrawals" className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">
        <Download className="h-3.5 w-3.5" /> Export payouts (CSV)
      </a>
    </div>
  );
}

function ControlsTab() {
  const { toast } = useToast();
  const { data, loading, error, refresh } = useAdminData<Controls>("/api/admin/finance/controls");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<Record<string, number>>({});

  if (loading) return <p className="py-10 text-center text-sm text-muted-foreground">Loading controls…</p>;
  if (error) return <p className="py-10 text-center text-sm text-red-700">{error}</p>;
  if (!data) return null;
  const controls = data.controls;
  const value = (key: keyof typeof controls) => form[key] ?? (controls[key] as number);

  async function send(body: Record<string, unknown>, title: string) {
    setBusy(true);
    try {
      await api("/api/admin/finance/controls", { body });
      toast({ title });
      setForm({});
      refresh();
    } catch (e) {
      toast({ title: "Not saved", description: e instanceof Error ? e.message : "Request failed", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  const fields: { key: string; label: string; hint: string }[] = [
    { key: "withdrawalMinMinor", label: "Minimum withdrawal (KSh)", hint: "Whole shillings" },
    { key: "withdrawalMaxMinor", label: "Maximum per request (KSh)", hint: "Whole shillings" },
    { key: "withdrawalFeeMinor", label: "Payout fee (KSh)", hint: "Charged to the driver" },
    { key: "withdrawalDailyLimitMinor", label: "Daily amount limit (KSh)", hint: "Per driver, Nairobi day" },
    { key: "withdrawalDailyCount", label: "Daily request count", hint: "1–20" },
    { key: "settlementDay", label: "Monthly close day", hint: "1–28, Africa/Nairobi" },
  ];

  return (
    <div className="space-y-4">
      <Card className={controls.payoutsPaused ? "border-red-300" : ""}>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div>
            <p className="flex items-center gap-1.5 text-sm font-semibold"><ShieldAlert className="h-4 w-4 text-accent" /> Emergency payout pause</p>
            <p className="text-xs text-muted-foreground">
              {controls.payoutsPaused ? "All payouts are paused. Balances and records are unchanged." : "Payouts are running normally."}
            </p>
          </div>
          <Button
            variant={controls.payoutsPaused ? "default" : "outline"}
            disabled={busy}
            onClick={() => send({ payoutsPaused: !controls.payoutsPaused, payoutReason: controls.payoutsPaused ? "Resuming approved payouts" : "Emergency pause by finance" }, controls.payoutsPaused ? "Payouts resumed" : "Payouts paused")}
          >
            {controls.payoutsPaused ? "Resume payouts" : "Pause payouts"}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="space-y-3 p-4">
          <p className="text-sm font-semibold">Withdrawal policy</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {fields.map((field) => (
              <label key={field.key} className="text-xs font-medium text-muted-foreground">
                {field.label}
                <input
                  type="number"
                  min={0}
                  value={value(field.key as keyof typeof controls)}
                  onChange={(event) => setForm((prev) => ({ ...prev, [field.key]: Number(event.target.value) }))}
                  className="mt-1 w-full rounded border px-2 py-1.5 text-sm tabular-nums text-foreground"
                />
                <span className="mt-0.5 block font-normal">{field.hint}</span>
              </label>
            ))}
          </div>
          <Button
            disabled={busy || Object.keys(form).length === 0}
            onClick={() => {
              const body: Record<string, number> = {};
              for (const [key, value] of Object.entries(form)) {
                body[key] = key === "withdrawalDailyCount" || key === "settlementDay" ? value : value * 100;
              }
              send(body, "Withdrawal policy updated");
            }}
          >
            Save policy
          </Button>
          <p className="text-xs text-muted-foreground">Amounts are entered in whole shillings and stored as integer minor units.</p>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="space-y-2 p-4 text-sm">
          <p className="font-semibold">Founder distribution policy</p>
          <p className="text-xs text-muted-foreground">
            The 50/50 split between Mohammed and Demitrios, the retention policy and payout accounts are governed by
            versioned, second-administrator-approved rules in the Founders tab. The old configurable shares below are
            read-only history and no longer drive settlement.
          </p>
          <p className="text-xs text-muted-foreground">
            Two different listed administrators must close and approve a period. Founder payments use the approved
            beneficiary account from the Founders tab.
            Administrators: {controls.administrators.join(", ") || "none configured"}.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

type Distribution = {
  id: string;
  ownerName: string;
  shareBps: number;
  amountMinor: number;
  status: string;
  payoutPhone: string | null;
  paidAt: string | null;
};

type SettlementRow = {
  id: string;
  period: string;
  status: string;
  distributableMinor: number;
  providerFundsVerified: boolean;
  distributions: Distribution[];
};

function SettlementsTab() {
  const { toast } = useToast();
  const { data, refresh } = useAdminData<{ settlements: SettlementRow[]; approvers: string[] }>("/api/admin/finance/settlements");
  const [phones, setPhones] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<{ period: string; figures: { distributableMinor: number; companyCashMinor: number }; distributions: { name: string; amountMinor: number }[]; canDistribute: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [approver, setApprover] = useState("");

  async function run(body: Record<string, unknown>, title: string) {
    setBusy(true);
    try {
      await api("/api/admin/finance/settlements", { body });
      toast({ title });
      refresh();
    } catch (e) {
      toast({ title: "Not completed", description: e instanceof Error ? e.message : "Request failed", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  async function loadPreview() {
    try {
      const result = await api<NonNullable<typeof preview>>("/api/admin/finance/settlements?view=preview");
      setPreview(result);
    } catch (e) {
      toast({ title: "Preview failed", description: e instanceof Error ? e.message : "Request failed", variant: "destructive" });
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="space-y-2 p-4">
          <p className="flex items-center gap-1.5 text-sm font-semibold"><PiggyBank className="h-4 w-4 text-accent" /> Close the previous period</p>
          <p className="text-xs text-muted-foreground">
            Distributable profit is commission and fees minus operating expenses, payment charges, tax provisions and
            reserves, then minus the approved retention. It never includes driver earnings or unsettled passenger fares,
            and the close is refused when profit exceeds free company cash.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={loadPreview} disabled={busy}>Preview</Button>
            <Button size="sm" disabled={busy} onClick={() => run({ action: "close", providerFundsVerified: false }, "Period closed")}>Close period</Button>
          </div>
          {preview && (
            <div className="rounded-lg border bg-muted/30 p-3 text-xs">
              <p className="font-medium">{preview.period} · distributable {minor(preview.figures.distributableMinor)} · free cash {minor(preview.figures.companyCashMinor)}</p>
              {preview.distributions.map((row) => (
                <p key={row.name} className="mt-1 flex justify-between"><span>{row.name}</span><span className="tabular-nums">{minor(row.amountMinor)}</span></p>
              ))}
              {!preview.canDistribute && <p className="mt-1 text-amber-900">Nothing can be distributed for this period yet.</p>}
            </div>
          )}
        </CardContent>
      </Card>

      <div className="space-y-2">
        {(data?.settlements ?? []).map((settlement) => (
          <Card key={settlement.id}>
            <CardContent className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
              <div>
                <p className="font-medium">{settlement.period} <Badge variant="outline" className="ml-1">{settlement.status}</Badge></p>
                <p className="text-xs text-muted-foreground">
                  Distributable {minor(settlement.distributableMinor)} · {settlement.distributions.length} founder row(s) ·
                  provider funds {settlement.providerFundsVerified ? "verified" : "not verified"}
                </p>
                {settlement.distributions.map((distribution) => (
                  <div key={distribution.id} className="mt-1 flex flex-wrap items-center gap-1 text-xs">
                    <span className="min-w-40">{distribution.ownerName} · {minor(distribution.amountMinor)}</span>
                    <Badge variant="outline">{distribution.status}</Badge>
                    {distribution.status === "approved" && (
                      <>
                        <input
                          value={phones[distribution.id] ?? ""}
                          onChange={(event) => setPhones((prev) => ({ ...prev, [distribution.id]: event.target.value }))}
                          placeholder="Founder M-PESA number"
                          className="w-44 rounded border px-2 py-1 text-xs"
                          aria-label={`M-PESA number for ${distribution.ownerName}`}
                        />
                        <Button size="sm" variant="outline" disabled={busy || (phones[distribution.id] ?? "").length < 9}
                          onClick={() => run({ action: "distribute", distributionId: distribution.id, payoutPhone: phones[distribution.id] }, "Distribution submitted")}>
                          Pay
                        </Button>
                      </>
                    )}
                    {distribution.paidAt && <span className="text-muted-foreground">paid {fmtDateTime(distribution.paidAt)}</span>}
                  </div>
                ))}
              </div>
              {settlement.status === "closed" && (
                <div className="flex flex-wrap items-center gap-2">
                  <ApproverSelect
                    value={approver}
                    onChange={setApprover}
                    approvers={data?.approvers ?? []}
                    disabled={busy}
                    label="Countersigned by"
                  />
                  <Button size="sm" variant="outline" disabled={busy || approver.length < 5} onClick={() => run({ action: "approve", id: settlement.id, secondApproverEmail: approver, providerFundsVerified: true }, "Distribution approved")}>
                    Approve distribution
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        ))}
        {data && data.settlements.length === 0 && <p className="rounded-lg border p-4 text-sm text-muted-foreground">No periods closed yet.</p>}
      </div>
      <div className="flex flex-wrap gap-3 text-xs">
        <a href="/api/admin/finance/export?type=settlements" className="inline-flex items-center gap-1 font-medium text-accent hover:underline"><Download className="h-3.5 w-3.5" /> Settlements CSV</a>
        <a href="/api/admin/finance/export?type=journal" className="inline-flex items-center gap-1 font-medium text-accent hover:underline"><Download className="h-3.5 w-3.5" /> Ledger CSV</a>
        <a href="/api/admin/finance/overview?view=reconciliation" className="inline-flex items-center gap-1 font-medium text-accent hover:underline"><AlertTriangle className="h-3.5 w-3.5" /> Reconciliation JSON</a>
      </div>
    </div>
  );
}

export default function AdminFinance() {
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold tracking-tight">Finance</h1>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Driver wallets, payouts, company revenue and monthly settlement. Balances come from the
          double-entry ledger; nothing here can type a balance into existence.
        </p>
      </div>
      <Tabs defaultValue="overview">
        <TabsList className="flex w-full flex-wrap gap-1 sm:w-fit">
          <TabsTrigger value="overview" className="gap-1.5"><Wallet className="h-4 w-4" /> Overview</TabsTrigger>
          <TabsTrigger value="payouts" className="gap-1.5"><AlertTriangle className="h-4 w-4" /> Payouts</TabsTrigger>
          <TabsTrigger value="controls" className="gap-1.5"><ShieldAlert className="h-4 w-4" /> Controls</TabsTrigger>
          <TabsTrigger value="settlements" className="gap-1.5"><PiggyBank className="h-4 w-4" /> Settlements</TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className="mt-4"><OverviewTab /></TabsContent>
        <TabsContent value="payouts" className="mt-4"><WithdrawalsTab /></TabsContent>
        <TabsContent value="controls" className="mt-4"><ControlsTab /></TabsContent>
        <TabsContent value="settlements" className="mt-4"><SettlementsTab /></TabsContent>
      </Tabs>
    </div>
  );
}
