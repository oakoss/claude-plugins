import { beforeEach, expect, test } from 'vitest';

import { takeCost } from '../../hooks/review/cost';
import { NO_SPEND, NOTHING_TOOK } from '../../hooks/review/spend';
import {
  addStep,
  claimChurn,
  endRun,
  leaveWorktree,
  loseRun,
  reviewState,
  type Leg,
} from '../../hooks/review/state';

const MIN = 60_000;
const leg = (part: Partial<Leg> = {}): Leg => ({
  type: 'review-cycle:code-reviewer',
  counts: true,
  spawnTree: 't1',
  done: false,
  timer: null,
  spawnedAt: 0,
  runFrom: 0,
  isLost: false,
  capped: false,
  counted: false,
  ...part,
});
const RECORDED = {
  path: 'a.ts',
  line: null,
  kind: 'rebutted',
  finding: 'leaks',
  reason: 'measured',
  source: 'codex',
} as const;
const STEP = { ...NO_SPEND, steps: 1, output: 10 };
const running = (id: string, l: Leg) => {
  reviewState.legs.set(id, l);
  return l;
};

beforeEach(() => {
  reviewState.legs.clear();
  reviewState.codexRead.clear();
  reviewState.took = NOTHING_TOOK;
  reviewState.recorded = [];
});

test('a leg at work again keeps what it took before in this cycle, not the next', () => {
  const l = running('a', leg());
  addStep(l, STEP);
  endRun(l, 2 * MIN);
  running('a', leg({ spawnedAt: 5 * MIN, runFrom: 5 * MIN }));
  expect(takeCost().measured).toMatchObject({ minutes: 2, runs: 1, running: 1, output: 10 });
  const again = reviewState.legs.get('a')!;
  endRun(again, 6 * MIN);
  again.done = true;
  expect(takeCost().measured).toMatchObject({ minutes: 1, runs: 1, running: 0, output: 0 });
});

test('a leg that ends unseen is counted, and timed after all when it answers late', () => {
  const l = leg({ done: true });
  loseRun(l);
  loseRun(l);
  expect(reviewState.took).toMatchObject({ runs: [], untimed: 1 });
  endRun(l, 3 * MIN);
  expect(reviewState.took).toMatchObject({ runs: [[0, 3 * MIN]], untimed: 0 });
});

test('an end the clock could not give is untimed', () => {
  endRun(leg(), null);
  expect(reviewState.took).toMatchObject({ runs: [], untimed: 1 });
});

test('a second answer with no spawn between adds the time since the first', () => {
  const l = leg();
  endRun(l, 2 * MIN);
  endRun(l, 12 * MIN);
  expect(takeCost().measured?.minutes).toBe(12);
});

test('a leg that counts toward no review adds nothing', () => {
  const l = leg({ counts: false });
  addStep(l, STEP);
  endRun(l, MIN);
  loseRun(l);
  expect(reviewState.took).toEqual(NOTHING_TOOK);
  expect(takeCost()).not.toHaveProperty('measured');
});

test('what a summary took goes back beside what came since', () => {
  const l = leg();
  endRun(l, MIN);
  reviewState.codexRead.set('log', 7);
  const { putBack } = takeCost();
  expect(reviewState.took).toEqual(NOTHING_TOOK);
  addStep(l, STEP);
  putBack();
  expect(takeCost().measured).toMatchObject({ runs: 1, steps: 1, codexTokens: 7 });
});

test('a finished leg goes with the total, and back unless it was sent out again', () => {
  const [a, b] = [running('a', leg({ done: true })), running('b', leg({ done: true }))];
  loseRun(a);
  const { putBack } = takeCost();
  expect(reviewState.legs.size).toBe(0);
  const again = running('a', leg({ spawnedAt: 9 }));
  putBack();
  expect([reviewState.legs.get('a'), reviewState.legs.get('b')]).toEqual([again, b]);
  expect(reviewState.took.untimed).toBe(1);
});

test.each([
  ['a new session', () => claimChurn('two')],
  ['another worktree', () => leaveWorktree(null)],
])('a cycle abandoned for %s takes its cost with it', (_, leave) => {
  reviewState.churnSession = null;
  claimChurn('one');
  endRun(leg(), MIN);
  reviewState.codexRead.set('log', 7);
  claimChurn('one');
  expect(reviewState.took.runs).toHaveLength(1);
  reviewState.recorded = [RECORDED];
  leave();
  const taken = takeCost();
  expect(taken).not.toHaveProperty('measured');
  expect(taken.recorded).toEqual([]);
});

test('what the cycle recorded in the ledger is taken once, and goes back in order', () => {
  reviewState.recorded = [RECORDED];
  const { recorded, putBack } = takeCost();
  expect([recorded, reviewState.recorded]).toEqual([[RECORDED], []]);
  const later = { ...RECORDED, finding: 'later' };
  reviewState.recorded = [later];
  putBack();
  expect(reviewState.recorded).toEqual([RECORDED, later]);
});

test.each([
  ['a new session', () => claimChurn('two')],
  ['another worktree', () => leaveWorktree(null)],
])('a leg of a cycle abandoned for %s adds nothing to the next one', (_, leave) => {
  reviewState.churnSession = 'one';
  const [atWork, lost] = [running('a', leg()), running('b', leg({ done: true }))];
  loseRun(lost);
  leave();
  addStep(atWork, STEP);
  expect(takeCost()).not.toHaveProperty('measured');
  loseRun(atWork);
  endRun(atWork, 20 * MIN);
  endRun(lost, 20 * MIN);
  expect(reviewState.took).toEqual(NOTHING_TOOK);
});
