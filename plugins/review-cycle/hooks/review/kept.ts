import type { KeptLeg, KeptReview } from '../../types';
import { isSpend, isTook } from './spend';

// The tag a KeptReview is kept under: bump it whenever KeptReview changes, so a
// reload into new code starts fresh.
export const GATE_SHAPE = 'gate-24';

// The review gate's state as keptOf reads it. Leg, turn and round fields are
// copied by name; the rest pass through, held to KeptReview by state.ts's Equal checks.
export type KeptReviewSource = Omit<KeptReview, 'legs'> & {
  legs: ReadonlyMap<string, KeptLeg & { timer: unknown }>;
};

type KeptRound = NonNullable<KeptReview['round']>;

function roundOf(r: KeptReview['round']): KeptReview['round'] {
  if (r === null) return null;
  const { tree, n, first, counted } = r;
  return { tree, n, first, counted } satisfies Record<keyof KeptRound, unknown>;
}

export function keptReviewOf(s: KeptReviewSource): KeptReview {
  const { tree, nudged, prWindow } = s.turn;
  return {
    reviews: s.reviews,
    legs: [...s.legs].map(([id, l]) => [
      id,
      {
        type: l.type,
        counts: l.counts,
        spawnTree: l.spawnTree,
        spawnBase: l.spawnBase,
        done: l.done,
        capped: l.capped,
        counted: l.counted,
        spawnedAt: l.spawnedAt,
        runFrom: l.runFrom,
        isLost: l.isLost,
        spawnBranch: l.spawnBranch,
        spawnTop: l.spawnTop,
        spend: l.spend,
      } satisfies Record<keyof KeptLeg, unknown>,
    ]),
    round: roundOf(s.round),
    turn: { tree, nudged, prWindow } satisfies Record<keyof KeptReview['turn'], unknown>,
    dropped: s.dropped,
    capped: s.capped,
    scratch: s.scratch,
    reviewerChanges: s.reviewerChanges,
    reviewing: s.reviewing,
    roundTrees: s.roundTrees,
    churnSession: s.churnSession,
    held: s.held,
    took: s.took,
  };
}

// The review gate's state as a reload takes it back, keptReviewOf's inverse: a
// leg's timer is armed again by the caller.
export type RestoredReview = Omit<KeptReview, 'legs'> & {
  legs: Map<string, KeptLeg & { timer: null }>;
};

// Named field by field: a record isKeptReview accepts may carry other keys,
// which must not reach the gate's state.
export function restoredReviewOf(k: KeptReview): RestoredReview {
  return {
    reviews: k.reviews,
    legs: new Map(k.legs.map(([id, leg]) => [id, { ...leg, timer: null }])),
    round: roundOf(k.round),
    turn: { ...k.turn },
    dropped: k.dropped,
    capped: k.capped,
    scratch: k.scratch,
    reviewerChanges: k.reviewerChanges,
    reviewing: k.reviewing,
    roundTrees: k.roundTrees,
    churnSession: k.churnSession,
    held: k.held,
    took: k.took,
  } satisfies Record<keyof RestoredReview, unknown>;
}

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);
const isStrings = (x: unknown): x is string[] =>
  Array.isArray(x) && x.every((s) => typeof s === 'string');
const flags = (o: Record<string, unknown>, keys: readonly string[]) =>
  keys.every((key) => typeof o[key] === 'boolean');

function isReview(r: unknown): boolean {
  return (
    isRecord(r) &&
    typeof r.type === 'string' &&
    Array.isArray(r.trees) &&
    r.trees.length === 2 &&
    isStrings(r.trees) &&
    isStrings(r.reviewedPaths) &&
    (r.branch === undefined || r.branch === null || typeof r.branch === 'string') &&
    (r.published === undefined || r.published === true)
  );
}

function isLeg(entry: unknown): boolean {
  if (!Array.isArray(entry) || typeof entry[0] !== 'string' || !isRecord(entry[1])) return false;
  const leg = entry[1];
  return (
    typeof leg.type === 'string' &&
    (leg.spawnTree === null || typeof leg.spawnTree === 'string') &&
    (leg.spawnBase === undefined || typeof leg.spawnBase === 'string') &&
    (leg.spawnBranch === undefined ||
      leg.spawnBranch === null ||
      typeof leg.spawnBranch === 'string') &&
    (leg.spawnTop === undefined || typeof leg.spawnTop === 'string') &&
    Number.isFinite(leg.spawnedAt) &&
    (leg.runFrom === null || Number.isFinite(leg.runFrom)) &&
    (leg.spend === undefined || isSpend(leg.spend)) &&
    flags(leg, ['counts', 'done', 'capped', 'counted', 'isLost'])
  );
}

const isFilled = (x: unknown): x is string => typeof x === 'string' && x !== '';

function isRound(r: unknown): boolean {
  return (
    r === null ||
    (isRecord(r) &&
      isFilled(r.tree) &&
      isFilled(r.first) &&
      Number.isSafeInteger(r.n) &&
      (r.n as number) >= 1 &&
      // Round 1 is the cycle's first tree.
      (r.n !== 1 || r.first === r.tree) &&
      typeof r.counted === 'boolean')
  );
}

// While off, a running leg finishes; a finished or capped leg is already
// settled.
export function offKeptReview(k: KeptReview): KeptReview {
  return {
    ...k,
    legs: k.legs.filter(([, leg]) => leg.done || leg.capped),
    turn: { tree: null, nudged: false, prWindow: false },
    reviewing: null,
  };
}

// Every field the gate reads, element by element, so taking a record back
// cannot throw or leave a field unset; the shape tag declines one an older
// KeptReview wrote.
export function isKeptReview(k: unknown): k is KeptReview {
  if (!isRecord(k) || !isRecord(k.turn)) return false;
  const t = k.turn;
  return (
    Array.isArray(k.reviews) &&
    k.reviews.every(isReview) &&
    Array.isArray(k.legs) &&
    k.legs.every(isLeg) &&
    isRound(k.round) &&
    (t.tree === null || typeof t.tree === 'string') &&
    flags(t, ['nudged', 'prWindow']) &&
    Array.isArray(k.dropped) &&
    k.dropped.every(
      (x) =>
        isRecord(x) &&
        typeof x.agentId === 'string' &&
        typeof x.text === 'string' &&
        typeof x.old === 'boolean',
    ) &&
    isStrings(k.capped) &&
    isStrings(k.scratch) &&
    isStrings(k.reviewerChanges) &&
    (k.reviewing === null || typeof k.reviewing === 'string') &&
    isStrings(k.roundTrees) &&
    (k.churnSession === null || typeof k.churnSession === 'string') &&
    isTook(k.took) &&
    typeof k.held === 'boolean'
  );
}
