'use client';

import { useState } from 'react';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { fmtDateShort, isToday, isTomorrow, todayStr } from '@/lib/feeder/reference';
import { Calendar as CalendarIcon, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

export function DatePicker({ value, onChange }: {
  value: string;
  onChange: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);

  const selectedDate = (() => {
    const [y, m, d] = value.split('-').map(Number);
    return new Date(y, m - 1, d);
  })();

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  function handleSelect(d: Date | undefined) {
    if (!d) return;
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const da = String(d.getDate()).padStart(2, '0');
    onChange(`${y}-${m}-${da}`);
    setOpen(false);
  }

  function quickTomorrow() {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const da = String(d.getDate()).padStart(2, '0');
    onChange(`${y}-${m}-${da}`);
  }

  return (
    <div className="p-0.5 rounded-[10px] bg-[#767680]/15 dark:bg-[#767680]/28 border border-black/[0.04] dark:border-white/[0.06] flex items-center">
      <button
        onClick={() => onChange(todayStr())}
        className={cn(
          'flex-1 py-1.5 px-2 rounded-[8px] text-[13px] font-semibold transition-all duration-200 ios-btn',
          isToday(value)
            ? 'ios-segmented-item-active'
            : 'ios-segmented-item-inactive hover:text-foreground',
        )}
      >
        Today
      </button>
      <button
        onClick={quickTomorrow}
        className={cn(
          'flex-1 py-1.5 px-2 rounded-[8px] text-[13px] font-semibold transition-all duration-200 ios-btn',
          isTomorrow(value)
            ? 'ios-segmented-item-active'
            : 'ios-segmented-item-inactive hover:text-foreground',
        )}
      >
        Tomorrow
      </button>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            className={cn(
              'flex-1 py-1.5 px-2 rounded-[8px] text-[13px] font-semibold transition-all duration-200 ios-btn flex items-center justify-center gap-1.5',
              !isToday(value) && !isTomorrow(value)
                ? 'ios-segmented-item-active'
                : 'ios-segmented-item-inactive hover:text-foreground',
            )}
          >
            <CalendarIcon className="w-3.5 h-3.5" />
            <span className="truncate">{!isToday(value) && !isTomorrow(value) ? fmtDateShort(value) : 'Pick date'}</span>
            <ChevronDown className="w-3 h-3 opacity-50" />
          </button>
        </PopoverTrigger>
        <PopoverContent className="w-auto p-0 rounded-2xl shadow-xl border border-black/[0.08] dark:border-white/[0.12]" align="center">
          <Calendar
            mode="single"
            selected={selectedDate}
            onSelect={handleSelect}
            disabled={[{ before: today }]}
            initialFocus
          />
        </PopoverContent>
      </Popover>
    </div>
  );
}
