import { atom, read, update } from 'claude-code';

import { within, type $ } from '../base/engine';
import {
  isKeptReview,
  keptReviewOf,
  offKeptReview,
  restoredReviewOf,
  type RestoredReview,
} from './kept';
import { overBudget } from './legs';
import { LEG_BUDGET_MS, reviewState, type ReviewState } from './state';
import { recallStoredReviews } from './stored-reviews-io';

// The review gate's memory as the host keeps it: module variables start over
// when the module reloads (a saved hooks file, a /config change), so what the
// gate remembers is copied here after each change and read back at the start.
// Bump the shape whenever KeptReview changes, so a reload into new code starts
// fresh.
export const GATE_SHAPE = 'gate-22';
const gate = atom({ plugin: 'review-cycle', key: 'gate' } as const, null, {
  shape: GATE_SHAPE,
});
let keptText = '';
let isKeepFailing = false;
// Nothing is kept until what a reload left has been taken back, so an early
// save cannot overwrite it.
let isRecalled = false;
// Once per load, at the session start or the first message, whichever comes
// first: a message read before the take-back would be overwritten by it.
let recalling: Promise<void> | null = null;
export function recallReview($: $): Promise<void> {
  return (recalling ??= recallOrSay($).then(() => {
    isRecalled = true;
  }));
}
let saving: Promise<void> = Promise.resolve();
let saves = 0;

// One write at a time, each taking what the gate holds as it runs, so an older
// copy never lands after a newer one. Never throws: the gate's decisions do not
// wait on it.
export function keepReview($: $): Promise<void> {
  saving = saving.then(() => write($));
  return saving;
}

async function write($: $): Promise<void> {
  if (!isRecalled) return;
  try {
    const kept = keptReviewOf(reviewState);
    const text = JSON.stringify(kept);
    if (text === keptText) return;
    // A save that timed out is not cancelled, and `update` retries it; once a
    // newer save has started, it writes back what is stored rather than its own.
    const save = ++saves;
    await within(
      $,
      update($, gate, (stored) => (save === saves ? kept : stored)),
      'saving the gate',
    );
    keptText = text;
    isKeepFailing = false;
  } catch (error) {
    if (!isKeepFailing) {
      $.ui.toast(
        `review-cycle could not keep its record for a reload, so one would forget its reviews: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    isKeepFailing = true;
  }
}

// After a reload, the gate takes back what it remembered, and each leg still
// running gets the rest of its budget. A record it cannot read is set aside
// whole: nothing is taken back from it, so no part of an old record mixes with
// a fresh start.
async function recall($: $): Promise<void> {
  const kept = await within($, read($, gate), 'reading the gate');
  if (kept !== null) {
    if (!isKeptReview(kept)) {
      $.ui.toast(
        'review-cycle could not read the reviews it kept, so it starts this load with none',
      );
    } else {
      const now = await $.clock.now();
      const restored: Pick<ReviewState, keyof RestoredReview> = restoredReviewOf(kept);
      Object.assign(reviewState, restored);
      for (const [id, leg] of reviewState.legs) {
        if (leg.done || leg.capped) continue;
        const left = Math.max(0, LEG_BUDGET_MS - (now - leg.spawnedAt));
        leg.timer = $.clock.after(left, () => overBudget($, id, leg));
      }
      keptText = JSON.stringify(kept);
    }
  }
  if (reviewState.reviews.length === 0) await recallStoredReviews($);
}

// Switched off, the gate watches nothing, so what only watching kept true
// goes; a completed review stays true of the tree it saw.
export async function clearReview($: $): Promise<void> {
  try {
    const kept = await within($, read($, gate), 'reading the gate');
    await within(
      $,
      update($, gate, () => (isKeptReview(kept) ? offKeptReview(kept) : null)),
      'clearing the gate',
    );
  } catch (error) {
    $.ui.toast(
      `review-cycle could not clear what it was watching, so switching it back on may bring back a stale review leg: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

// A take-back that fails is not tried again: by then the session may have moved
// on, and an older record taken back late would undo it. It starts fresh.
async function recallOrSay($: $): Promise<void> {
  try {
    await recall($);
  } catch (error) {
    $.ui.toast(
      `review-cycle could not take back its reviews after a reload, so it starts this load with none: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
