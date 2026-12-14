/**
 * Pure calendar-day helpers for `DatePicker` (`YYYY-MM-DD` strings with zero UTC timezone drift).
 */

const ISO_DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parses a `YYYY-MM-DD` string into a local-midnight `Date`, or `undefined` if invalid. */
export function parseIsoDay(value: string): Date | undefined {
  const match = ISO_DAY_PATTERN.exec(value.trim());
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return undefined;
  }
  return date;
}

/** Formats a local `Date` back into a canonical `YYYY-MM-DD` string without UTC shifting. */
export function formatIsoDay(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Formats `YYYY-MM-DD` into a clean display label like `Fri, Jan 15, 2027`. */
export function formatDisplayDay(value: string): string {
  const date = parseIsoDay(value);
  if (!date) return '';
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(date);
}

/** Returns a concise relative hint (`Today`, `Tomorrow`, `In 14 days`, `3 days ago`). */
export function relativeDayHint(value: string, today: Date = new Date()): string {
  const target = parseIsoDay(value);
  if (!target) return '';
  const startToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const startTarget = new Date(target.getFullYear(), target.getMonth(), target.getDate());
  const diffDays = Math.round((startTarget.getTime() - startToday.getTime()) / 86400000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Tomorrow';
  if (diffDays === -1) return 'Yesterday';
  if (diffDays > 1) return `In ${diffDays} days`;
  return `${Math.abs(diffDays)} days ago`;
}

/** Computes quick-jump preset dates relative to `today` (clamped if `minDate` is supplied). */
export function buildDatePresets(
  today: Date = new Date(),
  minDate?: string,
): { label: string; value: string }[] {
  const base = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const min = minDate ? parseIsoDay(minDate) : undefined;

  const addDays = (days: number) => {
    const next = new Date(base);
    next.setDate(next.getDate() + days);
    return next;
  };

  // Upcoming Friday (at least 1 day ahead, or 7 days if today is Friday)
  const dayOfWeek = base.getDay();
  const daysUntilFriday = ((5 - dayOfWeek + 7) % 7) || 7;
  const nextMonth = new Date(base);
  nextMonth.setMonth(nextMonth.getMonth() + 1);

  const candidates = [
    { label: 'Today', date: base },
    { label: 'Next Fri', date: addDays(daysUntilFriday) },
    { label: 'In 2 wks', date: addDays(14) },
    { label: 'In 1 mo', date: nextMonth },
  ];

  return candidates
    .filter(item => !min || item.date.getTime() >= min.getTime())
    .map(item => ({ label: item.label, value: formatIsoDay(item.date) }));
}
