// What a hold holds, how two holds combine, and how a message moves the one
// in force. Pure, and imports only the ladder, so the reader and the gate
// read one order.

import { asks, atOrAbove, type Ladder, type Step } from './ladder';

// Lowest first: a hold of one holds those after it, so the first of these an
// offer names is the one a decline holds.
export const HOLD_STEPS = ['push', 'pr', 'merge', 'approve', 'release', 'comment'] as const;
export type HoldStep = (typeof HOLD_STEPS)[number];
export type HoldReason = Readonly<{ step: HoldStep; how: 'mentioned' | 'declined' }>;
export type Hold = HoldReason | null;
// `floor` is every hold in force combined; `declined` the declines alone,
// which outlast the message that made them.
export type HoldState = Readonly<{ floor: HoldReason; declined: HoldReason | null }> | null;

// The ladder's order: a reply on GitHub sits above every rung.
function reaches(held: HoldReason, step: Step | 'comment'): boolean {
  if (step === 'commit') return false;
  if (step === 'comment') return true;
  return held.step !== 'comment' && atOrAbove(step, held.step);
}

// A mention of another step holds no reply.
export function holds(held: Hold, step: Step | 'comment'): boolean {
  if (held === null || !reaches(held, step)) return false;
  return step !== 'comment' || held.how === 'declined' || held.step === 'comment';
}

export function holdsReply(state: HoldState): boolean {
  return holds(state?.floor ?? null, 'comment') || holds(state?.declined ?? null, 'comment');
}

// Whether the setting runs a step nobody asked for: below its rung, unheld.
export function settingLets(step: Step, ladder: Ladder, held: Hold): boolean {
  return !holds(held, step) && !asks(ladder, step);
}

// The hold that holds more, the first on a tie.
export function lowerHold(a: Hold, b: HoldReason): HoldReason;
export function lowerHold(a: Hold, b: Hold): Hold;
export function lowerHold(a: Hold, b: Hold): Hold {
  if (a === null || b === null) return a ?? b;
  return reaches(a, b.step) ? a : b;
}

// A request lifts the hold before it; what the same message holds still holds.
// A new typed message ends the mentions before it; one queued into a running
// turn joins that turn's.
export function holdAfter(prev: HoldState, lifts: boolean, hold: Hold, fresh: boolean): HoldState {
  const kept = lifts || prev === null ? null : fresh ? prev.declined : prev.floor;
  const declined = lifts ? null : (prev?.declined ?? null);
  if (hold === null) return kept === null ? null : { floor: kept, declined };
  return {
    floor: lowerHold(kept, hold),
    declined: hold.how === 'declined' ? lowerHold(declined, hold) : declined,
  };
}
