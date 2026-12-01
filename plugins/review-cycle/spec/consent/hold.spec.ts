import { describe, expect, test } from 'vitest';

import { liftsHold, NO_GRANT, type Grant } from '../../hooks/consent/consent';
import {
  holdAfter,
  holds,
  holdsReply,
  lowerHold,
  type HoldReason,
  type HoldState,
  type HoldStep,
} from '../../hooks/consent/hold';

const mentioned = (step: HoldStep): HoldReason => ({ step, how: 'mentioned' });
const declined = (step: HoldStep): HoldReason => ({ step, how: 'declined' });

const asks = (part: Partial<Grant>): Grant => ({ ...NO_GRANT, ...part });
const held = (step: HoldStep): HoldState => ({ floor: declined(step), declined: declined(step) });

describe('liftsHold', () => {
  test('a request on the way out lifts any hold', () => {
    expect(liftsHold(asks({ pr: true }), held('merge'))).toBe(true);
    expect(liftsHold(asks({ release: true }), held('comment'))).toBe(true);
  });
  test('a reply lifts a hold of replies alone', () => {
    expect(liftsHold(asks({ comment: true }), held('comment'))).toBe(true);
    const under = { floor: mentioned('push'), declined: declined('comment') };
    expect(liftsHold(asks({ comment: true }), under)).toBe(true);
    expect(liftsHold(asks({ comment: true }), held('push'))).toBe(false);
    expect(liftsHold(asks({ comment: true }), null)).toBe(false);
  });
  test('an approval lifts nothing', () => {
    expect(liftsHold(asks({ approve: true }), held('comment'))).toBe(false);
  });
});

describe('holds', () => {
  const STEPS = ['commit', 'push', 'pr', 'merge', 'approve', 'release', 'comment'] as const;
  // The steps each hold holds; approval shares merge's rung. A mention holds a
  // reply only when it named one.
  const HELD: Record<HoldStep, readonly string[]> = {
    push: ['push', 'pr', 'merge', 'approve', 'release', 'comment'],
    pr: ['pr', 'merge', 'approve', 'release', 'comment'],
    merge: ['merge', 'approve', 'release', 'comment'],
    approve: ['merge', 'approve', 'release', 'comment'],
    release: ['release', 'comment'],
    comment: ['comment'],
  };
  test.each(Object.entries(HELD))('a hold of %s holds %j', (step, steps) => {
    const decline = declined(step as HoldStep);
    expect(STEPS.filter((s) => holds(decline, s))).toEqual(steps);
    const mention = mentioned(step as HoldStep);
    const reply = step === 'comment';
    expect(STEPS.filter((s) => holds(mention, s))).toEqual(
      steps.filter((s) => reply || s !== 'comment'),
    );
  });

  test('nothing held holds nothing', () => {
    expect(STEPS.filter((s) => holds(null, s))).toEqual([]);
  });

  test.each([
    ['push', 'merge', 'push'],
    ['merge', 'push', 'push'],
    ['comment', 'release', 'release'],
    ['release', 'comment', 'release'],
    ['merge', 'approve', 'merge'],
  ] as const)('after a hold of %s, a hold of %s keeps %s', (first, then, kept) => {
    const a = mentioned(first);
    const b = declined(then);
    expect(lowerHold(a, b)?.step).toBe(kept);
    expect(lowerHold(null, b)).toBe(b);
    expect(lowerHold(a, null)).toBe(a);
  });
});

describe('holdsReply', () => {
  test('a mention of another step holds no reply', () => {
    expect(holdsReply({ floor: mentioned('merge'), declined: null })).toBe(false);
  });
  test('a mention of a reply, or any decline, holds one', () => {
    expect(holdsReply({ floor: mentioned('comment'), declined: null })).toBe(true);
    expect(holdsReply(held('push'))).toBe(true);
  });
  test('a declined reply under a lower mention still holds one', () => {
    expect(holdsReply({ floor: mentioned('release'), declined: declined('comment') })).toBe(true);
  });
  test('nothing held holds no reply', () => {
    expect(holdsReply(null)).toBe(false);
  });
});

// Each message is whether it asks for a step, the hold it raises, and whether
// it was queued into the turn the one before it started.
type Message = readonly [lifts: boolean, hold: HoldReason | null, queued?: boolean];

describe('holdAfter', () => {
  const after = (messages: readonly Message[]): HoldState => {
    let state: HoldState = null;
    for (const [lifts, hold, queued] of messages) {
      state = holdAfter(state, lifts, hold, queued !== true);
    }
    return state;
  };

  test.each<[string, readonly Message[], HoldState]>([
    ['nothing held stays so', [[false, null]], null],
    [
      'a mention holds its turn',
      [[false, mentioned('merge')]],
      { floor: mentioned('merge'), declined: null },
    ],
    [
      'a mention ends at the next typed message',
      [
        [false, mentioned('merge')],
        [false, null],
      ],
      null,
    ],
    [
      'a message queued into the turn keeps its mention',
      [
        [false, mentioned('push')],
        [false, null, true],
      ],
      { floor: mentioned('push'), declined: null },
    ],
    [
      'a higher mention queued into the turn keeps the lower one',
      [
        [false, mentioned('push')],
        [false, mentioned('merge'), true],
      ],
      { floor: mentioned('push'), declined: null },
    ],
    [
      'a later mention replaces the earlier one',
      [
        [false, mentioned('push')],
        [false, mentioned('merge')],
      ],
      { floor: mentioned('merge'), declined: null },
    ],
    [
      'a decline lowers the floor and lasts',
      [
        [false, mentioned('merge')],
        [false, declined('push')],
        [false, null],
      ],
      { floor: declined('push'), declined: declined('push') },
    ],
    [
      'a decline outlasts a later, higher mention',
      [
        [false, declined('push')],
        [false, mentioned('merge')],
      ],
      { floor: declined('push'), declined: declined('push') },
    ],
    [
      'a lower mention over a decline ends, and the decline holds again',
      [
        [false, declined('merge')],
        [false, mentioned('push')],
        [false, null],
      ],
      { floor: declined('merge'), declined: declined('merge') },
    ],
    [
      'a request lifts the hold, decline included',
      [
        [false, declined('push')],
        [true, null],
      ],
      null,
    ],
    [
      'a request lifts the hold before its own applies',
      [
        [false, declined('push')],
        [true, mentioned('pr')],
      ],
      { floor: mentioned('pr'), declined: null },
    ],
  ])('%s', (_name, messages, expected) => {
    expect(after(messages)).toEqual(expected);
  });
});
