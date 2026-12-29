"use client";

import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { useAdminData } from "@/components/admin/use-admin-data";
import { api } from "@/lib/client";
import {
  calculateCityRideFareKm,
  formatKshMinor,
  summariseCityRideBatch,
  validateCityRideTariff,
  type CityRideTariff,
} from "@/lib/city-ride-pricing";
import { AlertTriangle, Calculator, CheckCircle2, Layers, Lock, RefreshCw } from "lucide-react";

type Rule = {
  id: string;
  version: number;
  status: string;
  active: boolean;
  parameters: CityRideTariff;
  parametersJson: string;
  createdBy: string;
  approvedBy: string | null;
  approvedAt: string | null;
  activatedBy: string | null;
  activatedAt: string | null;
  note: string | null;
  createdAt: string;
};

type ServiceRow = {
  key: string;
  name: string;
  description: string;
  rolloutPhase: number;
  implemented: boolean;
  enabled: boolean;
  approvalStatus: string;
  regions: string[];
};

type PricingData = {
  rules: Rule[];
  activeRule: { id: string; version: number } | null;
  pilot: CityRideTariff;
  catalogue: ServiceRow[];
  preview: {
    source: string;
    tariff: CityRideTariff;
    fareTable: {
      distanceKm: number;
      distanceChargeMinor: number;
      minimumApplied: boolean;
      driverFareMinor: number;
      accessFeeBeforeRoundingMinor: number;
      accessFeeMinor: number;
      totalMinor: number;
    }[];
  };
};

type FormState = {
  perKmKsh: string;
  minFareKsh: string;
  accessFeePercent: string;
  minAccessFeeKsh: string;
  roundingKsh: string;
};

function formFromTariff(tariff: CityRideTariff): FormState {
  return {
    perKmKsh: String(tariff.perKmRateMinor / 100),
    minFareKsh: String(tariff.minimumDriverFareMinor / 100),
    accessFeePercent: String(tariff.accessFeeBps / 100),
    minAccessFeeKsh: String(tariff.minimumAccessFeeMinor / 100),
    roundingKsh: String(tariff.roundingIncrementMinor / 100),
  };
}

function tariffFromForm(form: FormState): CityRideTariff {
  const money = (value: string) => {
    if (!/^\d+(\.\d{1,2})?$/.test(value.trim())) throw new RangeError("Enter a non-negative amount with up to 2 decimals.");
    const [whole, fraction = ""] = value.trim().split(".");
    const minor = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
    if (!Number.isSafeInteger(minor)) throw new RangeError("Amount is too large.");
    return minor;
  };
  const percent = form.accessFeePercent.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(percent)) throw new RangeError("Access fee percentage is invalid.");
  const [whole, fraction = ""] = percent.split(".");
  const bps = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return validateCityRideTariff({
    perKmRateMinor: money(form.perKmKsh),
    minimumDriverFareMinor: money(form.minFareKsh),
    accessFeeBps: bps,
    minimumAccessFeeMinor: money(form.minAccessFeeKsh),
    roundingIncrementMinor: money(form.roundingKsh),
  });
}

const PREVIEW_DISTANCES_KM = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 25, 30];

export default function AdminPricing() {
  const { toast } = useToast();
  const { data, loading, error, refresh } = useAdminData<PricingData>("/api/admin/pricing");
  const [form, setForm] = useState<FormState | null>(null);
  const [busy, setBusy] = useState(false);

  const draftParams = useMemo(() => {
    if (!data) return null;
    if (form) {
      try { return tariffFromForm(form); } catch { return null; }
    }
    return (data.rules[0]?.parameters ?? data.pilot) as CityRideTariff;
  }, [data, form]);

  if (loading) return <p className="py-10 text-center text-sm text-muted-foreground">Loading pricing…</p>;
  if (error) return <p className="py-10 text-center text-sm text-red-700">{error}</p>;
  if (!data) return null;

  const displayedForm = form ?? formFromTariff((data.rules[0]?.parameters ?? data.pilot) as CityRideTariff);
  const previewTariff = draftParams ?? data.pilot;

  let previewQuote: ReturnType<typeof calculateCityRideFareKm> | null = null;
  let previewSample: ReturnType<typeof summariseCityRideBatch> | null = null;
  try {
    previewQuote = calculateCityRideFareKm(previewTariff, 7);
    previewSample = summariseCityRideBatch(previewQuote, 100);
  } catch {
    previewQuote = null;
  }

  async function run(body: Record<string, unknown>, successTitle: string) {
    setBusy(true);
    try {
      await api("/api/admin/pricing", { body });
      toast({ title: successTitle });
      refresh();
    } catch (e) {
      toast({ title: "Not saved", description: e instanceof Error ? e.message : "Request failed", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  async function serviceAction(key: string, action: "approve" | "enable" | "disable") {
    setBusy(true);
    try {
      await api("/api/admin/services", { body: { key, action } });
      toast({ title: action === "approve" ? "Service approved" : action === "enable" ? "Service enabled" : "Service disabled" });
      refresh();
    } catch (e) {
      toast({ title: "Catalogue not changed", description: e instanceof Error ? e.message : "Request failed", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  function setField(key: keyof FormState, value: string) {
    setForm({ ...displayedForm, [key]: value });
  }

  async function saveDraft() {
    let parameters: CityRideTariff;
    try {
      parameters = tariffFromForm(displayedForm);
    } catch (e) {
      toast({ title: "Check the tariff values", description: e instanceof Error ? e.message : "Invalid values", variant: "destructive" });
      return;
    }
    await run({ action: "create_draft", parameters, note: "Draft created in admin pricing console" }, "New draft version saved — still disabled");
    setForm(null);
  }

  const activeRule = data.rules.find((rule) => rule.active) ?? null;

  return (
    <div className="space-y-5 pt-2 sm:pt-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-accent">Pricing & services</p>
          <h1 className="mt-1.5 text-2xl font-bold tracking-tight sm:text-3xl">City Ride tariff and catalogue</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Versioned pilot tariffs from the co-founder spreadsheet. Draft versions stay disabled until a finance
            reviewer approves and activates them. SGR and airport pricing keep their own existing rules.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={refresh}><RefreshCw className="h-3.5 w-3.5" /> Refresh</Button>
      </div>

      {!activeRule && (
        <Card className="border-amber-300 bg-amber-50/60">
          <CardContent className="flex items-start gap-2 p-3 text-sm text-amber-950">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-semibold">No live City Ride tariff</p>
              <p className="text-xs">Public quotes are closed. Approve and activate an approved version when the pilot is ready.</p>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base"><Calculator className="h-4 w-4 text-primary" /> Five configurable parameters</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-xs font-medium text-muted-foreground">
                Per-km rate (KSh)
                <input type="number" min={0} step="0.01" value={displayedForm.perKmKsh} onChange={(e) => setField("perKmKsh", e.target.value)} className="mt-1 w-full rounded border px-2 py-1.5 text-sm tabular-nums text-foreground" />
              </label>
              <label className="text-xs font-medium text-muted-foreground">
                Minimum driver fare (KSh)
                <input type="number" min={0} step="0.01" value={displayedForm.minFareKsh} onChange={(e) => setField("minFareKsh", e.target.value)} className="mt-1 w-full rounded border px-2 py-1.5 text-sm tabular-nums text-foreground" />
              </label>
              <label className="text-xs font-medium text-muted-foreground">
                Access fee (% of driver fare)
                <input type="number" min={0} max={100} step="0.01" value={displayedForm.accessFeePercent} onChange={(e) => setField("accessFeePercent", e.target.value)} className="mt-1 w-full rounded border px-2 py-1.5 text-sm tabular-nums text-foreground" />
              </label>
              <label className="text-xs font-medium text-muted-foreground">
                Minimum access fee (KSh)
                <input type="number" min={0} step="0.01" value={displayedForm.minAccessFeeKsh} onChange={(e) => setField("minAccessFeeKsh", e.target.value)} className="mt-1 w-full rounded border px-2 py-1.5 text-sm tabular-nums text-foreground" />
              </label>
              <label className="text-xs font-medium text-muted-foreground sm:col-span-2">
                Round access fee up to nearest (KSh) — enter 0 for no rounding
                <input type="number" min={0} step="0.01" value={displayedForm.roundingKsh} onChange={(e) => setField("roundingKsh", e.target.value)} className="mt-1 w-full rounded border px-2 py-1.5 text-sm tabular-nums text-foreground" />
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" disabled={busy} onClick={saveDraft}>Save as new draft version</Button>
              {form && <Button size="sm" variant="outline" disabled={busy} onClick={() => setForm(null)}>Reset to latest version</Button>}
            </div>
            <p className="text-xs text-muted-foreground">
              Every save creates a new version. Drafts never price public quotes. Driver fare is never reduced by the access fee:
              passenger total = driver fare + access fee.
            </p>
            <div className="rounded-lg border bg-muted/30 p-3 text-xs">
              <p className="font-semibold text-foreground">Illustration: 100 rides of 7 km</p>
              {previewSample ? (
                <>
                  <p className="mt-1">Collected: <span className="font-semibold">{formatKshMinor(previewSample.collectedMinor)}</span> · Owed to drivers: <span className="font-semibold">{formatKshMinor(previewSample.driverPayableMinor)}</span> · Gross Mireli access fees: <span className="font-semibold">{formatKshMinor(previewSample.grossAccessFeeRevenueMinor)}</span></p>
                  <p className="mt-1 text-muted-foreground">Gross access-fee revenue is not net profit. Actual profit comes after expenses, refunds, payment fees and reconciliation.</p>
                </>
              ) : (
                <p className="mt-1 text-red-700">Enter valid tariff values to preview the sample.</p>
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base"><Layers className="h-4 w-4 text-primary" /> Versions</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {data.rules.map((rule) => (
              <div key={rule.id} className={`rounded-lg border p-3 text-xs ${rule.active ? "border-emerald-300 bg-emerald-50/60" : ""}`}>
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <span className="font-semibold">Version {rule.version}</span>
                  <span className="flex gap-1">
                    <Badge variant="outline">{rule.status}</Badge>
                    {rule.active && <Badge variant="outline" className="border-emerald-300 bg-emerald-100 text-emerald-900">LIVE</Badge>}
                  </span>
                </div>
                <p className="mt-1 text-muted-foreground">
                  {formatKshMinor(rule.parameters.perKmRateMinor)}/km · min {formatKshMinor(rule.parameters.minimumDriverFareMinor)} · {(rule.parameters.accessFeeBps / 100).toFixed(2)}% fee · min fee {formatKshMinor(rule.parameters.minimumAccessFeeMinor)} · round {rule.parameters.roundingIncrementMinor ? formatKshMinor(rule.parameters.roundingIncrementMinor) : "none"}
                </p>
                <p className="mt-1 text-muted-foreground">
                  Created by {rule.createdBy}{rule.approvedBy ? ` · approved by ${rule.approvedBy}` : ""}{rule.activatedBy ? ` · activated by ${rule.activatedBy}` : ""}
                </p>
                <div className="mt-2 flex flex-wrap gap-1">
                  {rule.status === "draft" && (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => run({ action: "approve", ruleId: rule.id }, `Version ${rule.version} approved — still not live`)}>
                      <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                    </Button>
                  )}
                  {rule.status === "approved" && !rule.active && (
                    <Button size="sm" disabled={busy} onClick={() => run({ action: "activate", ruleId: rule.id }, `Version ${rule.version} is now live for new quotes`)}>
                      Activate
                    </Button>
                  )}
                  {rule.active && (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => run({ action: "disable", ruleId: rule.id }, `Version ${rule.version} disabled`)}>
                      <Lock className="h-3.5 w-3.5" /> Disable
                    </Button>
                  )}
                  {rule.status !== "retired" && (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => run({ action: "retire", ruleId: rule.id }, `Version ${rule.version} retired`)}>
                      Retire
                    </Button>
                  )}
                </div>
              </div>
            ))}
            {data.rules.length === 0 && <p className="text-sm text-muted-foreground">No City Ride tariffs yet.</p>}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Fare table preview <span className="text-xs font-normal text-muted-foreground">(from the values in the editor — not a live tariff unless activated)</span></CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="bg-muted/50 text-left text-xs uppercase text-muted-foreground">
              <tr>
                <th className="p-2">Distance (km)</th>
                <th className="p-2 text-right">Distance charge</th>
                <th className="p-2">Minimum used?</th>
                <th className="p-2 text-right">Driver fare</th>
                <th className="p-2 text-right">Access fee before rounding</th>
                <th className="p-2 text-right">Access fee (Mireli keeps)</th>
                <th className="p-2 text-right">Customer pays</th>
              </tr>
            </thead>
            <tbody>
              {PREVIEW_DISTANCES_KM.map((km) => {
                let row: ReturnType<typeof calculateCityRideFareKm> | null = null;
                try { row = calculateCityRideFareKm(previewTariff, km); } catch { row = null; }
                return (
                  <tr key={km} className="border-t">
                    <td className="p-2 font-medium">{km}</td>
                    <td className="p-2 text-right tabular-nums">{row ? formatKshMinor(row.distanceChargeMinor) : "—"}</td>
                    <td className="p-2">{row ? (row.minimumApplied ? "Yes" : "No") : "—"}</td>
                    <td className="p-2 text-right tabular-nums">{row ? formatKshMinor(row.driverFareMinor) : "—"}</td>
                    <td className="p-2 text-right tabular-nums">{row ? formatKshMinor(row.accessFeeBeforeRoundingMinor) : "—"}</td>
                    <td className="p-2 text-right tabular-nums">{row ? formatKshMinor(row.accessFeeMinor) : "—"}</td>
                    <td className="p-2 text-right font-semibold tabular-nums">{row ? formatKshMinor(row.totalMinor) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Shared service catalogue</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <p className="text-xs text-muted-foreground">
            A service is visible to public customers only when it is built, approved and enabled. Unbuilt services stay
            disabled and cannot be approved or enabled here.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="bg-muted/50 text-left text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="p-2">Service</th>
                  <th className="p-2">Phase</th>
                  <th className="p-2">Built?</th>
                  <th className="p-2">Approval</th>
                  <th className="p-2">Public</th>
                  <th className="p-2">Regions</th>
                  <th className="p-2"></th>
                </tr>
              </thead>
              <tbody>
                {data.catalogue.map((service) => (
                  <tr key={service.key} className="border-t">
                    <td className="p-2">
                      <p className="font-medium">{service.name}</p>
                      <p className="text-xs text-muted-foreground">{service.description}</p>
                    </td>
                    <td className="p-2 text-xs">{service.rolloutPhase}</td>
                    <td className="p-2 text-xs">{service.implemented ? "Yes" : "No"}</td>
                    <td className="p-2"><Badge variant="outline">{service.approvalStatus}</Badge></td>
                    <td className="p-2 text-xs">{service.enabled && service.approvalStatus === "approved" && service.implemented ? "Open" : "Disabled"}</td>
                    <td className="p-2 text-xs text-muted-foreground">{service.regions.join(", ") || "—"}</td>
                    <td className="p-2">
                      {service.implemented ? (
                        <div className="flex flex-wrap gap-1">
                          {service.approvalStatus === "draft" && (
                            <Button size="sm" variant="outline" disabled={busy} onClick={() => serviceAction(service.key, "approve")}>Approve</Button>
                          )}
                          {service.approvalStatus === "approved" && !service.enabled && (
                            <Button size="sm" disabled={busy} onClick={() => serviceAction(service.key, "enable")}>Enable</Button>
                          )}
                          {service.enabled && (
                            <Button size="sm" variant="outline" disabled={busy} onClick={() => serviceAction(service.key, "disable")}>Disable</Button>
                          )}
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">Not built — stays disabled</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
