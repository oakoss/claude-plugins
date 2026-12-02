import type { Timer } from 'claude-code';

import type { KeptReview, KeptSpend } from '../../types';
import type { Equal } from '../base/equal';
import type { Coverage } from './coverage-git';
import type { RestoredReview } from './kept';
import { describeUncovered, uncoveredOf, type Review } from './witness';

// `spawnTree` is null when the tree could not be read as the leg started; such
// a leg reviews nothing, but it is still under way until `done`.
export type Leg = {
  type: string;
  counts: boolean;
  spawnTree: string | null;
  spawnBase?: string;
  done: boolean;
  // Fires once the leg outlives its budget; cancelled when it finishes.
  timer: Timer | null;
  spawnedAt: number;
  capped: boolean;
  // A report of it counted, so a later answer without a receipt drops nothing.
  counted: boolean;
  spend?: KeptSpend;
};

// Measured 2026-09-19 over 138 legs: a fan-out's slowest leg had a median of
// 16 minutes and the slowest normal leg type 25; runaways ran 60 to 70.
export const LEG_BUDGET_MS = 30 * 60_000;

// The user's latest message as the review gate sees it: a fresh message
// replaces it, a prompt queued into the running turn leaves it alone.
export type Turn = {
  // The working tree when it arrived; null when unreadable.
  tree: string | null;
  // Whether the agent was told to review since it arrived.
  nudged: boolean;
  // Legs spawned while review-pr runs review a PR worktree, not this tree.
  prWindow: boolean;
};

export type ReviewState = {
  reviews: Review[];
  legs: Map<string, Leg>;
  turn: Turn;
  // The review reminder the user's next prompt owes the agent, measured from
  // `since`. Apart from `turn`, so a prompt replacing it cannot lose one.
  owed: { since: string } | null;
  // Reviews that ran but could not be recorded, and why: one per leg, since a
  // leg's later report supersedes its earlier one. `old` predates the latest
  // recorded review.
  dropped: { agentId: string; text: string; old: boolean }[];
  // Legs that outlived their budget this cycle, which the session was asked to stop.
  capped: string[];
  // Scratch directories made for review cycles and not yet swept.
  scratch: string[];
  // Whether the sweep tool registered; scratch makes nothing without it.
  sweepServed: boolean;
  // What reviewers' commands changed in the repository under review.
  reviewerChanges: string[];
  // The user's /config value for the end-of-turn review nudge.
  nudge: boolean;
  // Where in `reviews` the next push's rounds start counting.
  roundsFrom: number;
  // The review skill's text from when it loads until a commit lands or the
  // session ends, so a compaction can hand back what its re-attached copy drops.
  reviewing: string | null;
  // Finished Codex logs codex_log read since the last summary: path to tokens.
  codexRead: Map<string, number>;
};

export const reviewState: ReviewState = {
  reviews: [],
  legs: new Map(),
  // No message yet, so nothing to nudge about.
  turn: { tree: null, nudged: true, prWindow: false },
  owed: null,
  dropped: [],
  capped: [],
  scratch: [],
  sweepServed: false,
  reviewerChanges: [],
  nudge: true,
  roundsFrom: 0,
  reviewing: null,
  codexRead: new Map(),
};

// Each kept field matches the gate's own type exactly, so a field added to one
// and not the other fails the typecheck; the rest start over on a reload.
type Unkept = 'owed' | 'sweepServed' | 'nudge' | 'codexRead';
const _keptFields: Equal<Exclude<keyof ReviewState, Unkept>, keyof KeptReview> = true;
const _keptLeg: Equal<Omit<Leg, 'timer'>, KeptReview['legs'][number][1]> = true;
const _keptReview: Equal<Review, KeptReview['reviews'][number]> = true;
const _keptTurn: Equal<Turn, KeptReview['turn']> = true;
const _keptDropped: Equal<ReviewState['dropped'][number], KeptReview['dropped'][number]> = true;
// recall's Pick<ReviewState, keyof RestoredReview> annotation is what
// type-checks the values it assigns; this keeps it from reaching state that is
// never kept.
const _restoredKeys: Equal<keyof RestoredReview, keyof KeptReview> = true;

// Why uncovered content is uncovered, including what the gate itself lost.
export function explain(c: Coverage): string {
  const parts = [describeUncovered(uncoveredOf(c.rows))];
  if (c.unread > 0) parts.push(`${c.unread} reviewed tree(s) could not be compared: git failed`);
  const dropped = reviewState.dropped.filter((d) => !d.old).slice(-3);
  if (dropped.length > 0) {
    parts.push(`reviews not counted: ${dropped.map((d) => d.text).join('; ')}`);
  }
  return parts.join('; ');
}

export function drop(agentId: string, text: string): void {
  reviewState.dropped = reviewState.dropped.filter((d) => d.agentId !== agentId);
  reviewState.dropped.push({ agentId, text, old: false });
}

export function runningLeg(agentId: string | undefined): Leg | null {
  const leg = agentId === undefined ? undefined : reviewState.legs.get(agentId);
  return leg && !leg.done ? leg : null;
}
