// Kept cycles grouped by UTC day, week or month, for the status rollup.

import { rollupOf, type Cycle, type Rollup } from './cycles';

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

// Each period's totals, oldest first, without `recent`; `by` as the status tool
// was given it, so a value that names no period throws.
export function rollupsBy(
  cycles: readonly Cycle[],
  by: unknown,
): ({ from: string } & Omit<Rollup, 'recent'>)[] {
  const period = PERIODS.find((p) => p === by);
  if (period === undefined) {
    throw new TypeError(`${JSON.stringify(by)} is no period: give ${PERIODS.join(', ')}`);
  }
  return groupBy(cycles, period).map(([from, group]) => {
    const { recent: _, ...totals } = rollupOf(group);
    return { from, ...totals };
  });
}
