// Kept cycles grouped by UTC day, week or month, for the status rollup.

import type { Cycle } from './cycles';

export const PERIODS = ['day', 'week', 'month'] as const;
export type Period = (typeof PERIODS)[number];

// The day a period starts: a week starts on its Monday, in UTC.
export function periodOf(day: string, by: Period): string {
  if (by === 'day') return day;
  if (by === 'month') return `${day.slice(0, 7)}-01`;
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

export function groupBy(cycles: readonly Cycle[], by: Period): [string, Cycle[]][] {
  const groups = new Map<string, Cycle[]>();
  for (const c of cycles) {
    const p = periodOf(c.date, by);
    groups.set(p, [...(groups.get(p) ?? []), c]);
  }
  return [...groups].toSorted(([a], [b]) => (a < b ? -1 : 1));
}
