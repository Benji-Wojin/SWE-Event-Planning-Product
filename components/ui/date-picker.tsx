'use client';

import { useState } from 'react';
import { CalendarIcon, XIcon } from 'lucide-react';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import {
  buildDatePresets,
  formatDisplayDay,
  formatIsoDay,
  parseIsoDay,
  relativeDayHint,
} from '@/lib/date-picker-utils';

export type DatePickerProps = {
  id?: string;
  name?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  minDate?: string;
  disabled?: boolean;
  className?: string;
};

/**
 * Tactile popover calendar date selector storing canonical `YYYY-MM-DD` strings.
 * Includes quick-jump presets (`Today`, `Next Fri`, `In 2 wks`, `In 1 mo`), month/year
 * dropdown navigation, relative day context, and one-click clearing.
 */
export function DatePicker({
  id,
  name,
  value,
  onChange,
  placeholder = 'Pick a date',
  minDate,
  disabled = false,
  className,
}: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const selected = parseIsoDay(value);
  const min = minDate ? parseIsoDay(minDate) : undefined;
  const display = formatDisplayDay(value);
  const hint = relativeDayHint(value);
  const presets = buildDatePresets(new Date(), minDate);
  const currentYear = new Date().getFullYear();

  function selectDate(date: Date | undefined) {
    onChange(date ? formatIsoDay(date) : '');
    setOpen(false);
  }

  return (
    <div className={cn('relative flex items-center', className)}>
      {name && <input type="hidden" name={name} value={value} />}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          id={id}
          type="button"
          disabled={disabled}
          aria-haspopup="dialog"
          aria-expanded={open}
          className={cn(
            'group flex h-11 w-full items-center gap-2.5 rounded-md border border-input bg-background px-3 text-left text-base shadow-xs outline-none transition-[color,border-color,box-shadow] hover:border-foreground/30 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50',
            display ? 'pr-9 text-foreground' : 'text-muted-foreground',
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              'flex size-6 shrink-0 items-center justify-center rounded-md transition-colors',
              display
                ? 'bg-primary/12 text-primary'
                : 'bg-muted text-muted-foreground group-hover:text-foreground',
            )}
          >
            <CalendarIcon className="size-3.5" />
          </span>
          <span className="min-w-0 flex-1 truncate tabular-nums">
            {display || placeholder}
          </span>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          sideOffset={6}
          className="w-auto overflow-hidden rounded-xl border border-border/80 bg-popover p-0 shadow-xl ring-1 ring-foreground/5"
        >
          {presets.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 border-b border-border/60 bg-muted/35 px-3 py-2.5">
              {presets.map(preset => {
                const active = value === preset.value;
                return (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => {
                      onChange(preset.value);
                      setOpen(false);
                    }}
                    className={cn(
                      'rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                      active
                        ? 'border-primary bg-primary text-primary-foreground shadow-xs'
                        : 'border-border/80 bg-background text-foreground hover:border-primary/40 hover:bg-accent',
                    )}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          )}
          <div className="p-2.5">
            <Calendar
              mode="single"
              captionLayout="dropdown"
              startMonth={new Date(currentYear - 1, 0)}
              endMonth={new Date(currentYear + 6, 11)}
              selected={selected}
              defaultMonth={selected || min || new Date()}
              disabled={min ? { before: min } : undefined}
              onSelect={selectDate}
              className="p-1 [--cell-radius:0.5rem] [--cell-size:2.25rem]"
              classNames={{
                month: 'flex w-full flex-col gap-3',
                weekdays: 'flex gap-0.5',
                weekday: 'flex-1 text-center text-[0.72rem] font-medium uppercase tracking-wider text-muted-foreground select-none',
                week: 'mt-1 flex w-full gap-0.5',
                day: 'group/day relative aspect-square h-full w-full rounded-(--cell-radius) p-0 text-center tabular-nums select-none',
                today: 'rounded-(--cell-radius) bg-accent/80 font-semibold text-foreground ring-1 ring-primary/30 data-[selected=true]:ring-0',
              }}
            />
          </div>
          <div className="flex items-center justify-between border-t border-border/60 bg-muted/25 px-3 py-2 text-xs">
            <span className="font-medium text-muted-foreground tabular-nums">
              {display ? `${display}${hint ? ` · ${hint}` : ''}` : 'No date selected'}
            </span>
            {value && (
              <button
                type="button"
                onClick={() => {
                  onChange('');
                  setOpen(false);
                }}
                className="font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground"
              >
                Clear
              </button>
            )}
          </div>
        </PopoverContent>
      </Popover>
      {display && !disabled && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label="Clear date"
          className="absolute right-2 flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
        >
          <XIcon className="size-3.5" />
        </button>
      )}
    </div>
  );
}
