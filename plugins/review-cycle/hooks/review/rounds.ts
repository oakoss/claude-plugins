// How many review rounds each push took, kept per repository so a change to
// the review loop can be measured by rounds to converge. Pure; `storeOf`
// in base/engine.ts binds the store.

import { entryName, prune, readJournal, writeEntry } from '../base/journal';
import type { Store } from '../base/store';
import { hashOf } from './ledger/ledger';
import type { Round } from './state';

// A leg on a tree other than `prev`'s starts the next round. Measured
// 2026-12-07 over 35 later rounds: none passed its findings to the status tool
// unprompted, so from round 3 an uncounted previous round is noted.
export function nextRound(prev: Round | null, tree: string): { round: Round; note: string | null } {
  const round: Round = {
    tree,
    n: prev === null ? 1 : prev.n + 1,
    first: prev?.first ?? tree,
    counted: false,
  };
  if (prev === null || round.n < 3 || prev.counted) return { round, note: null };
  return {
    round,
    note: `review-cycle: this is review round ${round.n}, and round ${prev.n}'s findings were not counted. From now on, as soon as a round's legs report and before fixing anything, pass that round's findings to mcp__review-cycle__status as \`findings\` (\`[]\` when it had none) with \`since: "${round.first}"\`, the tree round 1 was given, and \`confirmation: true\` for a confirmation pass, so a cycle whose fixes keep generating findings holds (\`ownWork.hold\`).`,
  };
}

// A round is one tree reviewers were given: a fan-out and its confirmation
// passes each count once, however many legs ran on it.
export function roundsOf(reviews: readonly { trees: readonly [string, string] }[]): number {
  return new Set(reviews.map((r) => r.trees[0])).size;
}

// `branch` is absent on entries kept before it was recorded.
export type Rounds = Readonly<{ commit: string; rounds: number; date: string; branch?: string }>;

// Enough to compare before and after a change, small enough to read whole.
export const KEPT = 50;

const isRounds = (x: unknown): x is Rounds =>
  typeof x === 'object' &&
  x !== null &&
  'commit' in x &&
  typeof x.commit === 'string' &&
  'rounds' in x &&
  Number.isInteger(x.rounds) &&
  'date' in x &&
  typeof x.date === 'string' &&
  (!('branch' in x) || typeof x.branch === 'string');

const baseOf = (common: string) => `rounds:${hashOf(common)}@`;

export function readRounds(store: Store, common: string): Promise<Rounds[]> {
  return readJournal(store, baseOf(common), isRounds, KEPT);
}

export async function recordRounds(
  store: Store,
  common: string,
  entry: Rounds,
  at: number,
  tag: string,
): Promise<void> {
  await writeEntry(store, baseOf(common), entryName(at, tag), entry);
  await prune(store, baseOf(common), KEPT);
}
