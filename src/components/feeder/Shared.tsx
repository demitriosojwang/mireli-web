'use client';

import { cn } from '@/lib/utils';
import type { CabStatus, BookingKind } from '@/lib/feeder/types';

export function StatusBadge({ status }: { status: CabStatus }) {
  const map: Record<CabStatus, { label: string; cls: string; dotCls: string }> = {
    filling: { label: 'Filling', cls: 'bg-[#FF9500]/12 text-[#FF9500] border-[#FF9500]/25 dark:bg-[#FF9500]/20', dotCls: 'bg-[#FF9500] msafiri-live-dot' },
    locked: { label: 'Locked', cls: 'bg-[#34C759]/12 text-[#34C759] border-[#34C759]/25 dark:bg-[#34C759]/20', dotCls: 'bg-[#34C759]' },
    departed: { label: 'Departed', cls: 'bg-[#007AFF]/12 text-[#007AFF] border-[#007AFF]/25 dark:bg-[#007AFF]/20', dotCls: 'bg-[#007AFF]' },
    arrived: { label: 'Arrived', cls: 'bg-[#AF52DE]/12 text-[#AF52DE] border-[#AF52DE]/25 dark:bg-[#AF52DE]/20', dotCls: 'bg-[#AF52DE]' },
  };
  const s = map[status];
  return (
    <span className={cn(
      'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border',
      s.cls,
    )}>
      <span className={cn('w-1.5 h-1.5 rounded-full', s.dotCls)} />
      {s.label}
    </span>
  );
}

export function CharterBadge({ locked }: { locked: boolean }) {
  if (!locked) return null;
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border bg-[#AF52DE]/12 text-[#AF52DE] border-[#AF52DE]/25">
      <span className="w-1.5 h-1.5 rounded-full bg-[#AF52DE]" />
      Charter locked
    </span>
  );
}

export function BookingKindBadge({ kind }: { kind: BookingKind }) {
  if (kind === 'charter') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-semibold border bg-[#AF52DE]/10 text-[#AF52DE] border-[#AF52DE]/20">
        Private charter
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-semibold border bg-[#34C759]/10 text-[#34C759] border-[#34C759]/20">
      Pooled
    </span>
  );
}

export function SeatMeter({ booked, capacity, charterLocked }: { booked: number; capacity: number; charterLocked?: boolean }) {
  const pct = Math.min(100, Math.round((booked / capacity) * 100));
  const remaining = capacity - booked;
  return (
    <div className="flex flex-col gap-1 min-w-[80px]">
      <div className="flex items-baseline justify-between text-[11px]">
        <span className="text-[#8E8E93] dark:text-[#98989D] font-medium">Seats</span>
        <span className="font-semibold tabular-nums text-foreground">{booked}/{capacity}</span>
      </div>
      <div className="h-1.5 bg-[#767680]/15 dark:bg-[#767680]/30 rounded-full overflow-hidden">
        <div
          className={cn(
            'h-full rounded-full transition-all duration-300',
            charterLocked ? 'bg-[#AF52DE]' :
            pct >= 70 ? 'bg-[#34C759]' : pct >= 40 ? 'bg-[#FF9500]' : 'bg-[#007AFF]',
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="text-[10px] text-[#8E8E93] dark:text-[#98989D] font-medium">
        {charterLocked ? 'charter' : `${remaining} left`}
      </span>
    </div>
  );
}

export function Stars({ rating }: { rating: number }) {
  return (
    <span className="inline-flex items-center gap-0.5 text-[11px] text-[#FF9500]">
      <span aria-hidden>★</span>
      <span className="font-semibold tabular-nums">{rating.toFixed(1)}</span>
    </span>
  );
}

export function TrainPill({ code, time, active, onClick, direction }: {
  code: string; time: string; active: boolean; onClick?: () => void; direction?: 'inbound' | 'outbound';
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        'flex-1 min-w-[110px] text-left px-3.5 py-2.5 rounded-[16px] border transition-all duration-200 ios-btn',
        active
          ? 'bg-[#007AFF] text-white border-[#007AFF] shadow-[0_4px_14px_rgba(0,122,255,0.3)]'
          : 'bg-white dark:bg-[#1C1C1E] text-foreground border-black/[0.06] dark:border-white/[0.08] shadow-[0_1px_4px_rgba(0,0,0,0.03)] hover:border-black/[0.12]',
      )}
    >
      <div className={cn(
        'text-[10px] uppercase tracking-wider font-semibold',
        active ? 'text-white/80' : 'text-[#8E8E93] dark:text-[#98989D]',
      )}>
        {direction === 'outbound' ? 'Arrives' : 'Departs'}
      </div>
      <div className="text-xl font-bold tabular-nums leading-tight mt-0.5 tracking-tight">{time}</div>
      <div className={cn(
        'text-[11px] font-medium truncate mt-0.5',
        active ? 'text-white/90' : 'text-[#8E8E93] dark:text-[#98989D]',
      )}>{code}</div>
    </button>
  );
}
