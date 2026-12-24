import type { Timer } from 'claude-code';

import type { KeptReview, KeptSpend, KeptTook } from '../../types';
import type { Equal } from '../base/equal';
import type { Capture } from './containment';
import type { CoverageRows } from './coverage-git';
import type { RestoredReview } from './kept';
import type { NewEntry } from './ledger/ledger';
import { addTook, NO_SPEND, NOTHING_TOOK } from './spend';
import { describeUncovered, uncoveredOf, type Review } from './witness';

// `spawnTree` is null when the tree could not be read as the leg started; such
// a leg reviews nothing, but it is still under way until `done`.
export type Leg = {
  type: string;
  counts: boolean;
  spawnTree: string | null;
  spawnBase?: string;
  spawnBranch?: string | null;
  // The worktree the leg was given, which it stays contained to.
  spawnTop?: string;
  done: boolean;
  // Fires once the leg outlives its budget; cancelled when it finishes.
  timer: Timer | null;
  spawnedAt: number;
  runFrom: number | null;
  isLost: boolean;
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

// Counting legs spawned or resumed on one tree. A new tree starts the next
// round; a landed push, a sweep or a kept summary ends the cycle.
export type Round = {
  tree: string;
  n: number;
  // own-work's `since`.
  first: string;
  counted: boolean;
};

export type ReviewState = {
  reviews: Review[];
  legs: Map<string, Leg>;
  round: Round | null;
  // The own-work note for the Agent or SendMessage call a leg's spawn ran
  // inside; agent.spawn's answer carries no context (measured on 2.1.337).
  roundNote: string | null;
  turn: Turn;
  // The review reminder the user's next prompt owes the agent, measured from
  // `since`. Apart from `turn`, so a prompt replacing it cannot lose one.
  owed: { since: string } | null;
  // The session moved into a worktree whose kept reviews are not yet taken back.
  movedUnread: boolean;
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
  // The review skill's text from when it loads until a push lands, a review-pr
  // sweep or the session ends, so a compaction can hand back what its
  // re-attached copy drops.
  reviewing: string | null;
  // The user's /config value for sending a finished review's findings to tm.
  sendsToTm: boolean;
  // What ledger_record took since the last summary, which sends it to tm.
  recorded: readonly NewEntry[];
  // Finished Codex logs codex_log read since the last summary: path to tokens.
  codexRead: Map<string, number>;
  // Each Codex leg's checkout as codex_command found it, by the id its log names.
  codexStarts: Map<string, { dir: string | null; capture: Capture | 'outside' }>;
  // Outlives endCycle: the sweep ends the cycle before the summary reads it,
  // and a re-review after the sweep belongs to the same cycle.
  roundTrees: string[];
  // The session whose cycle roundTrees belongs to.
  churnSession: string | null;
  // A round of this cycle held (ownWork.hold), so its summary needs a Premise.
  held: boolean;
  // What the legs took since the last kept summary (cost.ts).
  took: KeptTook;
  summaryWarned: boolean;
  // Read at a turn's end so a render never runs git; `stale` lets a turn that
  // changed no files skip the read (186 ms measured on 390 files).
  hint: { unreviewed: number; held: boolean; stale: boolean };
};

export const reviewState: ReviewState = {
  reviews: [],
  legs: new Map(),
  round: null,
  roundNote: null,
  // No message yet, so nothing to nudge about.
  turn: { tree: null, nudged: true, prWindow: false },
  owed: null,
  movedUnread: false,
  dropped: [],
  capped: [],
  scratch: [],
  sweepServed: false,
  reviewerChanges: [],
  nudge: true,
  reviewing: null,
  sendsToTm: false,
  recorded: [],
  codexRead: new Map(),
  codexStarts: new Map(),
  roundTrees: [],
  churnSession: null,
  held: false,
  took: NOTHING_TOOK,
  summaryWarned: false,
  hint: { unreviewed: 0, held: false, stale: true },
};

// Each kept field matches the gate's own type exactly, so a field added to one
// and not the other fails the typecheck; the rest start over on a reload.
type Unkept =
  | 'movedUnread'
  | 'owed'
  | 'sweepServed'
  | 'nudge'
  | 'sendsToTm'
  | 'recorded'
  | 'codexRead'
  | 'codexStarts'
  | 'roundNote'
  | 'summaryWarned'
  | 'hint';
const _keptFields: Equal<Exclude<keyof ReviewState, Unkept>, keyof KeptReview> = true;
const _keptLeg: Equal<Omit<Leg, 'timer'>, KeptReview['legs'][number][1]> = true;
const _keptReview: Equal<Review, KeptReview['reviews'][number]> = true;
const _keptTurn: Equal<Turn, KeptReview['turn']> = true;
const _keptDropped: Equal<ReviewState['dropped'][number], KeptReview['dropped'][number]> = true;
const _keptRound: Equal<ReviewState['round'], KeptReview['round']> = true;
// recall's Pick<ReviewState, keyof RestoredReview> annotation is what
// type-checks the values it assigns; this keeps it from reaching state that is
// never kept.
const _restoredKeys: Equal<keyof RestoredReview, keyof KeptReview> = true;

// Why uncovered content is uncovered, including what the gate itself lost.
export function explain(c: CoverageRows): string {
  const parts = [describeUncovered(uncoveredOf(c.rows))];
  if (c.unread > 0) parts.push(`${c.unread} reviewed tree(s) could not be compared: git failed`);
  const dropped = reviewState.dropped.filter((d) => !d.old).slice(-3);
  if (dropped.length > 0) {
    parts.push(`reviews not counted: ${dropped.map((d) => d.text).join('; ')}`);
  }
  return parts.join('; ');
}

// A note not yet delivered names the ended cycle's first tree, so it goes too.
export function endCycle(): void {
  reviewState.round = null;
  reviewState.roundNote = null;
  reviewState.codexStarts.clear();
}

// A kept summary, a landed push or a new session closes the cycle's churn; a
// sweep does not.
export function endChurn(): void {
  reviewState.roundTrees = [];
  reviewState.held = false;
  reviewState.summaryWarned = false;
}

// A cycle left without a summary takes what its summary would have told with
// it, or the next one's would include it, and so do the legs it sent, which can still answer.
function dropCost(): void {
  for (const leg of reviewState.legs.values()) leg.runFrom = null;
  reviewState.took = NOTHING_TOOK;
  reviewState.codexRead.clear();
  reviewState.recorded = [];
}

// The cycle belongs to `session`: another session's cycle ends, round and
// trees together; an unrecorded owner is taken over as it stands.
export function claimChurn(session: string | null): void {
  if (session === null || session === reviewState.churnSession) return;
  if (reviewState.churnSession !== null) {
    endCycle();
    endChurn();
    dropCost();
  }
  reviewState.churnSession = session;
}

// Past this many rounds the churn reads unknown rather than growing the kept
// record and the reads each status call makes.
export const ROUND_TREES_CAP = 50;

export function addRoundTree(tree: string): void {
  if (reviewState.roundTrees.length > ROUND_TREES_CAP) return;
  reviewState.roundTrees = [...reviewState.roundTrees, tree];
}

// Why the cycle's churn cannot be read from its trees, or null when it can.
export function churnUnread(): string | null {
  if (reviewState.roundTrees.length === 0) return 'no review round kept for this cycle';
  if (reviewState.roundTrees.length > ROUND_TREES_CAP) {
    return `more than ${ROUND_TREES_CAP} review rounds`;
  }
  return null;
}

export function drop(agentId: string, text: string): void {
  reviewState.dropped = reviewState.dropped.filter((d) => d.agentId !== agentId);
  reviewState.dropped.push({ agentId, text, old: false });
}

// The cycle's cost is totalled in `took`, apart from the legs: one sent back,
// stopped or still running changes nothing it took before.

// The leg answered at `now`, null when the clock could not be read. One that
// answers again with no spawn between was at work since its last answer.
export function endRun(leg: Leg, now: number | null): void {
  if (!leg.counts || leg.runFrom === null) return;
  const end = now === null ? null : Math.max(now, leg.runFrom);
  reviewState.took = addTook(reviewState.took, {
    runs: end === null ? [] : [[leg.runFrom, end]],
    // A leg given up on that answers after all is no longer untimed.
    untimed: (end === null ? 1 : 0) - (leg.isLost ? 1 : 0),
    spend: NO_SPEND,
  });
  leg.isLost = false;
  leg.runFrom = end ?? leg.runFrom;
}

// The leg ended without answering, so when is unknown.
export function loseRun(leg: Leg): void {
  if (!leg.counts || leg.runFrom === null || leg.isLost) return;
  leg.isLost = true;
  reviewState.took = addTook(reviewState.took, { ...NOTHING_TOOK, untimed: 1 });
}

export function addStep(leg: Leg, spend: KeptSpend): void {
  if (!leg.counts || leg.runFrom === null) return;
  reviewState.took = addTook(reviewState.took, { ...NOTHING_TOOK, spend });
}

const ENDED: ReadonlySet<string> = new Set(['completed', 'failed', 'killed']);

// A leg that ended without a turn.complete reads as running until this; a
// pending, waiting or idle agent is still alive. A dead teammate pane can stay
// `idle` and hide the hint line, which beats ending a live leg's containment.
export function settleEndedLegs(agents: readonly { id: string; status: string }[]): void {
  const alive = new Set(agents.filter((a) => !ENDED.has(a.status)).map((a) => a.id));
  for (const [id, leg] of reviewState.legs) {
    if (!inFlight(leg) || alive.has(id)) continue;
    leg.done = true;
    loseRun(leg);
  }
}

// A cycle belongs to the worktree it ran in. A leg still running reviews a
// tree the session has left, so it is not recorded and that worktree reviews
// again. The turn measures from `tree`, the new worktree's, so its existing
// changes are not the turn's; null skips this turn's reminder.
export function leaveWorktree(tree: string | null): void {
  for (const [id, leg] of reviewState.legs) {
    if (!inFlight(leg)) continue;
    leg.counts = false;
    drop(id, `${leg.type}: the session moved to another worktree while it ran`);
  }
  endCycle();
  endChurn();
  dropCost();
  reviewState.owed = null;
  reviewState.turn.tree = tree;
  reviewState.hint.stale = true;
  reviewState.movedUnread = true;
}

// Counted or not: a review-pr leg's commands are contained too.
export function runningLeg(agentId: string | undefined): Leg | null {
  const leg = agentId === undefined ? undefined : reviewState.legs.get(agentId);
  return leg && !leg.done ? leg : null;
}

// A counted leg whose review has not landed yet.
export const inFlight = (leg: Leg): boolean => leg.counts && !leg.done;
export const anyInFlight = (): boolean =>
  [...reviewState.legs.values()].some((leg) => inFlight(leg));
