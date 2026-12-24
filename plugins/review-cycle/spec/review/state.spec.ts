import { beforeEach, describe, expect, test } from 'vitest';

import {
  anyInFlight,
  drop,
  endCycle,
  inFlight,
  reviewState,
  runningLeg,
  settleEndedLegs,
  type Leg,
} from '../../hooks/review/state';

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

beforeEach(() => {
  reviewState.legs.clear();
  reviewState.dropped = [];
  endCycle();
});

describe('a leg in flight', () => {
  test.each([
    [{}, true],
    [{ done: true }, false],
    [{ counts: false }, false],
    [{ counts: false, done: true }, false],
  ])('%o is in flight: %s', (part, expected) => {
    expect(inFlight(leg(part))).toBe(expected);
  });

  test('anyInFlight asks of every leg', () => {
    expect(anyInFlight()).toBe(false);
    reviewState.legs.set('a', leg({ done: true }));
    reviewState.legs.set('b', leg({ counts: false }));
    expect(anyInFlight()).toBe(false);
    reviewState.legs.set('c', leg());
    expect(anyInFlight()).toBe(true);
  });
});

describe('settleEndedLegs', () => {
  test('ends a counted leg no agent is running, and leaves a live one', () => {
    reviewState.legs.set('gone', leg());
    reviewState.legs.set('idle', leg());
    reviewState.legs.set('failed', leg());
    reviewState.legs.set('completed', leg());
    reviewState.legs.set('killed', leg());
    settleEndedLegs([
      { id: 'idle', status: 'idle' },
      { id: 'failed', status: 'failed' },
      { id: 'completed', status: 'completed' },
      { id: 'killed', status: 'killed' },
    ]);
    for (const id of ['gone', 'failed', 'completed', 'killed']) {
      expect(reviewState.legs.get(id)?.done).toBe(true);
    }
    expect(reviewState.legs.get('idle')?.done).toBe(false);
  });

  test('leaves a leg that counts toward nothing as it was', () => {
    reviewState.legs.set('pr', leg({ counts: false }));
    settleEndedLegs([]);
    expect(reviewState.legs.get('pr')?.done).toBe(false);
  });
});

describe('runningLeg', () => {
  test('is the leg while it runs, counted or not, and null once done or unknown', () => {
    const counted = leg();
    const pr = leg({ counts: false });
    reviewState.legs.set('a', counted);
    reviewState.legs.set('b', pr);
    reviewState.legs.set('c', leg({ done: true }));
    expect(runningLeg('a')).toBe(counted);
    expect(runningLeg('b')).toBe(pr);
    expect(runningLeg('c')).toBeNull();
    expect(runningLeg('missing')).toBeNull();
  });
});

describe('drop', () => {
  test("replaces a leg's earlier entry with a current one", () => {
    drop('a', 'first');
    drop('b', 'other');
    reviewState.dropped = reviewState.dropped.map((d) => ({ ...d, old: d.agentId === 'a' }));
    drop('a', 'second');
    expect(reviewState.dropped).toEqual([
      { agentId: 'b', text: 'other', old: false },
      { agentId: 'a', text: 'second', old: false },
    ]);
  });
});

describe('endCycle', () => {
  test('clears the round, its note and the Codex starts, and keeps the trees', () => {
    reviewState.round = { tree: 't1', n: 1, first: 't1', counted: false };
    reviewState.roundNote = 'note';
    reviewState.codexStarts.set('x', { dir: null, capture: 'outside' });
    reviewState.roundTrees = ['t1'];
    endCycle();
    expect(reviewState.round).toBeNull();
    expect(reviewState.roundNote).toBeNull();
    expect(reviewState.codexStarts.size).toBe(0);
    expect(reviewState.roundTrees).toEqual(['t1']);
  });
});
