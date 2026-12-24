import { describe, expect, test } from 'vitest';

import {
  isKeptReview,
  keptReviewOf,
  offKeptReview,
  restoredReviewOf,
  type KeptReviewSource,
} from '../../hooks/review/kept';
import type { KeptReview } from '../../types';

const leg = (done: boolean, capped = false) => ({
  type: 'review-cycle:code-reviewer',
  counts: true,
  spawnTree: 't1',
  done,
  capped,
  counted: false,
  spawnedAt: 1000,
  runFrom: 1000,
  isLost: false,
});

const SPEND = { steps: 2, input: 4, cacheWrite: 10, cacheRead: 80, output: 6 };

function source(): KeptReviewSource {
  return {
    reviews: [{ type: 'codex', trees: ['t0', 't1'], reviewedPaths: ['a.ts'] }],
    legs: new Map([
      [
        'running',
        {
          ...leg(false),
          spend: SPEND,
          timer: { cancel: () => null },
        },
      ],
      ['finished', { ...leg(true), timer: null }],
    ]),
    round: { tree: 't1', n: 2, first: 't0', counted: false },
    turn: { tree: 't1', nudged: true, prWindow: false },
    dropped: [{ agentId: 'x', text: 'no receipt', old: false }],
    capped: ['y'],
    scratch: ['/tmp/s'],
    reviewerChanges: ['git add'],
    reviewing: '# Review cycle',
    roundTrees: ['t0', 't1'],
    churnSession: 's1',
    held: true,
    took: { runs: [[1000, 61_000]], untimed: 1, spend: SPEND },
  };
}

// What a reload reads back: a copy, sharing nothing with the state it came from.
const roundTrip = (k: KeptReview): unknown => structuredClone(k);

describe('keptReviewOf', () => {
  test('drops each leg timer', () => {
    const k = keptReviewOf(source());
    expect(k.legs).toEqual([
      ['running', { ...leg(false), spend: SPEND }],
      ['finished', leg(true)],
    ]);
    expect(Object.keys(k.turn).toSorted()).toEqual(['nudged', 'prWindow', 'tree']);
  });

  test('copies each field from its own source field', () => {
    const s = source();
    expect(keptReviewOf(s)).toMatchObject({
      reviews: s.reviews,
      turn: s.turn,
      dropped: s.dropped,
      capped: ['y'],
      scratch: ['/tmp/s'],
      reviewerChanges: ['git add'],
      reviewing: '# Review cycle',
      roundTrees: ['t0', 't1'],
      churnSession: 's1',
      held: true,
      round: s.round,
    });
  });

  test('keeps only the fields a kept leg or turn declares', () => {
    const s = source();
    s.legs = new Map([['l', { ...leg(false), timer: null, abort: 'not kept' } as never]]);
    s.turn = { ...s.turn, grant: 'not kept' } as never;
    const k = keptReviewOf(s);
    expect(k.legs).toEqual([['l', leg(false)]]);
    expect(k.turn).toEqual({ tree: 't1', nudged: true, prWindow: false });
  });

  test('writes a record isKeptReview takes back', () => {
    expect(isKeptReview(roundTrip(keptReviewOf(source())))).toBe(true);
  });
});

describe('restoredReviewOf', () => {
  test('takes back every kept field, legs without a timer', () => {
    const s = source();
    expect(restoredReviewOf(keptReviewOf(s))).toEqual({
      ...s,
      legs: new Map([
        ['running', { ...leg(false), spend: SPEND, timer: null }],
        ['finished', { ...leg(true), timer: null }],
      ]),
    });
  });

  test('takes back no key a record carries beyond the kept fields', () => {
    const k = { ...keptReviewOf(source()), gateOn: false, grant: 'not kept' };
    expect(isKeptReview(k)).toBe(true);
    expect(Object.keys(restoredReviewOf(k)).toSorted()).toEqual(
      Object.keys(keptReviewOf(source())).toSorted(),
    );
  });

  test('takes back only the fields a kept round declares, both ways', () => {
    const s = source();
    s.round = { ...s.round!, note: 'not kept' } as never;
    const k = keptReviewOf(s);
    expect(k.round).toEqual({ tree: 't1', n: 2, first: 't0', counted: false });
    const extra = { ...k, round: { ...k.round!, note: 'not kept' } };
    expect(isKeptReview(extra)).toBe(true);
    expect(restoredReviewOf(extra).round).toEqual(k.round);
  });

  test('takes back round 1 on its first tree', () => {
    const k = roundTrip(keptReviewOf(source())) as Record<string, any>;
    k.round = { tree: 't0', n: 1, first: 't0', counted: false };
    expect(isKeptReview(k)).toBe(true);
  });

  test('takes back a held cycle, and refuses a held that is not a boolean', () => {
    const k = roundTrip(keptReviewOf(source())) as Record<string, any>;
    expect(restoredReviewOf(k as never).held).toBe(true);
    for (const held of [undefined, 'yes', 1, null]) {
      expect(isKeptReview({ ...k, held })).toBe(false);
    }
  });

  test('takes back a turn of its own, not the record’s', () => {
    const k = keptReviewOf(source());
    expect(restoredReviewOf(k).turn).not.toBe(k.turn);
  });

  test('keeps again what it took back', () => {
    const k = keptReviewOf(source());
    expect(keptReviewOf(restoredReviewOf(k))).toEqual(k);
  });
});

describe('isKeptReview', () => {
  type Mutate = (k: Record<string, any>) => void;
  // One field wrong at a time; every other field stays valid.
  const broken: [string, Mutate][] = [
    ['a review with one tree', (k) => (k.reviews[0].trees = ['t0'])],
    ['a review path that is not a string', (k) => (k.reviews[0].reviewedPaths = [1])],
    ['a leg without its id', (k) => (k.legs[0] = [leg(false)])],
    ['a leg with a non-finite spawn time', (k) => (k.legs[0][1].spawnedAt = null)],
    ['a leg flag that is not boolean', (k) => (k.legs[0][1].counted = 'no')],
    ['a leg spend with a negative count', (k) => (k.legs[0][1].spend.output = -1)],
    ['a leg spend missing a count', (k) => delete k.legs[0][1].spend.steps],
    ['a turn tree that is a number', (k) => (k.turn.tree = 1)],
    ['a turn flag that is missing', (k) => delete k.turn.prWindow],
    ['a dropped review without its text', (k) => delete k.dropped[0].text],
    ['a capped leg that is not a string', (k) => (k.capped = [1])],
    ['a review branch that is a number', (k) => (k.reviews[0].branch = 1)],
    ['a review published as false', (k) => (k.reviews[0].published = false)],
    ['a leg spawn branch that is a number', (k) => (k.legs[0][1].spawnBranch = 1)],
    ['a review skill text that is a number', (k) => (k.reviewing = 1)],
    ['no turn', (k) => delete k.turn],
    ['a turn that is a list', (k) => (k.turn = [])],
    ['a review type that is not a string', (k) => (k.reviews[0].type = 1)],
    ['a review tree that is not a string', (k) => (k.reviews[0].trees = ['t0', 1])],
    ['review trees that are not a list', (k) => (k.reviews[0].trees = { 0: 't0', 1: 't1' })],
    ['a leg that is not a pair', (k) => (k.legs[0] = { 0: 'running', 1: leg(false) })],
    ['a leg id that is not a string', (k) => (k.legs[0][0] = 1)],
    ['a leg that is null', (k) => (k.legs[0][1] = null)],
    ['a leg type that is not a string', (k) => (k.legs[0][1].type = 1)],
    ['a leg spawn tree that is a number', (k) => (k.legs[0][1].spawnTree = 1)],
    ...(['counts', 'done', 'capped', 'counted'] as const).map((flag): [string, Mutate] => [
      `a leg ${flag} flag that is a string`,
      (k) => (k.legs[0][1][flag] = 'no'),
    ]),
    ['a nudged flag that is a string', (k) => (k.turn.nudged = 'no')],
    ['a dropped review whose agent is a number', (k) => (k.dropped[0].agentId = 1)],
    ['a dropped review whose age is a string', (k) => (k.dropped[0].old = 'no')],
    ['a scratch directory that is a number', (k) => (k.scratch = [1])],
    ['a reviewer change that is a number', (k) => (k.reviewerChanges = [1])],
    ['review trees that are null', (k) => (k.reviews[0].trees = null)],
    ['no round', (k) => delete k.round],
    ['a round numbered zero', (k) => (k.round.n = 0)],
    ['a round tree that is a number', (k) => (k.round.tree = 1)],
    ['a round without its first tree', (k) => delete k.round.first],
    ['a round counted flag that is a string', (k) => (k.round.counted = 'no')],
    ['round 1 on a tree other than its first', (k) => (k.round.n = 1)],
    ['a round with an empty tree', (k) => (k.round.tree = '')],
    ['a round with an empty first tree', (k) => (k.round.first = '')],
    ['a round numbered past a safe integer', (k) => (k.round.n = 2 ** 53)],
    // A record whose lists are missing or hold null is refused, not thrown on.
    ...(['reviews', 'legs', 'dropped'] as const).flatMap((list): [string, Mutate][] => [
      [`a record without ${list}`, (k) => delete k[list]],
      [`${list} holding null`, (k) => (k[list] = [null])],
    ]),
  ];

  test.each(broken)('refuses %s', (_, mutate) => {
    const k = roundTrip(keptReviewOf(source())) as Record<string, any>;
    mutate(k);
    expect(isKeptReview(k)).toBe(false);
  });

  test('takes a record with no review running', () => {
    const k = roundTrip(keptReviewOf(source())) as Record<string, any>;
    Object.assign(k, { reviewing: null, legs: [], round: null });
    expect(isKeptReview(k)).toBe(true);
  });

  test('takes a leg whose tree was unreadable', () => {
    const k = roundTrip(keptReviewOf(source())) as Record<string, any>;
    k.legs[0][1].spawnTree = null;
    expect(isKeptReview(k)).toBe(true);
  });

  test('refuses what is not a record', () => {
    for (const x of [null, [], 'gate', 1]) expect(isKeptReview(x)).toBe(false);
  });
});

describe('offKeptReview', () => {
  test('keeps settled legs and reviews, and drops what only watching kept true', () => {
    const off = offKeptReview(keptReviewOf(source()));
    expect(off.legs.map(([id]) => id)).toEqual(['finished']);
    expect(off.reviews).toHaveLength(1);
    expect(off.turn).toEqual({ tree: null, nudged: false, prWindow: false });
    expect(off.reviewing).toBeNull();
    expect(isKeptReview(roundTrip(off))).toBe(true);
  });

  test('keeps a capped leg that never finished', () => {
    const s = source();
    s.legs = new Map([['capped', { ...leg(false, true), timer: null }]]);
    expect(offKeptReview(keptReviewOf(s)).legs.map(([id]) => id)).toEqual(['capped']);
  });
});
