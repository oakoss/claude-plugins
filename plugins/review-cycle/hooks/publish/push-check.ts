// The publish gate's half of the Bash and GitHub checks: the consent a step is
// judged against, the notes for a step run unasked, and the pushes this agent
// made. bash.ts composes it with the review half.

import { ghRead, MERGE_LOOKUP_MS, type $ } from '../base/engine';
import type { Repo } from '../base/git';
import type { Grant } from './consent';
import { ASKED_FOR, type GhConsent } from './gh-verdict';
import { prUpdatesInForce } from './judge';
import { isCore, where } from './ladder';
import { OPEN_PULL_FIELDS } from './pr-updates';
import type { PrUpdating, PushConsent, Unasked } from './push-judge';
import { publishState } from './state';

// The consent a GitHub call is judged against.
export function ghConsent(grant: Grant): GhConsent {
  return { grant, unread: publishState.answer.unread };
}

// `shown`: the command as the refusal quotes it.
export function pushConsent(shown: string): PushConsent {
  return () => ({ unread: publishState.answer.unread, shown });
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

// The notes for the steps a call ran unasked; a push a requested pull request
// needs is not noted, nor anything with the Publish gate off.
export function unaskedNotes($: $, ran: readonly Unasked[]): string[] {
  return ran
    .filter((step) => !step.forPr && !isCore(step.ladder))
    .map((step) => ranUnasked($, step));
}

// Told to the agent, so the step is never silent. Worded as having run, not
// succeeded: the command may still fail.
export function ranUnasked($: $, { step, ladder, prUpdate }: Unasked): string {
  const line =
    prUpdate !== undefined
      ? `review-cycle: ran a push of ${prUpdate.branches.map((b) => `\`${b}\``).join(', ')} to #${prUpdate.pull} without asking, since the prUpdates setting is ${prUpdate.setting} (${where(prUpdate.source)}) and #${prUpdate.pull} is the user's own open pull request. If git rejects it, stop and tell the user rather than force it.`
      : `review-cycle: ran ${ASKED_FOR[step]} without asking, since the stop-before setting is ${ladder.stopBefore} (${where(ladder.source)}).`;
  // A step the setting lets through repeats a choice the user made once; a
  // push to a pull request already open is shown whatever the notice says.
  if (prUpdate !== undefined || publishState.unaskedNotice) $.ui.log(line);
  return line;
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
