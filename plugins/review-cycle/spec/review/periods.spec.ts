import { expect, test } from 'vitest';

import { cycleOf } from '../../hooks/review/cycles';
import { groupBy, periodOf, rollupsBy } from '../../hooks/review/periods';

test.each([
  ['2026-12-10', 'day', '2026-12-10'],
  ['2026-12-10', 'month', '2026-12-01'],
  ['2026-12-07', 'week', '2026-12-07'],
  ['2026-12-10', 'week', '2026-12-07'],
  ['2026-12-13', 'week', '2026-12-07'],
  ['2026-01-01', 'week', '2025-12-29'],
] as const)('%s by %s starts %s', (day, by, start) => {
  expect(periodOf(day, by)).toBe(start);
});

const cycle = (date: string, head: string) => cycleOf('Iterations: 1 (converged)', date, head);

test('group cycles oldest period first', () => {
  const groups = groupBy(
    [
      cycle('2026-12-14', 'c'),
      cycle('2026-12-01', 'a'),
      cycle('2026-12-08', 'd'),
      cycle('2026-12-02', 'b'),
    ],
    'week',
  );
  expect(groups.map(([from, cs]) => [from, cs.map((c) => c.head)])).toEqual([
    ['2026-11-30', ['a', 'b']],
    ['2026-12-07', ['d']],
    ['2026-12-14', ['c']],
  ]);
});

test("total each period's cycles, without recent", () => {
  const rollups = rollupsBy([cycle('2026-12-01', 'a'), cycle('2026-12-14', 'b')], 'month');
  expect(rollups.map((r) => [r.from, r.cycles, 'recent' in r])).toEqual([['2026-12-01', 2, false]]);
});

test.each([['year'], [7], [null]])('refuse %j as a period, naming the periods', (by) => {
  expect(() => rollupsBy([], by)).toThrow('give day, week, month');
});
