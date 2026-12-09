import { expect, test } from 'vitest';

import { branchReviewOf } from '../../hooks/review/branch-review';
import type { Cycle } from '../../hooks/review/cycles';
import type { Rounds } from '../../hooks/review/rounds';

const push = (branch: string | null, rounds: number, commit = 'a'.repeat(12)): Rounds => ({
  commit,
  rounds,
  date: '2026-12-08',
  ...(branch === null ? {} : { branch }),
});

const cycle = (branch: string | null, over: Partial<Cycle> = {}): Cycle => ({
  date: '2026-12-08',
  head: 'b'.repeat(12),
  tier: 'full',
  iterations: 2,
  exit: 'converged',
  fixedCount: 3,
  deferredCount: 1,
  fixed: [],
  deferred: [],
  later: null,
  selfCaused: null,
  ...(branch === null ? {} : { branch }),
  ...over,
});

// Each row is a way the branch's history or another branch's records could
// mislead the section; matching by the recorded branch name settles them all.
test.each([
  [
    'a rebase or amend rewrote every earlier push',
    [push('feat/x', 3, 'c'.repeat(12)), push('feat/x', 1)],
    [],
    4,
    0,
  ],
  ['work reviewed before its first commit', [], [cycle('feat/x', { head: 'e'.repeat(12) })], 0, 1],
  ['another branch holds an identical tree', [push('feat/y', 5)], [cycle('feat/y')], 0, 0],
  ['records kept before they carried a branch', [push(null, 7)], [cycle(null)], 0, 0],
  ['a stack layer below is another branch', [push('feat/x', 2), push('feat/x-base', 4)], [], 2, 0],
])('%s', (_, rounds, cycles, total, kept) => {
  const r = branchReviewOf('feat/x', rounds, cycles);
  expect([r.rounds, r.cycles.length]).toEqual([total, kept]);
});

test("a kept cycle shows its tier, reason, iterations and findings, and nothing it didn't record", () => {
  const r = branchReviewOf(
    'feat/x',
    [],
    [
      cycle('feat/x', { tierReason: '14 changed lines of code' }),
      cycle('feat/x', { fixedCount: null, deferredCount: null }),
    ],
  );
  expect(r.cycles).toEqual([
    {
      date: '2026-12-08',
      head: 'b'.repeat(12),
      tier: 'full',
      tierReason: '14 changed lines of code',
      iterations: 2,
      fixedCount: 3,
      deferredCount: 1,
    },
    {
      date: '2026-12-08',
      head: 'b'.repeat(12),
      tier: 'full',
      iterations: 2,
      fixedCount: null,
      deferredCount: null,
    },
  ]);
});

test('a branch with nothing recorded has none', () => {
  expect(branchReviewOf('feat/x', [], [])).toEqual({
    branch: 'feat/x',
    pushes: [],
    rounds: 0,
    cycles: [],
  });
});
