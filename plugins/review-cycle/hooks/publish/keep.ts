import { atom, read, update } from 'claude-code';

import { storeOf, within, type $ } from '../base/engine';
import {
  isKeptPublish,
  keptPublishOf,
  offKeptPublish,
  restoredPublishOf,
  type RestoredPublish,
} from './kept';
import { publishState, type PublishState } from './state';

// The publish gate's memory as the host keeps it, the standing grants
// included, so a reload mid-step does not ask twice. Bump the shape whenever
// KeptPublish or what a kept grant allows changes, so a reload into new code
// starts fresh.
export const PUBLISH_SHAPE = 'publish-6';
const publish = atom({ plugin: 'review-cycle', key: 'publish' } as const, null, {
  shape: PUBLISH_SHAPE,
});
let keptText = '';
let isKeepFailing = false;
export const keepFailing = (): boolean => isKeepFailing;
// Nothing is kept until what a reload left has been taken back, so an early
// save cannot overwrite it.
let isRecalled = false;
// Once per load, at the session start or the first message, whichever comes
// first: a message read before the take-back would be overwritten by it.
let recalling: Promise<void> | null = null;
export function recallPublish($: $): Promise<void> {
  return (recalling ??= recallOrSay($).then(() => {
    isRecalled = true;
  }));
}
let saving: Promise<void> = Promise.resolve();
let saves = 0;

// One write at a time, each taking what the gate holds as it runs, so an older
// copy never lands after a newer one. Never throws: the gate's decisions do not
// wait on it.
export function keepPublish($: $): Promise<void> {
  saving = saving.then(() => write($));
  return saving;
}

async function write($: $): Promise<void> {
  if (!isRecalled) return;
  try {
    const kept = keptPublishOf(publishState);
    const text = JSON.stringify(kept);
    if (text === keptText) return;
    // A save that timed out is not cancelled, and `update` retries it; once a
    // newer save has started, it writes back what is stored rather than its own.
    const save = ++saves;
    await within(
      $,
      update($, publish, (stored) => (save === saves ? kept : stored)),
      'saving the publish gate',
    );
    keptText = text;
    isKeepFailing = false;
  } catch (error) {
    if (!isKeepFailing) {
      $.ui.toast(
        `review-cycle could not keep the user's grants for a reload, so one would bring back a standing grant whose step already ran or that was taken back: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    isKeepFailing = true;
  }
}

// After a reload, the gate takes back what it remembered. A record it cannot
// read is set aside whole: nothing is taken back from it, so no part of an old
// record mixes with a fresh start.
async function recall($: $): Promise<void> {
  const kept = await within($, read($, publish), 'reading the publish gate');
  if (kept === null) return;
  if (!isKeptPublish(kept)) {
    $.ui.toast(
      "review-cycle could not read the user's grants it kept, so it starts this load with none",
    );
    return;
  }
  const restored: Pick<PublishState, keyof RestoredPublish> = restoredPublishOf(kept);
  Object.assign(publishState, restored);
  keptText = JSON.stringify(kept);
}

// Switched off, the gate answers nothing, so a question asked before goes.
export async function clearPublish($: $): Promise<void> {
  try {
    const kept = await within($, read($, publish), 'reading the publish gate');
    await within(
      $,
      update($, publish, () => (isKeptPublish(kept) ? offKeptPublish(kept) : null)),
      'clearing the publish gate',
    );
  } catch (error) {
    $.ui.toast(
      `review-cycle could not clear what it was watching, so switching it back on may bring back a stale question: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

// A take-back that fails is not tried again: by then the session may have moved
// on, and an older record taken back late would undo it. It starts fresh.
async function recallOrSay($: $): Promise<void> {
  pruneRetiredMisses($).catch(() => null);
  try {
    await recall($);
  } catch (error) {
    $.ui.toast(
      `review-cycle could not take back the user's grants after a reload, so it starts this load with none: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

// Consent misses earlier versions recorded in the store, which nothing reads
// now. Untimed and unawaited: a prune that fails is tried again next load.
const RETIRED_MISSES = 'misses@';

async function pruneRetiredMisses($: $): Promise<void> {
  const store = storeOf($);
  const keys = await store.keys();
  await Promise.all(keys.filter((k) => k.startsWith(RETIRED_MISSES)).map((k) => store.delete(k)));
}
