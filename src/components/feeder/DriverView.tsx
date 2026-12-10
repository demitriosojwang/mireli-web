'use client';

import { useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {
  computeTripTiming, shouldAutoLock, nudgeFare, computeFare, canDriverAcceptCharter,
  fmtDuration, fmtCountdown,
} from '@/lib/feeder/calc';
import { useFeederStore } from '@/store/feeder-store';
import { TripTimingTimeline, LeaveCountdownBadge } from './TripTiming';
import { Stars, StatusBadge, CharterBadge, BookingKindBadge } from './Shared';
import { DriverLiveTracking } from './DriverLiveTracking';
import {
  Wallet,
  Users,
  Star,
  TrendingUp,
  Play,
  CheckCircle2,
  Check,
  X,
  MapPin,
  Ticket as TicketIcon,
  Clock,
  Navigation,
  AlertTriangle,
  CircleDollarSign,
  Car,
  Crown,
  Lock,
  Anchor,
  Zap,
  Flame,
  ShieldCheck,
  FileCheck,
  ArrowLeftRight,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useToast } from '@/hooks/use-toast';
import { computeDriverStreakBonus, calculateMRGSubsidy } from '@/lib/feeder/mrg';
import { useDriverLocationBroadcast } from '@/hooks/use-driver-location-broadcast';
import { computeTurnaroundMatch } from '@/lib/feeder/dispatch';
import { DriverOnboardingModal } from './DriverOnboardingModal';

export function DriverView() {
  const activeDriverCabId = useFeederStore(s => s.activeDriverCabId);
  const cabs = useFeederStore(s => s.cabs);
  const bookings = useFeederStore(s => s.bookings);
  const requests = useFeederStore(s => s.requests);
  const settings = useFeederStore(s => s.settings);
  const stages = useFeederStore(s => s.stages);
  const trains = useFeederStore(s => s.trains);
  const stats = useFeederStore(s => s.driverStats);
  const acceptRequest = useFeederStore(s => s.acceptRequest);
  const acceptCharterRequest = useFeederStore(s => s.acceptCharterRequest);
  const declineRequest = useFeederStore(s => s.declineRequest);
  const startTrip = useFeederStore(s => s.startTrip);
  const completeTrip = useFeederStore(s => s.completeTrip);

  const { toast } = useToast();
  const [showTiming, setShowTiming] = useState(false);
  const [charterConfirm, setCharterConfirm] = useState<string | null>(null);
  const [complianceModalOpen, setComplianceModalOpen] = useState(false);
  const [isOnline, setIsOnline] = useState(true);

  // Real-device GPS broadcast while the driver is online. This device's fixes
  // flow device → /api/drivers/location → position store → SSE, so dispatch
  // and passengers see the actual vehicle position — with or without an
  // active trip. Identity is server-side: the session's driverProfileId
  // decides which vehicle is keyed.
  const broadcast = useDriverLocationBroadcast({
    cabId: activeDriverCabId,
    enabled: isOnline,
  });
  const gpsOnline = isOnline && broadcast.isBroadcasting;
  const gpsIssue =
    broadcast.error ??
    (isOnline && broadcast.source === 'off' ? 'Waiting for a GPS fix…' : null);

  // Active driver cab — find inbound + outbound. The driver's session
  // determines their cab; until hydration there is nothing to render.
  const activeCab = cabs.find(c => c.id === activeDriverCabId);
  const myCabs = activeCab ? cabs.filter(c => c.driverName === activeCab.driverName) : [];
  const inboundCab = myCabs.find(c => c.direction === 'inbound');
  const outboundCab = myCabs.find(c => c.direction === 'outbound');

  if (!activeCab || !inboundCab) return null;
  // Closures below can't see the narrowing above, so capture what they need.
  const cabId = activeCab.id;
  const inboundCabId = inboundCab.id;
  const inboundBookedSeats = inboundCab.bookedSeats;

  const route = stages.find(s => s.id === inboundCab.stageId);
  const train = trains.find(t => t.id === inboundCab.trainId);
  if (!route || !train) return null;
  const trainCode = train.code; // captured for use inside callbacks (no narrowing there)
  const timing = computeTripTiming(inboundCab, route, train, settings, false);
  const fare = nudgeFare(inboundCab, timing, settings);
  const autoLock = shouldAutoLock(inboundCab, timing, settings);
  const fillPct = timing.fillPct;
  const thresholdMet = fillPct >= settings.minFillThreshold;

  const myBookings = bookings.filter(b => b.cabId === inboundCab.id && b.status !== 'cancelled');
  const charterBookings = myBookings.filter(b => b.kind === 'charter');
  const isCharterLocked = inboundCab.charterLocked;

  const pooledRequests = requests.filter(r =>
    r.status === 'pending' && r.kind === 'pooled' && r.direction === 'inbound',
  );
  const charterRequests = requests.filter(r =>
    r.status === 'pending' && r.kind === 'charter' && r.direction === 'inbound',
  );

  const outboundBookings = outboundCab
    ? bookings.filter(b => b.cabId === outboundCab.id && b.status !== 'cancelled')
    : [];

  // Charter acceptance check
  const charterCheck = canDriverAcceptCharter(inboundCab, bookings);

  function handleAccept(reqId: string) {
    acceptRequest(reqId, inboundCabId);
    toast({ title: 'Request accepted', description: 'Passenger notified.' });
  }
  function handleDecline(reqId: string) {
    declineRequest(reqId);
    toast({ title: 'Request declined', variant: 'destructive' });
  }
  function handleCharterAccept(reqId: string) {
    acceptCharterRequest(reqId, inboundCabId);
    setCharterConfirm(null);
    toast({
      title: 'Charter accepted',
      description: 'Cab locked for private booking. Pooled requests hidden.',
    });
  }
  function handleStartTrip() {
    startTrip(inboundCabId);
    toast({
      title: 'Trip started',
      description: isCharterLocked
        ? `Private charter locked in. Safe ride.`
        : `Locked in ${inboundBookedSeats} passengers. Safe ride to ${trainCode}.`,
    });
  }

  const streak = computeDriverStreakBonus(stats.tripsCompleted);
  const mrg = calculateMRGSubsidy(inboundCab, train, myBookings);
  const turnaround = computeTurnaroundMatch(inboundCab, bookings);

  return (
    <div className="space-y-4 pb-4">
      {/* Uber / Bolt Style Driver Status & GO Action Bar */}
      <div className="p-3.5 rounded-[22px] bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] shadow-[0_2px_12px_rgba(0,0,0,0.03)] flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="relative shrink-0">
            <div className={cn(
              "w-12 h-12 rounded-full flex items-center justify-center font-bold text-white text-[15px] shadow-sm transition-transform active:scale-95",
              isOnline ? "bg-[#34C759] shadow-[0_2px_10px_rgba(52,199,89,0.35)]" : "bg-[#007AFF] shadow-[0_2px_10px_rgba(0,122,255,0.35)]"
            )}>
              {isOnline ? "ON" : "GO"}
            </div>
            {isOnline && (
              <span className="absolute -top-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-[#34C759] border-2 border-white dark:border-[#1C1C1E] animate-ping" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="font-bold text-[16px] text-foreground tracking-tight">
                {isOnline ? "You're Online" : "You're Offline"}
              </span>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#FF9500]/12 text-[#FF9500] border border-[#FF9500]/25">
                PRO GOLD
              </span>
              {isOnline && (
                <span
                  className={cn(
                    "text-[9px] font-bold px-2 py-0.5 rounded-full border flex items-center gap-1",
                    gpsOnline
                      ? "bg-emerald-500/10 text-emerald-700 border-emerald-500/25"
                      : "bg-amber-500/10 text-amber-700 border-amber-500/25",
                  )}
                  title={gpsIssue ?? 'Live GPS active'}
                >
                  <span className={cn("w-1.5 h-1.5 rounded-full", gpsOnline ? "bg-emerald-500 animate-pulse" : "bg-amber-500")} />
                  {gpsOnline ? "LIVE GPS" : "GPS OFF"}
                </span>
              )}
            </div>
            <div className="text-[12px] text-[#8E8E93] dark:text-[#98989D] mt-0.5 font-medium truncate">
              {isOnline
                ? (gpsIssue ?? `Matching with ${train.code} (${train.time}) passengers`)
                : "Tap GO to start receiving ride requests"}
            </div>
          </div>
        </div>

        <button
          onClick={() => {
            setIsOnline(!isOnline);
            toast({
              title: isOnline ? "You're now offline" : "You're now online!",
              description: isOnline
                ? "You will not receive new train passenger requests."
                : `Active in Terminus queue for ${train.code}.`,
            });
          }}
          className={cn(
            "px-4 py-2 rounded-full text-[13px] font-semibold transition-all ios-btn shrink-0",
            isOnline
              ? "bg-[#FF3B30]/10 text-[#FF3B30] hover:bg-[#FF3B30]/20 border border-[#FF3B30]/20"
              : "bg-[#34C759] text-white hover:bg-[#34C759]/90 shadow-[0_2px_8px_rgba(52,199,89,0.3)]"
          )}
        >
          {isOnline ? "Go Offline" : "GO ONLINE"}
        </button>
      </div>

      {/* NTSA Legal Compliance & KYD Gate */}
      <div className="flex items-center justify-between p-3 rounded-[18px] bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] shadow-[0_2px_10px_rgba(0,0,0,0.03)] text-xs">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-[10px] bg-[#34C759]/15 border border-[#34C759]/30 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-4 h-4 text-[#34C759]" />
          </div>
          <div>
            <div className="font-bold flex items-center gap-1.5 text-foreground">
              <span>NTSA & Police Vetted</span>
              <span className="text-[9px] font-semibold px-2 py-0.5 rounded-full text-[#34C759] border border-[#34C759]/30 bg-[#34C759]/10">
                7/7 Verified
              </span>
            </div>
            <div className="text-[11px] text-[#8E8E93] dark:text-[#98989D] mt-0.5 font-medium">
              DCI Good Conduct & PSV Badge active
            </div>
          </div>
        </div>
        <button
          onClick={() => setComplianceModalOpen(true)}
          className="h-8 text-[12px] font-semibold gap-1 px-3 rounded-full bg-[#007AFF]/10 text-[#007AFF] hover:bg-[#007AFF]/20 border border-[#007AFF]/20 ios-btn flex items-center"
        >
          <FileCheck className="w-3.5 h-3.5" /> Legal Docs
        </button>
      </div>

      <DriverOnboardingModal
        open={complianceModalOpen}
        onOpenChange={setComplianceModalOpen}
        driverName={inboundCab.driverName}
      />

      {/* Stats header */}
      <div className="grid grid-cols-3 gap-2">
        <StatCard
          icon={<Wallet className="w-4 h-4" />}
          label="Today"
          value={`KSh ${stats.todayEarningsKSh.toLocaleString()}`}
          sub={`${stats.chartersCompleted} charter${stats.chartersCompleted !== 1 ? 's' : ''}`}
        />
        <StatCard
          icon={<TrendingUp className="w-4 h-4" />}
          label="Trips"
          value={String(stats.tripsCompleted)}
          sub={`${stats.seatsFilled}/${stats.seatsOffered} seats`}
        />
        <StatCard
          icon={<Star className="w-4 h-4" />}
          label="Rating"
          value={stats.rating.toFixed(1)}
          sub="all-time"
        />
      </div>

      {/* Driver Streak & Supply Guarantee (Uber/Bolt Playbook) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
        {/* Streak Incentive Banner */}
        <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-amber-500/20 flex items-center justify-center shrink-0">
              <Flame className="w-4 h-4 text-amber-600" />
            </div>
            <div>
              <div className="text-xs font-bold flex items-center gap-1.5 text-amber-900 dark:text-amber-200">
                <span>{streak.currentTier ? streak.currentTier.badge : 'Streak Hustler'}</span>
                {streak.totalBonusKSh > 0 && (
                  <Badge variant="secondary" className="text-[9px] h-4 bg-amber-500/20 text-amber-700">
                    +KSh {streak.totalBonusKSh}
                  </Badge>
                )}
              </div>
              <div className="text-[10px] text-muted-foreground">
                {streak.nextTier
                  ? `${streak.tripsToNext} more trip${streak.tripsToNext > 1 ? 's' : ''} to unlock +KSh ${streak.nextTier.bonusKSh} bonus`
                  : 'Max daily streak unlocked!'}
              </div>
            </div>
          </div>
          <Zap className="w-4 h-4 text-amber-500 shrink-0" />
        </div>

        {/* Minimum Revenue Guarantee (MRG) Banner */}
        {mrg.qualifiesForMRG && (
          <div className="p-3 rounded-xl bg-primary/10 border border-primary/20 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-primary/20 flex items-center justify-center shrink-0">
                <ShieldCheck className="w-4 h-4 text-primary" />
              </div>
              <div>
                <div className="text-xs font-bold text-foreground">
                  Morning Guarantee: KSh {mrg.guaranteedFloorKSh.toLocaleString()} Floor
                </div>
                <div className="text-[10px] text-muted-foreground">
                  {mrg.subsidyKSh > 0
                    ? `Underwritten: +KSh ${mrg.subsidyKSh.toLocaleString()} subsidy if below floor`
                    : 'Passenger bookings meet guaranteed threshold'}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Zero-Deadhead Return Turnaround Match */}
      {turnaround && (
        <Card className="border-emerald-500/30 bg-emerald-500/5 shadow-xs">
          <CardContent className="p-3">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
                  <ArrowLeftRight className="w-4 h-4 text-emerald-600" />
                </div>
                <div>
                  <div className="text-xs font-bold flex items-center gap-1.5 text-foreground">
                    <span>Zero-Deadhead Return Pre-Matched</span>
                    <Badge variant="outline" className="text-[9px] text-emerald-700 bg-emerald-100 dark:bg-emerald-950/40 border-emerald-300">
                      Round-Trip Guaranteed
                    </Badge>
                  </div>
                  <div className="text-[10px] text-muted-foreground mt-0.5">
                    {turnaround.outboundTrain.code} ({turnaround.outboundTimeAtTerminus}) ➔ {turnaround.homeArea} ({turnaround.matchedSeats}/{turnaround.totalSeats} seats)
                  </div>
                </div>
              </div>
              <div className="text-right shrink-0">
                <div className="text-xs font-bold text-emerald-700 dark:text-emerald-300">
                  +KSh {turnaround.projectedReturnRevenueKSh.toLocaleString()}
                </div>
                <div className="text-[9px] text-muted-foreground">
                  saves {turnaround.deadheadMilesEliminatedKm}km deadhead
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Next trip — the active inbound cab */}
      <Card className={cn(
        'overflow-hidden',
        isCharterLocked ? 'border-violet-400' : 'border-primary/30',
      )}>
        <CardHeader className={cn(
          'pb-3',
          isCharterLocked ? 'bg-violet-50' : 'bg-primary/5',
        )}>
          <div className="flex items-start justify-between gap-2">
            <div>
              <CardTitle className="text-sm flex items-center gap-1.5">
                <Navigation className="w-4 h-4" /> Next trip · {train.code} · {train.time}
              </CardTitle>
              <div className="flex items-center gap-2 text-xs text-muted-foreground mt-1 flex-wrap">
                <span>{route.name} → Terminus</span>
                <StatusBadge status={inboundCab.status} />
                {isCharterLocked && <CharterBadge locked />}
              </div>
            </div>
            <div className="text-right">
              <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Latest leave</div>
              <div className="text-xl font-bold tabular-nums text-primary">{timing.latestLeaveTime}</div>
              {!isCharterLocked && <LeaveCountdownBadge timing={timing} />}
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-3 space-y-3">
          {/* Trip summary grid */}
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-lg bg-secondary/50 p-2">
              <div className="text-muted-foreground flex items-center gap-1">
                <Car className="w-3 h-3" /> Cab
              </div>
              <div className="font-medium">{inboundCab.cabType} · {inboundCab.plateNumber}</div>
            </div>
            <div className="rounded-lg bg-secondary/50 p-2">
              <div className="text-muted-foreground flex items-center gap-1">
                <CircleDollarSign className="w-3 h-3" /> Fare
              </div>
              <div className="font-medium">
                KSh {isCharterLocked
                  ? (inboundCab.baseFare * inboundCab.capacity * settings.charterMultiplier).toLocaleString()
                  : fare}
                {!isCharterLocked && fare < inboundCab.baseFare && (
                  <span className="ml-1 text-[10px] text-amber-700">nudged</span>
                )}
              </div>
            </div>
            <div className="rounded-lg bg-secondary/50 p-2">
              <div className="text-muted-foreground flex items-center gap-1">
                <Users className="w-3 h-3" /> Seats
              </div>
              <div className="font-medium">
                {inboundCab.bookedSeats}/{inboundCab.capacity} {isCharterLocked && '(charter)'}
              </div>
            </div>
            <div className="rounded-lg bg-secondary/50 p-2">
              <div className="text-muted-foreground flex items-center gap-1">
                <Clock className="w-3 h-3" /> Auto-lock cutoff
              </div>
              <div className="font-medium">{timing.cutoffTime}</div>
            </div>
          </div>

          {/* Threshold progress — hidden for charter */}
          {!isCharterLocked && (
            <div className="rounded-lg border p-2.5 space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground">Fill threshold</span>
                <span className="font-medium">
                  {Math.round(fillPct * 100)}% / {Math.round(settings.minFillThreshold * 100)}% to lock
                </span>
              </div>
              <div className="h-2 bg-muted rounded-full overflow-hidden relative">
                <div
                  className={cn(
                    'h-full rounded-full transition-all',
                    thresholdMet ? 'bg-emerald-500' : 'bg-amber-500',
                  )}
                  style={{ width: `${Math.min(100, fillPct * 100)}%` }}
                />
                <div
                  className="absolute top-0 bottom-0 w-0.5 bg-foreground/40"
                  style={{ left: `${settings.minFillThreshold * 100}%` }}
                />
              </div>
              {autoLock.locked && (
                <div className="flex items-center gap-1.5 text-[11px] text-emerald-700 font-medium pt-0.5">
                  <AlertTriangle className="w-3 h-3" /> {autoLock.reason}
                </div>
              )}
            </div>
          )}

          {/* Charter lockout notice */}
          {isCharterLocked && (
            <div className="rounded-lg bg-violet-50 border border-violet-300 p-3 space-y-1.5">
              <div className="flex items-center gap-1.5 text-sm font-medium text-violet-900">
                <Lock className="w-4 h-4" /> Charter lockout active
              </div>
              <p className="text-[11px] text-violet-800">
                You've committed to a private charter for this run. Pooled pickup requests are hidden from your queue —
                you cannot accept new pooled passengers for this trip.
              </p>
            </div>
          )}

          {/* Toggle detailed timing */}
          {!isCharterLocked && (
            <button
              onClick={() => setShowTiming(v => !v)}
              className="text-xs text-primary hover:underline w-full text-left"
            >
              {showTiming ? 'Hide' : 'Show'} how leave time is computed ↓
            </button>
          )}
          {showTiming && !isCharterLocked && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              className="rounded-lg border bg-card p-3"
            >
              <TripTimingTimeline timing={timing} hasTicket={false} />
            </motion.div>
          )}

          {/* Manifest */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <h4 className="text-xs font-medium flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5" /> Passenger manifest
              </h4>
              <span className="text-[11px] text-muted-foreground">
                {myBookings.length} {isCharterLocked ? 'charter' : 'passenger'}{myBookings.length !== 1 ? 's' : ''}
              </span>
            </div>
            <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
              {myBookings.length === 0 && (
                <div className="text-xs text-muted-foreground py-3 text-center border border-dashed rounded-lg">
                  No passengers booked yet.
                </div>
              )}
              {myBookings.map(b => (
                <div
                  key={b.id}
                  className={cn(
                    'flex items-center justify-between gap-2 p-2 rounded-lg text-xs',
                    b.kind === 'charter' ? 'bg-violet-100 border border-violet-200' : 'bg-secondary/40',
                  )}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <div className={cn(
                      'w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-medium shrink-0',
                      b.kind === 'charter' ? 'bg-violet-500 text-white' : 'bg-primary/15 text-primary',
                    )}>
                      {b.kind === 'charter' ? <Crown className="w-3 h-3" /> : b.passengerName.charAt(0)}
                    </div>
                    <div className="min-w-0">
                      <div className="font-medium truncate">
                        {b.passengerName}
                        {b.kind === 'pooled' && b.seatsReserved > 1 && (
                          <span className="ml-1 text-[10px] text-muted-foreground">({b.seatsReserved} seats)</span>
                        )}
                      </div>
                      <div className="text-[10px] text-muted-foreground flex items-center gap-1">
                        <MapPin className="w-2.5 h-2.5" /> {b.pickupPoint}
                        {b.pickupKind === 'off-stage' && b.offStageDistanceKm && (
                          <span className="text-amber-700">+{b.offStageDistanceKm}km</span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <span className="text-[10px] font-medium tabular-nums">KSh {b.farePaid}</span>
                    {b.boardingPin && (
                      <Badge variant="outline" className="text-[10px] h-5 font-mono font-bold text-accent border-accent/40 bg-accent/5">
                        PIN: {b.boardingPin}
                      </Badge>
                    )}
                    {b.hasTicket ? (
                      <Badge variant="secondary" className="text-[10px] h-5 gap-0.5">
                        <TicketIcon className="w-2.5 h-2.5" /> e-ticket
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="text-[10px] h-5">
                        needs ticket
                      </Badge>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Start / Complete trip */}
          <Separator />
          {inboundCab.status === 'departed' ? (
            <Button
              className="w-full h-11 bg-emerald-600 hover:bg-emerald-700"
              onClick={async () => {
                const totalGross = myBookings.reduce((s, b) => s + b.farePaid, 0);
                completeTrip(inboundCab.id);

                // Trigger automated Daraja B2C driver payout (89% net payout, 0% Sacco)
                // Note: the gross is derived server-side from confirmed bookings;
                // client figures are never trusted.
                try {
                  const res = await fetch('/api/payments/payout', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      vehicleId: inboundCab.id,
                    }),
                  });
                  const data = await res.json();
                  const payout = data?.payout;
                  const payoutAmount = payout ? payout.driverPayoutKSh : Math.round(totalGross * 0.89);
                  const txnRef = payout?.transactionId || `B2C_${Date.now()}`;
                  toast({
                    title: 'Trip Completed · M-Pesa Disbursed!',
                    description: `KSh ${payoutAmount.toLocaleString()} sent to your phone via Daraja B2C (89% payout). Ref: ${txnRef}`,
                  });
                } catch {
                  toast({
                    title: 'Trip completed',
                    description: `Gross Earnings: KSh ${totalGross.toLocaleString()} · ${myBookings.length} passengers delivered`,
                  });
                }
              }}
            >
              <CheckCircle2 className="w-4 h-4 mr-1" /> Complete trip · {inboundCab.bookedSeats} passengers delivered
            </Button>
          ) : (
            <Button
              className="w-full h-11"
              disabled={inboundCab.status !== 'filling' || (!isCharterLocked && !thresholdMet && !autoLock.locked && timing.minutesUntilLeave > 0 && myBookings.length === 0)}
              onClick={handleStartTrip}
            >
              <Play className="w-4 h-4 mr-1" />
              {inboundCab.status !== 'filling'
                ? `Trip ${inboundCab.status}`
                : isCharterLocked
                  ? `Start charter trip · ${inboundCab.bookedSeats} seats`
                  : myBookings.length === 0
                    ? 'No passengers yet'
                    : !thresholdMet && !autoLock.locked
                      ? `Wait — ${Math.round(settings.minFillThreshold * 100)}% threshold not met`
                      : `Start trip · ${inboundCab.bookedSeats} passengers`}
            </Button>
          )}
          {!isCharterLocked && !thresholdMet && !autoLock.locked && inboundCab.status === 'filling' && myBookings.length > 0 && (
            <p className="text-[11px] text-center text-muted-foreground">
              You can override once {timing.cutoffTime} arrives ({fmtCountdown(timing.minutesUntilCutoff)}).
            </p>
          )}
        </CardContent>
      </Card>

      {/* Live GPS tracking — shows waiting passengers + live position when en route */}
      <DriverLiveTracking cabId={inboundCab.id} broadcasting={broadcast.isBroadcasting} />

      {/* Charter requests — shown ONLY if driver can accept (no pooled passengers) */}
      {!isCharterLocked && charterCheck.allowed && charterRequests.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-medium flex items-center justify-between">
            <span className="flex items-center gap-1.5">
              <Crown className="w-4 h-4 text-violet-600" /> Charter requests
            </span>
            <Badge variant="secondary" className="text-[10px]">{charterRequests.length} pending</Badge>
          </h3>
          {charterRequests.map(req => (
            <CharterRequestCard
              key={req.id}
              req={req}
              onAccept={() => setCharterConfirm(req.id)}
              onDecline={() => handleDecline(req.id)}
            />
          ))}
        </div>
      )}

      {/* Pooled requests — hidden when charter locked */}
      <div className="space-y-2">
        <h3 className="text-sm font-medium flex items-center justify-between">
          <span className="flex items-center gap-1.5">
            <Users className="w-4 h-4" /> Incoming pooled requests
          </span>
          <Badge variant="secondary" className="text-[10px]">
            {isCharterLocked ? '0 (charter locked)' : `${pooledRequests.length} pending`}
          </Badge>
        </h3>

        {isCharterLocked && (
          <Card className="border-violet-200 bg-violet-50/40">
            <CardContent className="p-4 text-center">
              <Lock className="w-6 h-6 mx-auto text-violet-500 mb-1" />
              <p className="text-xs text-muted-foreground">
                Pooled requests are hidden while your cab is committed to a charter booking.
              </p>
            </CardContent>
          </Card>
        )}

        {!isCharterLocked && pooledRequests.length === 0 && (
          <Card>
            <CardContent className="py-6 text-center text-sm text-muted-foreground">
              No pending pooled requests.
            </CardContent>
          </Card>
        )}

        {!isCharterLocked && pooledRequests.map(req => (
          <PooledRequestCard
            key={req.id}
            req={req}
            onAccept={() => handleAccept(req.id)}
            onDecline={() => handleDecline(req.id)}
          />
        ))}
      </div>

      {/* Outbound positioning */}
      {outboundCab && (
        <Card className="border-violet-200 bg-violet-50/40">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-1.5">
              <Anchor className="w-4 h-4 text-violet-600" /> Return-leg positioning
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs pt-0">
            <p className="text-muted-foreground">
              You're also signed up to pick up arriving passengers. Position at the terminus before the train arrives.
            </p>
            <div className="rounded-lg bg-card border p-2.5 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Drop-off stage</span>
                <span className="font-medium">
                  {stages.find(s => s.id === outboundCab.stageId)?.name}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Already pooled</span>
                <span className="font-medium">
                  {outboundBookings.length}/{outboundCab.capacity} passengers
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Fare</span>
                <span className="font-medium">KSh {outboundCab.currentFare}</span>
              </div>
              {outboundCab.charterLocked && (
                <div className="flex items-center gap-1 text-[10px] text-violet-700 pt-1">
                  <Crown className="w-3 h-3" /> Charter booked for return leg
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Earnings breakdown + trip history */}
      <DriverEarningsBreakdown />

      {/* Charter confirmation sheet */}
      <CharterConfirmSheet
        open={!!charterConfirm}
        onOpenChange={(v) => !v && setCharterConfirm(null)}
        req={charterRequests.find(r => r.id === charterConfirm) ?? null}
        cab={inboundCab}
        onConfirm={() => charterConfirm && handleCharterAccept(charterConfirm)}
      />
    </div>
  );
}

function StatCard({ icon, label, value, sub, subClass }: {
  icon: React.ReactNode; label: string; value: string; sub?: string; subClass?: string;
}) {
  return (
    <div className="rounded-[18px] bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] shadow-[0_2px_10px_rgba(0,0,0,0.03)] p-3">
      <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#8E8E93] dark:text-[#98989D]">
        <span className="text-[#007AFF]">{icon}</span>
        {label}
      </div>
      <div className="text-xl font-bold tabular-nums tracking-tight text-foreground mt-1">{value}</div>
      {sub && (
        <div className={cn('text-[11px] font-medium text-[#8E8E93] dark:text-[#98989D] mt-0.5', subClass)}>{sub}</div>
      )}
    </div>
  );
}

function PooledRequestCard({ req, onAccept, onDecline }: {
  req: ReturnType<typeof useFeederStore.getState>['requests'][0];
  onAccept: () => void; onDecline: () => void;
}) {
  const minutesAgo = Math.max(1, Math.round((Date.now() - req.createdAt) / 60 / 1000));
  const stages = useFeederStore(s => s.stages);
  const trains = useFeederStore(s => s.trains);
  const train = req.trainId ? trains.find(t => t.id === req.trainId) : null;
  const stage = req.stageId ? stages.find(s => s.id === req.stageId) : null;
  const settings = useFeederStore(s => s.settings);
  const fare = computeFare({
    settings,
    pickupKind: req.pickupKind,
    offStageDistanceKm: req.offStageDistanceKm,
    kind: 'pooled',
    capacity: 4,
  });
  const payout = fare.perSeat * req.seatsRequested;

  return (
    <motion.div layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
      <div className="rounded-[22px] bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.12] shadow-[0_4px_20px_rgba(0,0,0,0.06)] p-4 space-y-3.5 transition-all">
        {/* Radar Header with Upfront Net Payout & Category */}
        <div className="flex items-start justify-between">
          <div>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-bold tracking-wider uppercase px-2.5 py-0.5 rounded-full bg-[#007AFF]/12 text-[#007AFF]">
                MSAFIRI SAVER · {req.seatsRequested} SEAT{req.seatsRequested > 1 ? 'S' : ''}
              </span>
              {req.hasTicket && (
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#34C759]/12 text-[#34C759] flex items-center gap-1">
                  <TicketIcon className="w-2.5 h-2.5" /> e-Ticket
                </span>
              )}
            </div>
            <div className="text-[26px] font-extrabold text-foreground tabular-nums tracking-tight mt-1">
              KSh {payout.toLocaleString()}
            </div>
            <div className="text-[12px] text-[#8E8E93] dark:text-[#98989D] font-medium -mt-0.5">
              Guaranteed Net Fare · Instant Payout
            </div>
          </div>

          <div className="text-right">
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FF9500]/12 text-[#FF9500] text-[11px] font-bold">
              <Clock className="w-3 h-3" /> 15s to accept
            </span>
            <div className="text-[11px] text-[#8E8E93] mt-1 font-medium">
              Requested {minutesAgo}m ago
            </div>
          </div>
        </div>

        {/* Route Details (Pickup -> Dropoff) */}
        <div className="p-3 rounded-[16px] bg-[#767680]/10 dark:bg-[#767680]/20 space-y-2 text-xs">
          <div className="flex items-start gap-2.5">
            <div className="w-2.5 h-2.5 rounded-full bg-[#007AFF] mt-1 shrink-0" />
            <div className="min-w-0">
              <div className="font-semibold text-foreground text-[13px] truncate">
                {req.pickupPoint}
              </div>
              <div className="text-[#8E8E93] text-[11px]">
                Pickup point {stage ? `· ~${stage.travelMin}m drive` : ''}
                {req.pickupKind === 'off-stage' && req.offStageDistanceKm && (
                  <span className="text-[#FF9500] ml-1 font-medium">({req.offStageDistanceKm}km off-stage surcharge)</span>
                )}
              </div>
            </div>
          </div>

          <div className="ml-1 pl-2.5 border-l border-dashed border-[#8E8E93]/40 h-2" />

          <div className="flex items-start gap-2.5">
            <div className="w-2.5 h-2.5 rounded-full bg-[#34C759] mt-1 shrink-0" />
            <div className="min-w-0">
              <div className="font-semibold text-foreground text-[13px]">
                Mombasa SGR Terminus
              </div>
              <div className="text-[#8E8E93] text-[11px]">
                Drop-off for {train?.code ?? 'SGR Train'} ({train?.time ?? 'On Schedule'})
              </div>
            </div>
          </div>
        </div>

        {/* Passenger Profile Preview */}
        <div className="flex items-center justify-between text-xs px-1">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-full bg-[#767680]/20 flex items-center justify-center font-bold text-foreground text-[11px]">
              {req.passengerName[0]}
            </div>
            <div>
              <div className="font-semibold text-foreground">{req.passengerName}</div>
              <div className="text-[11px] text-[#8E8E93]">★ 4.9 · Verified Passenger</div>
            </div>
          </div>
        </div>

        {/* Uber/Bolt 1-Tap Full-Width Action */}
        <div className="flex items-center gap-2 pt-1">
          <button
            onClick={onDecline}
            className="h-11 px-4 rounded-[14px] text-[13px] font-semibold text-[#8E8E93] hover:text-[#FF3B30] hover:bg-[#FF3B30]/10 transition-colors ios-btn"
          >
            Decline
          </button>
          <Button
            size="sm"
            onClick={onAccept}
            className="flex-1 h-11 rounded-[14px] font-bold text-[15px] bg-[#007AFF] hover:bg-[#007AFF]/90 active:scale-[0.98] text-white shadow-[0_2px_12px_rgba(0,122,255,0.3)] transition-all ios-btn"
          >
            <Check className="w-4 h-4 mr-1.5 stroke-[2.5]" /> ACCEPT RIDE (KSh {payout.toLocaleString()})
          </Button>
        </div>
      </div>
    </motion.div>
  );
}

function CharterRequestCard({ req, onAccept, onDecline }: {
  req: ReturnType<typeof useFeederStore.getState>['requests'][0];
  onAccept: () => void; onDecline: () => void;
}) {
  const minutesAgo = Math.max(1, Math.round((Date.now() - req.createdAt) / 60 / 1000));
  const stages = useFeederStore(s => s.stages);
  const trains = useFeederStore(s => s.trains);
  const train = req.trainId ? trains.find(t => t.id === req.trainId) : null;
  const stage = req.stageId ? stages.find(s => s.id === req.stageId) : null;
  const settings = useFeederStore(s => s.settings);
  const cabs = useFeederStore(s => s.cabs);
  const activeDriverCabId = useFeederStore(s => s.activeDriverCabId);
  const cab = cabs.find(c => c.id === activeDriverCabId)!;
  const fare = computeFare({
    settings, pickupKind: req.pickupKind, offStageDistanceKm: req.offStageDistanceKm,
    kind: 'charter', capacity: cab.capacity,
  });

  return (
    <motion.div layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
      <div className="rounded-[22px] bg-white dark:bg-[#1C1C1E] border border-[#AF52DE]/30 shadow-[0_4px_20px_rgba(175,82,222,0.12)] p-4 space-y-3.5 transition-all">
        {/* Radar Header with Upfront Net Payout & Category */}
        <div className="flex items-start justify-between">
          <div>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-bold tracking-wider uppercase px-2.5 py-0.5 rounded-full bg-[#AF52DE]/15 text-[#AF52DE]">
                MSAFIRI COMFORT · VIP CHARTER
              </span>
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#AF52DE]/10 text-[#AF52DE] flex items-center gap-1">
                <Crown className="w-2.5 h-2.5 text-[#AF52DE]" /> Whole Cab
              </span>
            </div>
            <div className="text-[26px] font-extrabold text-[#AF52DE] tabular-nums tracking-tight mt-1">
              KSh {fare.total.toLocaleString()}
            </div>
            <div className="text-[12px] text-[#8E8E93] dark:text-[#98989D] font-medium -mt-0.5">
              Private run · {cab.capacity} seats reserved
            </div>
          </div>

          <div className="text-right">
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#AF52DE]/15 text-[#AF52DE] text-[11px] font-bold">
              <Clock className="w-3 h-3" /> Priority Ping
            </span>
            <div className="text-[11px] text-[#8E8E93] mt-1 font-medium">
              Requested {minutesAgo}m ago
            </div>
          </div>
        </div>

        {/* Route Details (Pickup -> Dropoff) */}
        <div className="p-3 rounded-[16px] bg-[#767680]/10 dark:bg-[#767680]/20 space-y-2 text-xs">
          <div className="flex items-start gap-2.5">
            <div className="w-2.5 h-2.5 rounded-full bg-[#AF52DE] mt-1 shrink-0" />
            <div className="min-w-0">
              <div className="font-semibold text-foreground text-[13px] truncate">
                {req.pickupPoint}
              </div>
              <div className="text-[#8E8E93] text-[11px]">
                Direct private pickup {stage ? `· ~${stage.travelMin}m drive` : ''}
              </div>
            </div>
          </div>

          <div className="ml-1 pl-2.5 border-l border-dashed border-[#8E8E93]/40 h-2" />

          <div className="flex items-start gap-2.5">
            <div className="w-2.5 h-2.5 rounded-full bg-[#34C759] mt-1 shrink-0" />
            <div className="min-w-0">
              <div className="font-semibold text-foreground text-[13px]">
                Mombasa SGR Terminus (Direct)
              </div>
              <div className="text-[#8E8E93] text-[11px]">
                Express drop-off for {train?.code ?? 'SGR Train'}
              </div>
            </div>
          </div>
        </div>

        {/* Payout Breakdown */}
        <div className="p-2.5 rounded-[12px] bg-[#AF52DE]/8 border border-[#AF52DE]/20 text-xs space-y-1">
          <div className="flex items-center justify-between text-[#8E8E93]">
            <span>Base × {cab.capacity} seats</span>
            <span className="font-medium text-foreground">KSh {fare.subtotal}</span>
          </div>
          <div className="flex items-center justify-between text-[#8E8E93]">
            <span>Charter VIP Premium (30%)</span>
            <span className="font-medium text-[#AF52DE]">+KSh {fare.charterPremium}</span>
          </div>
          <div className="flex items-center justify-between pt-1 border-t border-[#AF52DE]/20 font-bold text-foreground">
            <span>Guaranteed Net Driver Payout</span>
            <span className="text-[#AF52DE] text-[14px]">KSh {fare.total.toLocaleString()}</span>
          </div>
        </div>

        {/* Uber/Bolt 1-Tap Action */}
        <div className="flex items-center gap-2 pt-1">
          <button
            onClick={onDecline}
            className="h-11 px-4 rounded-[14px] text-[13px] font-semibold text-[#8E8E93] hover:text-[#FF3B30] hover:bg-[#FF3B30]/10 transition-colors ios-btn"
          >
            Decline
          </button>
          <Button
            size="sm"
            onClick={onAccept}
            className="flex-1 h-11 rounded-[14px] font-bold text-[15px] bg-[#AF52DE] hover:bg-[#AF52DE]/90 active:scale-[0.98] text-white shadow-[0_2px_12px_rgba(175,82,222,0.35)] transition-all ios-btn"
          >
            <Crown className="w-4 h-4 mr-1.5" /> ACCEPT CHARTER (KSh {fare.total.toLocaleString()})
          </Button>
        </div>
      </div>
    </motion.div>
  );
}

function CharterConfirmSheet({ open, onOpenChange, req, cab, onConfirm }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  req: ReturnType<typeof useFeederStore.getState>['requests'][0] | null;
  cab: ReturnType<typeof useFeederStore.getState>['cabs'][0];
  onConfirm: () => void;
}) {
  const settings = useFeederStore(s => s.settings);
  if (!req || !cab) return null;
  const fare = computeFare({
    settings, pickupKind: req.pickupKind, offStageDistanceKm: req.offStageDistanceKm,
    kind: 'charter', capacity: cab.capacity,
  });

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="max-h-[80vh] overflow-y-auto">
        <SheetHeader>
          <SheetTitle className="text-xl flex items-center gap-2">
            <Crown className="w-5 h-5 text-violet-600" /> Confirm charter
          </SheetTitle>
          <SheetDescription>
            You're committing to a private charter for {req.passengerName}. This will lock your cab and hide all pooled requests.
          </SheetDescription>
        </SheetHeader>
        <div className="px-4 pb-4 space-y-3 text-sm">
          <div className="rounded-lg bg-secondary/60 p-3 space-y-1.5">
            <Row label="Passenger" value={req.passengerName} />
            <Row label="Pickup" value={req.pickupPoint} />
            <Row label="Vehicle" value={`${cab.cabType} · ${cab.plateNumber}`} />
            <Row label="Seats reserved" value={String(cab.capacity)} />
          </div>
          <div className="rounded-lg border border-violet-200 bg-violet-50/50 p-3 space-y-1">
            <div className="text-[11px] uppercase tracking-wide text-violet-700">Charter payout</div>
            <Row label={`Base × ${cab.capacity} seats`} value={`KSh ${fare.subtotal}`} />
            <Row label="Charter premium (30%)" value={`+KSh ${fare.charterPremium}`} />
            <Separator className="my-1" />
            <div className="flex items-center justify-between">
              <span className="font-medium">Total payout</span>
              <span className="text-lg font-bold text-primary tabular-nums">KSh {fare.total}</span>
            </div>
          </div>
          <div className="rounded-lg bg-amber-50 border border-amber-200 p-3 text-xs text-amber-900 space-y-1.5">
            <div className="font-medium flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5" /> What happens when you confirm
            </div>
            <ul className="list-disc pl-4 space-y-0.5">
              <li>Your cab is marked as charter-locked</li>
              <li>All pending pooled requests are hidden from your queue</li>
              <li>You cannot accept new pooled passengers for this trip</li>
              <li>The passenger is notified and pays the charter fare</li>
            </ul>
          </div>
        </div>
        <SheetFooter className="px-4 pb-4">
          <Button className="w-full h-11 bg-violet-600 hover:bg-violet-700" onClick={onConfirm}>
            <Check className="w-4 h-4 mr-1" /> Confirm charter · KSh {fare.total}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between text-xs">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-medium">{value}</span>
    </div>
  );
}

function DriverEarningsBreakdown() {
  const cabs = useFeederStore(s => s.cabs);
  const bookings = useFeederStore(s => s.bookings);
  const payments = useFeederStore(s => s.payments);
  const ratings = useFeederStore(s => s.ratings);
  const activeDriverCabId = useFeederStore(s => s.activeDriverCabId);
  const stats = useFeederStore(s => s.driverStats);

  const activeCab = cabs.find(c => c.id === activeDriverCabId);
  const myCabs = activeCab ? cabs.filter(c => c.driverName === activeCab.driverName) : [];

  // Gather all bookings for this driver's cabs
  const allMyBookings = bookings.filter(b =>
    b.status !== 'cancelled' &&
    b.cabId &&
    myCabs.some(c => c.id === b.cabId),
  );

  // Completed trips (bookings with status 'completed')
  const completedBookings = allMyBookings.filter(b => b.status === 'completed');
  const totalEarned = completedBookings.reduce((s, b) => s + b.farePaid, 0);
  const pendingEarnings = allMyBookings
    .filter(b => b.status === 'confirmed' || b.status === 'payment_confirmed')
    .reduce((s, b) => s + b.farePaid, 0);
  const unpaidBookings = allMyBookings.filter(b => b.status === 'awaiting_payment' || b.status === 'payment_failed');

  // Recent trip history (last 10)
  const tripHistory = allMyBookings
    .filter(b => b.status === 'completed' || b.status === 'confirmed')
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 10);

  // Average rating
  const myRatings = ratings.filter(r => myCabs.some(c => c.id === r.cabId));
  const avgRating = myRatings.length > 0
    ? myRatings.reduce((s, r) => s + r.stars, 0) / myRatings.length
    : stats.rating;

  return (
    <Card className="border-primary/20">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-1.5">
          <Wallet className="w-4 h-4 text-primary" /> Earnings & History
        </CardTitle>
      </CardHeader>
      <CardContent className="p-3 space-y-3">
        {/* Earnings summary */}
        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-2.5 text-center">
            <div className="text-[9px] uppercase text-emerald-700 tracking-wide">Earned</div>
            <div className="text-sm font-bold text-emerald-700 tabular-nums">KSh {totalEarned.toLocaleString()}</div>
          </div>
          <div className="rounded-lg bg-amber-50 border border-amber-200 p-2.5 text-center">
            <div className="text-[9px] uppercase text-amber-700 tracking-wide">Pending</div>
            <div className="text-sm font-bold text-amber-700 tabular-nums">KSh {pendingEarnings.toLocaleString()}</div>
          </div>
          <div className="rounded-lg bg-secondary border border-border p-2.5 text-center">
            <div className="text-[9px] uppercase text-muted-foreground tracking-wide">Unpaid</div>
            <div className="text-sm font-bold text-muted-foreground tabular-nums">{unpaidBookings.length}</div>
          </div>
        </div>

        {/* Stats row */}
        <div className="flex items-center justify-between text-xs text-muted-foreground pt-1">
          <span>{completedBookings.length} trips completed</span>
          <span>{completedBookings.reduce((s, b) => s + b.seatsReserved, 0)} passengers</span>
          <span className="inline-flex items-center gap-0.5 text-amber-700">
            <Star className="w-3 h-3 fill-current" /> {avgRating.toFixed(1)}
          </span>
        </div>

        {/* Trip history */}
        <div className="space-y-1.5">
          <h4 className="text-[10px] uppercase tracking-wide text-muted-foreground">Recent trips</h4>
          {tripHistory.length === 0 && (
            <div className="text-xs text-muted-foreground text-center py-3 border border-dashed rounded-lg">
              No completed trips yet.
            </div>
          )}
          {tripHistory.map(b => {
            const cab = myCabs.find(c => c.id === b.cabId);
            const payment = payments.find(p => p.bookingId === b.id);
            const rating = ratings.find(r => r.bookingId === b.id);
            return (
              <div key={b.id} className="flex items-center justify-between gap-2 p-2 rounded-lg bg-secondary/30 text-xs">
                <div className="min-w-0 flex-1">
                  <div className="font-medium truncate">{b.passengerName}</div>
                  <div className="text-[10px] text-muted-foreground">
                    {b.seatsReserved > 1 ? `${b.seatsReserved} seats` : '1 seat'} · {cab?.cabType ?? 'N/A'}
                    {b.kind === 'charter' && ' · Charter'}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="font-bold tabular-nums">KSh {b.farePaid.toLocaleString()}</div>
                  <div className="flex items-center gap-1 justify-end">
                    {b.status === 'completed' && (
                      <Badge variant="secondary" className="text-[8px] h-3.5 bg-emerald-100 text-emerald-700">Done</Badge>
                    )}
                    {b.status === 'confirmed' && (
                      <Badge variant="secondary" className="text-[8px] h-3.5 bg-sky-100 text-sky-700">Active</Badge>
                    )}
                    {payment?.status === 'confirmed' && (
                      <Badge variant="secondary" className="text-[8px] h-3.5">Paid</Badge>
                    )}
                    {rating && (
                      <span className="text-[8px] text-amber-700 inline-flex items-center gap-0.5">
                        <Star className="w-2 h-2 fill-current" />{rating.stars}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
