'use client';

import { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import {
  CircleDollarSign,
  Clock,
  Loader2,
  RotateCcw,
  Save,
  Shield,
  SlidersHorizontal,
  Users,
} from 'lucide-react';

/**
 * Admin pricing console — edit the canonical AppSettings row.
 *
 * Server fares are computed from DB state at booking time, so a saved change
 * takes effect immediately for new bookings; existing confirmed bookings are
 * untouched. The fleet's per-vehicle base fare is synced by the server when
 * baseFareStage changes.
 */

type PricingSettings = {
  securityBufferMin: number;
  ticketingBufferMin: number;
  checkInBufferMin: number;
  minFillThreshold: number;
  lockCutoffMin: number;
  nudgeDiscountPct: number;
  nudgeWindowMin: number;
  baseFareStage: number;
  offStageSurchargePerKm: number;
  offStageMaxRadiusKm: number;
  charterMultiplier: number;
};

type FieldKey = keyof PricingSettings;

type FieldDef = {
  key: FieldKey;
  label: string;
  hint: string;
  group: 'fare' | 'nudge' | 'policy' | 'buffers';
  min: number;
  max: number;
  step: number;
};

const FIELDS: FieldDef[] = [
  {
    key: 'baseFareStage',
    label: 'Base fare (KSh / seat)',
    hint: 'Stage pickup, pooled, per seat. Synced to all vehicles on save.',
    group: 'fare',
    min: 50,
    max: 5000,
    step: 10,
  },
  {
    key: 'offStageSurchargePerKm',
    label: 'Off-stage surcharge (KSh / km)',
    hint: 'Added per km beyond the stage, within the max radius.',
    group: 'fare',
    min: 0,
    max: 500,
    step: 10,
  },
  {
    key: 'offStageMaxRadiusKm',
    label: 'Max off-stage radius (km)',
    hint: 'Pickups beyond this radius are refused — passenger must meet at the stage.',
    group: 'fare',
    min: 0,
    max: 10,
    step: 1,
  },
  {
    key: 'charterMultiplier',
    label: 'Charter multiplier (×)',
    hint: 'Whole-vehicle booking premium on top of all seats.',
    group: 'fare',
    min: 1,
    max: 3,
    step: 0.05,
  },
  {
    key: 'nudgeDiscountPct',
    label: 'Nudge discount (%)',
    hint: 'Late-fill discount inside the nudge window (pooled only).',
    group: 'nudge',
    min: 0,
    max: 80,
    step: 1,
  },
  {
    key: 'nudgeWindowMin',
    label: 'Nudge window (min before leave)',
    hint: 'How late before departure the discount can trigger.',
    group: 'nudge',
    min: 5,
    max: 240,
    step: 5,
  },
  {
    key: 'minFillThreshold',
    label: 'Min fill threshold (0–1)',
    hint: 'Fraction of seats that must be sold before lock-in.',
    group: 'policy',
    min: 0.1,
    max: 1,
    step: 0.05,
  },
  {
    key: 'lockCutoffMin',
    label: 'Lock cutoff (min before leave)',
    hint: 'Bookings lock this close to departure once threshold fill is met.',
    group: 'policy',
    min: 0,
    max: 180,
    step: 5,
  },
  {
    key: 'securityBufferMin',
    label: 'Security buffer (min)',
    hint: 'Security gate buffer before departure.',
    group: 'buffers',
    min: 0,
    max: 120,
    step: 1,
  },
  {
    key: 'ticketingBufferMin',
    label: 'Ticketing buffer (min)',
    hint: 'Time reserved for ticketing before departure.',
    group: 'buffers',
    min: 0,
    max: 120,
    step: 1,
  },
  {
    key: 'checkInBufferMin',
    label: 'Check-in buffer (min)',
    hint: 'Time reserved for check-in before departure.',
    group: 'buffers',
    min: 0,
    max: 120,
    step: 1,
  },
];

const GROUPS: { id: FieldDef['group']; title: string; icon: React.ReactNode }[] = [
  { id: 'fare', title: 'Fares', icon: <CircleDollarSign className="w-4 h-4" /> },
  { id: 'nudge', title: 'Late-fill nudge', icon: <Users className="w-4 h-4" /> },
  { id: 'policy', title: 'Fill & locking', icon: <SlidersHorizontal className="w-4 h-4" /> },
  { id: 'buffers', title: 'Schedule buffers', icon: <Clock className="w-4 h-4" /> },
];

function draftFrom(s: PricingSettings): Record<FieldKey, string> {
  return Object.fromEntries(
    Object.entries(s).map(([k, v]) => [k, String(v)]),
  ) as Record<FieldKey, string>;
}

export function PricingConsole() {
  const [settings, setSettings] = useState<PricingSettings | null>(null);
  const [draft, setDraft] = useState<Record<FieldKey, string> | null>(null);
  const [fleet, setFleet] = useState<{ vehicles: number; min: number | null; max: number | null } | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { toast } = useToast();

  const applyServerState = useCallback((s: PricingSettings) => {
    setSettings(s);
    setDraft(draftFrom(s));
  }, []);

  /** Fetch settings without touching the spinner — safe to call from an effect. */
  const doFetch = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/pricing');
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      applyServerState(body.settings);
      setFleet(body.fleetBaseFare);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load pricing settings');
    } finally {
      setLoading(false);
    }
  }, [applyServerState]);

  /** Manual reload (Retry button) — resets the spinner first. */
  const load = useCallback(async () => {
    setLoading(true);
    await doFetch();
  }, [doFetch]);

  // Initial mount fetch, deferred to the next tick so no state is set
  // synchronously during the effect body.
  useEffect(() => {
    const t = setTimeout(() => void doFetch(), 0);
    return () => clearTimeout(t);
  }, [doFetch]);

  const changedKeys: FieldKey[] =
    settings && draft
      ? (Object.keys(draft) as FieldKey[]).filter(
          k => Number(draft[k]) !== settings[k],
        )
      : [];

  async function save() {
    if (!settings || !draft || changedKeys.length === 0) return;
    setSaving(true);
    try {
      const payload = Object.fromEntries(changedKeys.map(k => [k, Number(draft[k])]));
      const res = await fetch('/api/admin/pricing', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      applyServerState(body.settings);
      toast({
        title: 'Pricing updated',
        description:
          body.fleetBaseFareSynced > 0
            ? `Saved. ${body.fleetBaseFareSynced} vehicles re-priced to the new base fare.`
            : 'Saved. New bookings use the new settings immediately.',
      });
    } catch (err) {
      toast({
        title: 'Save failed',
        description: err instanceof Error ? err.message : 'Unknown error',
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3">
      <Card className="border-primary/20 bg-primary/5">
        <CardContent className="p-3 flex items-start gap-2">
          <Shield className="w-4 h-4 text-primary shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium">Pricing &amp; policy console</div>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              These values are the server&apos;s pricing authority for new bookings — clients
              cannot pay a different amount. Every save is audit-logged with the previous values.
            </p>
            {fleet && (
              <div className="mt-2 text-[11px] text-muted-foreground">
                Fleet base fare: {fleet.vehicles} vehicles
                {fleet.min !== null && fleet.max !== null && (
                  <> · charging KSh {fleet.min}{fleet.min !== fleet.max ? `–${fleet.max}` : ''}</>
                )}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {loading ? (
        <Card>
          <CardContent className="py-6 flex items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="w-4 h-4 animate-spin" /> Loading pricing settings…
          </CardContent>
        </Card>
      ) : error ? (
        <Card className="border-destructive/30 bg-destructive/5">
          <CardContent className="p-3 text-sm text-destructive flex items-center gap-2">
            <Shield className="w-4 h-4" /> {error}
            <Button size="sm" variant="outline" className="ml-auto h-7" onClick={() => void load()}>
              Retry
            </Button>
          </CardContent>
        </Card>
      ) : (
        settings &&
        draft && (
          <>
            {GROUPS.map(group => {
              const fields = FIELDS.filter(f => f.group === group.id);
              if (fields.length === 0) return null;
              return (
                <Card key={group.id}>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm flex items-center gap-1.5">
                      {group.icon} {group.title}
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="pt-0 space-y-2">
                    {fields.map(f => (
                      <div key={f.key} className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-xs font-medium">{f.label}</div>
                          <div className="text-[10px] text-muted-foreground">{f.hint}</div>
                        </div>
                        <Input
                          type="number"
                          inputMode="decimal"
                          className="h-8 w-24 text-xs tabular-nums text-right shrink-0"
                          value={draft[f.key] ?? ''}
                          min={f.min}
                          max={f.max}
                          step={f.step}
                          onChange={e =>
                            setDraft(d => (d ? { ...d, [f.key]: e.target.value } : d))
                          }
                        />
                      </div>
                    ))}
                  </CardContent>
                </Card>
              );
            })}

            <div className="flex items-center gap-2 sticky bottom-0 bg-background/90 backdrop-blur py-2 -mx-1 px-1 rounded-lg">
              {changedKeys.length > 0 && (
                <Badge variant="secondary" className="text-[10px] shrink-0">
                  {changedKeys.length} change{changedKeys.length !== 1 ? 's' : ''}
                </Badge>
              )}
              <Button
                size="sm"
                className="flex-1 h-9"
                disabled={saving || changedKeys.length === 0}
                onClick={() => void save()}
              >
                {saving ? (
                  <Loader2 className="w-4 h-4 animate-spin mr-1" />
                ) : (
                  <Save className="w-4 h-4 mr-1" />
                )}
                {saving ? 'Saving…' : 'Save & apply'}
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-9"
                disabled={saving || changedKeys.length === 0}
                onClick={() => applyServerState(settings)}
              >
                <RotateCcw className="w-4 h-4 mr-1" /> Discard
              </Button>
            </div>
          </>
        )
      )}
    </div>
  );
}
