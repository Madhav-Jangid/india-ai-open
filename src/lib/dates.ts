// Delivery dates are calendar days in IST, written YYYY-MM-DD.
const IST_OFFSET_MS = 5.5 * 3600_000;

export const clock = { now: () => new Date() };

export function todayIst(now = clock.now()): string {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export const weekday = (date: string) => new Date(date + 'T00:00:00Z').getUTCDay();

// The hour (IST) at which each delivery slot of the day ends.
const SLOT_END_HOUR = { morning: 12, afternoon: 16, evening: 20 };

export function slotOver(date: string, slot: keyof typeof SLOT_END_HOUR, now = clock.now()): boolean {
  const hour = new Date(now.getTime() + IST_OFFSET_MS).getUTCHours();
  return date === todayIst(now) && hour >= SLOT_END_HOUR[slot];
}

export type DateProblem = 'sunday' | 'past' | 'too_far' | null;

// Client rule: today to 3 days ahead, never a Sunday.
export function dateProblem(date: string, today = todayIst()): DateProblem {
  if (date < today) return 'past';
  if (date > addDays(today, 3)) return 'too_far';
  if (weekday(date) === 0) return 'sunday';
  return null;
}

export const validDates = (today = todayIst()) =>
  [0, 1, 2, 3].map((n) => addDays(today, n)).filter((d) => weekday(d) !== 0 && !slotOver(d, 'evening'));

export function prettyDate(date: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(date + 'T00:00:00Z'));
}
