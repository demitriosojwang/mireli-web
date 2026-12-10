'use client';

import { useEffect, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import {
  ShieldAlert,
  Share2,
  Radio,
  AlertTriangle,
  MapPin,
  Loader2,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import type { Cab, Booking, Train, Stage } from '@/lib/feeder/types';

/** Emergency kinds the server accepts, in display order. */
const SOS_KINDS = [
  { value: 'sos', label: 'Danger', hint: 'Immediate threat to you or others' },
  { value: 'accident', label: 'Accident', hint: 'Crash or collision' },
  { value: 'harassment', label: 'Harassment', hint: 'Driver or passenger misconduct' },
  { value: 'other', label: 'Other', hint: 'Anything else that needs dispatch' },
] as const;

/**
 * Standalone passenger SOS control: a compact status row + button that opens
 * the confirmation dialog and files a SafetyEvent via POST /api/safety/sos.
 * Works with or without an active booking (plate resolution is server-side).
 */
export function PassengerSosButton({ bookingId }: { bookingId?: string | null }) {
  const [sosOpen, setSosOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [kind, setKind] = useState<(typeof SOS_KINDS)[number]['value']>('sos');
  const [note, setNote] = useState('');
  // The real server-issued SafetyEvent id, shown after a successful broadcast.
  const [incidentId, setIncidentId] = useState<string | null>(null);
  const [existingId, setExistingId] = useState<string | null>(null);
  const { toast } = useToast();

  async function handleTriggerSOS() {
    setSending(true);
    let lat: number | undefined;
    let lng: number | undefined;
    try {
      const pos = await new Promise<GeolocationPosition>((resolve, reject) => {
        if (!('geolocation' in navigator)) return reject(new Error('no geo'));
        navigator.geolocation.getCurrentPosition(resolve, reject, { timeout: 4000, maximumAge: 15000 });
      });
      lat = pos.coords.latitude;
      lng = pos.coords.longitude;
    } catch {
      /* position unavailable — report without it; dispatch still gets the event */
    }
    try {
      const res = await fetch('/api/safety/sos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookingId: bookingId ?? null, kind, note: note.trim() || undefined, lat, lng }),
      });
      const data = (await res.json().catch(() => ({}))) as { eventId?: string; existingEventId?: string; error?: string };
      if (res.ok && data.eventId) {
        setIncidentId(data.eventId);
        setExistingId(null);
        toast({
          title: '🚨 SOS dispatched to dispatch room',
          description: 'Your position and vehicle are on the dispatch board. Help is being routed.',
          variant: 'destructive',
        });
      } else if (res.status === 429 && data.existingEventId) {
        // Duplicate tap while an event is already open — surface the live one.
        setExistingId(data.existingEventId);
        toast({
          title: 'Emergency already open',
          description: 'Dispatch already has your active event. Use the hotline to add details.',
          variant: 'destructive',
        });
      } else {
        toast({
          title: 'Could not file the SOS',
          description: data.error ?? 'Try again, or call 999/112 directly.',
          variant: 'destructive',
        });
      }
    } catch {
      toast({
        title: 'Network unavailable',
        description: 'SOS not delivered — call 999 / 112 directly.',
        variant: 'destructive',
      });
    } finally {
      setSending(false);
    }
  }

  const broadcastActive = incidentId !== null || existingId !== null;

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-muted-foreground flex items-center gap-1">
          <ShieldAlert className="w-3.5 h-3.5 text-muted-foreground" />
          Safety suite active
        </span>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setSosOpen(true)}
          className={cn(
            'h-7 text-[11px] px-2.5 gap-1 border-red-500/40 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40',
            broadcastActive && 'bg-red-600 text-white animate-pulse border-red-600 hover:bg-red-700',
          )}
        >
          <ShieldAlert className="w-3 h-3" />
          <span>{broadcastActive ? 'SOS ACTIVE' : 'Emergency SOS'}</span>
        </Button>
      </div>

      {/* SOS Modal — confirm first, then broadcast */}
      <Dialog open={sosOpen} onOpenChange={setSosOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-destructive/15 flex items-center justify-center">
                <ShieldAlert className="w-5 h-5 text-destructive" />
              </div>
              <div>
                <DialogTitle className="text-base font-bold text-destructive">
                  Emergency SOS
                </DialogTitle>
                <DialogDescription className="text-xs">
                  Files a safety event with the dispatch room, your live GPS position
                  {bookingId ? ', and the plate of your booked vehicle' : ''}.
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>

          {!broadcastActive ? (
            <div className="space-y-3 pt-2">
              <div className="p-3 rounded-xl bg-destructive/10 border border-destructive/20 text-xs space-y-1">
                <div className="font-bold flex items-center gap-1.5 text-destructive">
                  <AlertTriangle className="w-4 h-4" />
                  Use only in immediate danger or distress
                </div>
                <p className="text-[11px] text-muted-foreground leading-relaxed">
                  Dispatch sees the event, your GPS snapshot
                  {bookingId ? ' and your vehicle plate' : ''} immediately. For life-threatening
                  emergencies also call <span className="font-mono font-semibold">999 / 112</span>.
                </p>
              </div>

              {/* What kind of emergency? */}
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">What is happening?</Label>
                <div className="grid grid-cols-2 gap-1.5">
                  {SOS_KINDS.map(k => (
                    <button
                      key={k.value}
                      type="button"
                      onClick={() => setKind(k.value)}
                      title={k.hint}
                      className={cn(
                        'text-left p-2 rounded-lg border text-xs transition-all ios-btn',
                        kind === k.value
                          ? 'bg-destructive text-white border-destructive shadow-sm'
                          : 'bg-card hover:bg-black/[0.02] dark:hover:bg-white/[0.02] border-border',
                      )}
                    >
                      <div className="font-semibold">{k.label}</div>
                      <div className={cn('text-[10px] mt-0.5 leading-tight', kind === k.value ? 'text-white/80' : 'text-muted-foreground')}>
                        {k.hint}
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Optional detail for dispatch */}
              <div className="space-y-1.5">
                <Label htmlFor="sos-note" className="text-xs text-muted-foreground">
                  Details for dispatch <span className="font-normal">(optional)</span>
                </Label>
                <Input
                  id="sos-note"
                  value={note}
                  onChange={e => setNote(e.target.value)}
                  maxLength={200}
                  placeholder="e.g. driver refused to stop,Plate KDA…,landmark nearby"
                  className="h-9 text-xs"
                />
              </div>

              <Button
                variant="destructive"
                size="lg"
                onClick={() => void handleTriggerSOS()}
                disabled={sending}
                className="w-full h-11 text-xs font-bold gap-2 shadow-lg shadow-red-500/25"
              >
                {sending ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" /> BROADCASTING…
                  </>
                ) : (
                  <>
                    <Radio className="w-4 h-4 animate-ping" />
                    CONFIRM &amp; BROADCAST EMERGENCY SOS
                  </>
                )}
              </Button>

              <div className="p-2.5 rounded-lg border bg-secondary/30 text-xs space-y-1.5">
                <div className="flex justify-between text-[11px]">
                  <span className="text-muted-foreground">Emergency hotline:</span>
                  <span className="font-medium font-mono">999 / 112</span>
                </div>
                <div className="flex justify-between text-[11px]">
                  <span className="text-muted-foreground">Nearest bases:</span>
                  <span className="font-medium">Likoni / Changamwe Police</span>
                </div>
              </div>
            </div>
          ) : (
            <div className="p-4 rounded-xl bg-destructive/10 border border-destructive text-center space-y-2">
              <div className="w-10 h-10 rounded-full bg-destructive text-white flex items-center justify-center mx-auto animate-bounce">
                <Radio className="w-5 h-5" />
              </div>
              <h4 className="font-bold text-sm text-destructive">EMERGENCY BROADCAST ACTIVE</h4>
              <p className="text-xs text-muted-foreground">
                Incident ID:{' '}
                <span className="font-mono font-bold text-foreground">{incidentId ?? existingId}</span>
                <br />
                Dispatch has your live position. Stay in a safe place — the control room is
                responding and will call your number.
              </p>
              <div className="pt-2">
                <Button variant="outline" size="sm" onClick={() => setSosOpen(false)} className="text-xs h-8">
                  Close (alert stays active)
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

interface PassengerSafetySuiteProps {
  cab?: Cab | null;
  booking?: Booking | null;
  train?: Train | null;
  stage?: Stage | null;
}

/**
 * Full in-trip safety suite for passengers with an active booking:
 * WhatsApp trip sharing + the emergency SOS control.
 */
export function PassengerSafetySuite({ cab, booking, train, stage }: PassengerSafetySuiteProps) {
  // Real Share-My-Trip token, minted from the server for this booking's cab
  const [shareToken, setShareToken] = useState<string | null>(null);
  const { toast } = useToast();

  const cabId = cab?.id ?? null;

  // Mint the share token once per cab. setState happens in the promise chain,
  // not synchronously in the effect body.
  useEffect(() => {
    if (!cabId || typeof window === 'undefined') return;
    let alive = true;
    void fetch(`/api/trips/${cabId}/share`, { method: 'POST' })
      .then(res => (res.ok ? res.json() : null))
      .then((data: { shareToken?: string } | null) => {
        if (alive && data?.shareToken) setShareToken(data.shareToken);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [cabId]);

  const plateNumber = cab?.plateNumber ?? null;
  const stageName = stage?.name ?? null;
  const destination = cab?.direction === 'outbound' ? stageName ?? 'your stage' : 'Mombasa Terminus';
  const trainTime = train?.time ?? null;

  // Tokenized, genuinely viewable live link — falls back to the plain trip id
  const shareUrl = cabId
    ? `${typeof window !== 'undefined' ? window.location.origin : 'https://mireli.co.ke'}/trip/${cabId}${shareToken ? `?token=${shareToken}` : ''}`
    : null;

  // Pre-formatted WhatsApp message — only meaningful with a real cab
  const shareMessage =
    shareUrl && plateNumber
      ? `Hey! I'm on Mireli shuttle ${plateNumber} heading to ${destination}${trainTime ? ` for the ${trainTime} train` : ''}. Track my ride live: ${shareUrl}`
      : null;

  async function handleShareWhatsApp() {
    if (!shareMessage) return;
    // 1. Try mobile Web Share API first
    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({
          title: 'Mireli SGR Shuttle Live Tracking',
          text: shareMessage,
          url: shareUrl ?? undefined,
        });
        return;
      } catch {
        // user dismissed or share failed — fall through to WhatsApp
      }
    }

    // 2. Open WhatsApp Web / App
    const whatsappUrl = `https://api.whatsapp.com/send?text=${encodeURIComponent(shareMessage)}`;
    window.open(whatsappUrl, '_blank');

    // 3. Copy to clipboard
    try {
      await navigator.clipboard.writeText(shareMessage);
      toast({
        title: 'WhatsApp message ready',
        description: 'Tracking message copied to clipboard & WhatsApp opened!',
      });
    } catch {
      /* clipboard denied — WhatsApp window already opened */
    }
  }

  return (
    <div className="space-y-2 pt-1">
      {/* 1-Tap WhatsApp "Share My Trip" — only with a real assigned cab */}
      {shareMessage && (
        <Button
          type="button"
          onClick={() => void handleShareWhatsApp()}
          className="w-full h-10 text-xs font-semibold gap-2 bg-[#25D366] hover:bg-[#1EBE5D] text-white shadow-sm border-0 transition-all active:scale-[0.98]"
        >
          <Share2 className="w-4 h-4 shrink-0" />
          <span>1-Tap WhatsApp &quot;Share My Trip&quot;</span>
        </Button>
      )}

      {/* Emergency SOS — always available, with or without a booking */}
      <PassengerSosButton bookingId={booking?.id ?? null} />

      {shareMessage && (
        <div className="text-[10px] text-muted-foreground flex items-center gap-1">
          <MapPin className="w-3 h-3" />
          Recipients see a tokenized live link — no account needed to track.
        </div>
      )}
    </div>
  );
}
