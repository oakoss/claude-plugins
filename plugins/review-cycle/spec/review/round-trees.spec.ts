import { beforeEach, expect, test } from 'vitest';

import {
  addRoundTree,
  churnUnread,
  claimChurn,
  endChurn,
  reviewState,
  ROUND_TREES_CAP,
} from '../../hooks/review/state';

beforeEach(() => {
  endChurn();
});

test('rounds append across a sweep, and endChurn starts afresh', () => {
  addRoundTree('t1');
  addRoundTree('t2');
  addRoundTree('t3');
  expect(reviewState.roundTrees).toEqual(['t1', 't2', 't3']);
  expect(churnUnread()).toBeNull();
  endChurn();
  expect(reviewState.roundTrees).toEqual([]);
  expect(churnUnread()).toBe('no review round kept for this cycle');
});

test('past the cap the trees stop growing and the churn reads unknown', () => {
  for (let i = 0; i <= ROUND_TREES_CAP + 5; i++) addRoundTree(`t${i}`);
  expect(reviewState.roundTrees).toHaveLength(ROUND_TREES_CAP + 1);
  expect(churnUnread()).toBe(`more than ${ROUND_TREES_CAP} review rounds`);
});

test("another session's cycle ends, round and trees; an unrecorded owner is taken over", () => {
  reviewState.churnSession = null;
  addRoundTree('t1');
  claimChurn('s1');
  expect([reviewState.roundTrees, reviewState.churnSession]).toEqual([['t1'], 's1']);
  reviewState.round = { tree: 't1', n: 1, first: 't1', counted: false };
  claimChurn('s1');
  expect(reviewState.roundTrees).toEqual(['t1']);
  claimChurn('s2');
  expect([reviewState.roundTrees, reviewState.round, reviewState.churnSession]).toEqual([
    [],
    null,
    's2',
  ]);
  claimChurn(null);
  expect(reviewState.churnSession).toBe('s2');
});

test("a warning holds until the cycle's churn ends", () => {
  reviewState.summaryWarned = true;
  addRoundTree('t1');
  expect(reviewState.summaryWarned).toBe(true);
  endChurn();
  expect(reviewState.summaryWarned).toBe(false);
});
