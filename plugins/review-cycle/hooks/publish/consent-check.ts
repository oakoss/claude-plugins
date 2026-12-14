// The publish gate's half of the Bash and GitHub checks: the consent a step is
// judged against, the record of a step run unasked, and the pushes this agent
// made. bash.ts composes it with the review half.

import {
  ensureRoot,
  ghRead,
  MERGE_LOOKUP_MS,
  STORE_TAG,
  storeOf,
  within,
  type $,
} from '../base/engine';
import { messageOf, type Repo } from '../base/git';
import { entryName } from '../base/journal';
import type { Grant } from './consent';
import { ASKED_FOR, type GhConsent } from './gh-verdict';
import { isCore, where } from './ladder';
import { prUpdatesInForce } from './lookups';
import { OPEN_PULL_FIELDS } from './pr-updates';
import type { PrUpdating, PushConsent, Unasked } from './push-judge';
import { publishState } from './state';
import { readUnasked, writeUnasked, type UnaskedEntry } from './unasked-record';

// The consent a GitHub call is judged against.
export function ghConsent(grant: Grant): GhConsent {
  return { grant };
}

// `shown`: the command as the refusal quotes it.
export function pushConsent(shown: string): PushConsent {
  return () => ({ shown });
}

export function prUpdating($: $): PrUpdating {
  return {
    setting: () => prUpdatesInForce($),
    reads: {
      openPulls: (branch) =>
        ghRead(
          $,
          ['pr', 'list', '--head', branch, '--state', 'open', '--json', OPEN_PULL_FIELDS],
          `the open pull request for \`${branch}\``,
          MERGE_LOOKUP_MS,
        ),
      viewer: (host) =>
        ghRead(
          $,
          ['api', '--hostname', host, 'user', '--jq', '.login'],
          `your GitHub login on ${host}`,
          MERGE_LOOKUP_MS,
        ),
    },
  };
}

// Records the steps a call ran unasked and returns the lines the agent is told;
// a push a requested pull request needs is not recorded, nor anything with the
// Publish gate off.
export function unaskedNotes($: $, ran: readonly Unasked[]): string[] {
  return ran
    .filter((step) => !step.forPr && !isCore(step.ladder))
    .flatMap((step) => ranUnasked($, step) ?? []);
}

// Every step is journaled. A stop-before step repeats a choice the user made
// once, so the agent is not told and the screen gets one line at the turn's
// end (`endUnaskedTurn`); a push to a pull request already open is told and
// shown now, since its line carries an instruction. Worded as having run, not
// succeeded: the command may still fail.
export function ranUnasked($: $, u: Unasked): string | null {
  void recordUnasked($, u);
  const { prUpdate } = u;
  if (prUpdate === undefined) {
    thisTurn.push(u);
    return null;
  }
  const line = `review-cycle: ran a push of ${prUpdate.branches.map((b) => `\`${b}\``).join(', ')} to #${prUpdate.pull} without asking, since the prUpdates setting is ${prUpdate.setting} (${where(prUpdate.source)}) and #${prUpdate.pull} is the user's own open pull request. If git rejects it, stop and tell the user rather than force it.`;
  $.ui.log(line);
  return line;
}

// The stop-before steps this turn ran unasked, for `endUnaskedTurn`.
let thisTurn: Unasked[] = [];
// The steps the journal could not keep, and why, until the turn's end names them.
let lost: { u: Unasked; why: string }[] = [];
let lostCount = 0;

const namesOf = (ran: readonly Unasked[]) =>
  [...new Set(ran.map((u) => ASKED_FOR[u.step]))].join(', ');

// Once this turn's journal writes settle: a step the journal could not keep is
// shown whatever the notice says, since nothing else records it; with the
// unasked-step notice on, one line names the turn's other stop-before steps.
export async function endUnaskedTurn($: $): Promise<void> {
  const ran = thisTurn;
  thisTurn = [];
  await recording;
  const missed = lost;
  lost = [];
  if (missed.length > 0) {
    const whys = [...new Set(missed.map((m) => m.why))].join('; ');
    $.ui.log(
      `review-cycle: ran without asking this turn and could not keep the record of: ${namesOf(missed.map((m) => m.u))} (${whys}).`,
    );
  }
  const kept = ran.filter((u) => !missed.some((m) => m.u === u));
  const last = kept.at(-1);
  if (last === undefined || !publishState.unaskedNotice) return;
  $.ui.log(
    `review-cycle: ran without asking this turn, since the stop-before setting is ${last.ladder.stopBefore} (${where(last.ladder.source)}): ${namesOf(kept)}.`,
  );
}

// How many steps this load could not keep, for the status tool's rollup.
export function unaskedLost(): number {
  return lostCount;
}

let recorded = 0;
// The journal writes this load started, which a read of the journal waits on.
let recording: Promise<void> = Promise.resolve();

// Never rejects: recording must not change what a command does.
function recordUnasked($: $, u: Unasked): Promise<void> {
  const { step, ladder, prUpdate } = u;
  const miss = (why: string) => {
    lost.push({ u, why });
    lostCount++;
  };
  const write = (async () => {
    try {
      const root = await ensureRoot($);
      if (root === null) {
        miss('not in a git repository, which the record is kept by');
        return;
      }
      const at = await $.clock.now();
      const id = `${STORE_TAG}.${++recorded}`;
      const entry: UnaskedEntry = {
        id,
        at,
        step,
        setting: ladder.stopBefore,
        source: ladder.source,
        ...(prUpdate !== undefined && { prUpdates: prUpdate.setting, pull: prUpdate.pull }),
      };
      await within(
        $,
        writeUnasked(storeOf($), root.common, entryName(at, id), entry),
        'recording a step run unasked',
      );
    } catch (error) {
      miss(messageOf(error));
    }
  })();
  recording = recording.then(() => write);
  return write;
}

// The newest steps run unasked in this repository, this load's included.
export async function unaskedKept($: $, common: string): Promise<UnaskedEntry[]> {
  await recording;
  return within($, readUnasked(storeOf($), common), 'reading steps run unasked');
}

// The most pushed branches the gate remembers, across repositories.
const PUSHED_MAX = 200;

export function notePushed(root: Repo, pushed: readonly { name: string; id: string }[]): void {
  for (const { name, id } of pushed) {
    const key = `${root.common}\t${name}`;
    publishState.pushed = [...publishState.pushed.filter(([k]) => k !== key), [key, id]];
  }
  publishState.pushed = publishState.pushed.slice(-PUSHED_MAX);
}
