import type { Caught, CatchHandler, MatchedHook } from 'claude-code';

import { covers, type Grant } from '../consent/consent';
import { where } from '../consent/ladder';
import { OPEN_PULL_FIELDS } from '../consent/pr-updates';
import { deny } from '../consent/refusal';
import { marketplaceOf } from '../consent/settings';
import { SWITCHED_BY_USER, withNote, type BashHook } from '../edits/hooks';
import { recordRounds, roundsOf } from '../review/rounds';
import { loadShellAliases } from '../shell/aliases-io';
import { committingAlias, readCommand, shownCommand } from '../shell/command';
import type { Finishes } from '../shell/git-args';
import {
  ensureRoot,
  ghRead,
  gitOf,
  MERGE_LOOKUP_MS,
  run,
  STORE_TAG,
  storeOf,
  within,
  type $,
  type Input,
  type NextOf,
  type Output,
} from '../state/engine';
import { held, runningLeg, state } from '../state/gate-state';
import { keep } from '../state/keep';
import { containmentReport, repoStateOf, UNREAD, type Capture } from './containment';
import {
  ASKED_FOR,
  judgeGh,
  permitted,
  type GhConsent,
  type Used,
  RELEASE_ASK,
} from './gh-verdict';
import { firstLine, messageOf, pushedRefs, remoteRefs, repoAt, type Refs, type Repo } from './git';
import { mcpAction, shownCall } from './github';
import { ghLookups, ladderOf, leaseIoOf, overtaken, prUpdatesInForce, SUBAGENT } from './judge';
import { gitPushUnreviewed, pushedUnreviewed } from './push-coverage';
import {
  judgePush,
  stackLayerPushed,
  type PrUpdating,
  type PushConsent,
  type Unasked,
} from './push-judge';

type GithubHook = MatchedHook<'tool.call', { tool: RegExp }>;

// What a merge that ran under a standing ask fulfils ends that ask.
function spend(used: Used | undefined): void {
  if (used === undefined) return;
  const done = new Set([...used.ready, ...(used.release ? [RELEASE_ASK] : [])]);
  state.standing = {
    ready: state.standing.ready.filter((n) => !done.has(n)),
    release: used.release ? null : state.standing.release,
    main: state.standing.main.filter((n) => !done.has(n)),
  };
}

function pointedNow(): readonly string[] {
  const { named, answer, unplaced } = state.message.pointed;
  return unplaced ? named : [...new Set([...named, ...answer])];
}

// A GitHub MCP tool is judged as the gh command it stands for would be.
export async function onGithubTool(
  $: $,
  e: Input<GithubHook>,
  next: NextOf<GithubHook>,
): Promise<Output<GithubHook>> {
  const action = mcpAction(e.tool, e);
  if (action === null) return next(e);
  if (e.agentId) return deny(SUBAGENT);
  const message = state.messages;
  const shown = shownCall(e.tool, e);
  const gh = await judgeGh(shown, [action], ghConsent(state.message.grant), ghLookups($));
  if ('deny' in gh) return deny(gh.deny, gh.step);
  const stale = overtaken(message, next.signal, 'call');
  if (stale !== null) return stale;
  const r = await next(e);
  if (r.deny !== undefined) return r;
  // A merge that failed fulfilled nothing, so its ask stands.
  if (r.isError !== true) spend(gh.used);
  const notes = [...unaskedNotes($, gh.ran), ...(gh.notes ?? [])];
  return notes.length === 0 ? r : { ...r, context: [...(r.context ?? []), ...notes] };
}

// The notes for the steps a call ran unasked; a push a requested pull request
// needs is not noted.
function unaskedNotes($: $, ran: readonly Unasked[]): string[] {
  return ran.filter((step) => !step.forPr).map((step) => ranUnasked($, step));
}

export function onGithubToolError(
  $: $,
  e: Input<GithubHook>,
  next: NextOf<GithubHook> & Caught,
): ReturnType<CatchHandler<GithubHook>> {
  if (next.called) return next(e);
  const why =
    next.error.message ??
    (next.error.kind === 'timeout'
      ? 'it ran out of time; calling it again may work'
      : next.error.kind);
  return deny(gateFailed('could not check this call', why, 'making the change on GitHub'));
}

// Offering another route as the next step would skip the check that failed.
function gateFailed(what: string, why: string, elsewhere: string): string {
  return `the gate ${what} (${why}), so it is refused. Tell the user what failed and stop; suggest ${elsewhere} only if they ask.`;
}

// A reviewer's Bash is not refused, since it cannot be read for where it
// writes; the repository is compared around it instead, and what changed is
// put to the reviewer and kept for the status tool.
export async function onBash(
  $: $,
  e: Input<BashHook>,
  next: NextOf<BashHook>,
): Promise<Output<BashHook>> {
  const leg = runningLeg(e.agentId);
  if (!leg) return judgeBash($, e, next);
  let root: Repo | null = null;
  let lookup: string | null = null;
  try {
    root = await ensureRoot($);
  } catch (error) {
    lookup = error instanceof Error ? error.message : String(error);
  }
  if (root === null && lookup === null) return judgeBash($, e, next);
  const capture = async (): Promise<Capture> => {
    if (root === null) return { state: UNREAD, why: lookup };
    try {
      return await repoStateOf(gitOf($), root.top);
    } catch (error) {
      return { state: UNREAD, why: error instanceof Error ? error.message : String(error) };
    }
  };
  const before = await capture();
  const report = async (): Promise<string[]> => {
    const { notes, records } = containmentReport({
      type: leg.type,
      command: e.command,
      before,
      after: await capture(),
      background: e.run_in_background === true,
      capped: leg.capped,
    });
    state.reviewerChanges.push(...records);
    return notes;
  };
  let r: Output<BashHook>;
  try {
    r = await judgeBash($, e, next);
  } catch (error) {
    // The gate's failure handler answers a call that threw, so no note can
    // ride along; the record still reaches the status tool. A separate hook
    // would never see this case, which is why the comparison wraps the gate.
    await report();
    throw error;
  }
  if (r.deny !== undefined) return r;
  const notes = await report();
  return notes.length === 0 ? r : { ...r, context: [...(r.context ?? []), ...notes] };
}

// The consent a GitHub call is judged against.
function ghConsent(grant: Grant): GhConsent {
  return {
    grant,
    held: held(),
    unread: state.message.unread,
    pointed: pointedNow(),
    standing: state.standing,
  };
}

function pushConsent(command: string): PushConsent {
  return () => ({ held: held(), unread: state.message.unread, shown: quote(command) });
}

async function judgeBash(
  $: $,
  e: Input<BashHook>,
  next: NextOf<BashHook>,
): Promise<Output<BashHook>> {
  // A newer message overtakes anything decided from this one.
  const message = state.messages;
  const granted = state.message.grant;
  await loadShellAliases($);
  const reading = readCommand(e.command, state.shellAliases, marketplaceOf($.plugin.root));
  if (reading.touchesGate) return deny(SWITCHED_BY_USER);
  const cls = reading.classification;
  if (cls.kind === 'refuse') return deny(cls.reason);
  // A gh command beside a commit or push is refused by classify.
  if (cls.kind === 'none') {
    const actions = reading.gh;
    // A call the gate cannot read may be a read: judgeGh refuses it with how
    // to write it out.
    if (e.agentId && actions.some((a) => a.kind !== 'unread')) return deny(SUBAGENT);
    // It replays commits as `git rebase` does, so it is watched as history,
    // and alone, so no commit beside it goes unchecked.
    const rewrite = reading.stackRewrite;
    if (rewrite === 'joined') {
      return deny(
        '`gh stack rebase` and `gh stack sync` rewrite commits, so the gate checks them only as their own command. Run it alone.',
      );
    }
    const gh = await judgeGh(quote(e.command), actions, ghConsent(granted), ghLookups($));
    if ('deny' in gh) return deny(gh.deny, gh.step);
    // Only a merge that succeeded ends a standing ask, and a filter's status hides that.
    const standing = gh.used !== undefined && (gh.used.ready.length > 0 || gh.used.release);
    if (standing && reading.endsInFilter) {
      return deny(
        `this merge would end the user's standing ask to merge once ready, which only a merge that succeeded ends, and the pipe at its end reports the filter's exit status, not gh's, so nothing ran. Run it without the pipe. The command: ${quote(e.command)}`,
      );
    }
    // Only a GitHub step is stopped by a newer message; other commands run.
    const since = actions.length > 0 ? message : null;
    if (reading.aliasCalls.length > 0) {
      const configured = await run($, ['git', 'config', '--get-regexp', String.raw`^alias\.`]);
      if (configured.exitCode > 1)
        throw new Error(`git config failed: ${firstLine(configured.stderr)}`);
      const sub = committingAlias(configured.stdout, reading.aliasCalls);
      if (sub !== null) {
        return deny(
          `\`git ${sub}\` is an alias that commits or pushes. Run the git command directly so the gate can check it.`,
        );
      }
    }
    const stackPush = actions.some((a) => a.kind === 'stack');
    const checked = rewrite === 'alone' ? 'history' : stackPush ? 'push' : 'unchecked';
    const ran = await watch($, await ensureRoot($), e, next, checked, granted, since, gh.ran);
    if (ran.deny === undefined && ran.isError !== true) spend(gh.used);
    const notes = gh.notes ?? [];
    const r =
      notes.length === 0 || ran.deny !== undefined
        ? ran
        : { ...ran, context: [...(ran.context ?? []), ...notes] };
    if (state.aliasError === null || state.aliasErrorShown || r.deny !== undefined) return r;
    state.aliasErrorShown = true;
    return {
      ...r,
      context: [
        ...(r.context ?? []),
        `review-cycle could not read the user's shell aliases (${state.aliasError}), so an aliased git commit or push is not checked. Tell the user.`,
      ],
    };
  }

  const root = await ensureRoot($);
  if (root === null) return next(e);
  const target = await repoAt(gitOf($), cls.dir);
  if (target === 'none' || target.common !== root.common) return next(e);
  if (target.top !== root.top) {
    return deny(
      `this commits or pushes from another worktree of this repository (${target.top}). Do it from ${root.top}, where the gate can check it.`,
    );
  }
  if (e.agentId) return deny(SUBAGENT);

  // A commit needs no review and no request: it stays local, and the push
  // checks what it publishes. That check reads the push's dry run, taken
  // before the command runs, so a commit or rewrite beside the push would
  // publish what it never saw.
  if (cls.push && (cls.commit !== null || cls.history !== null)) {
    return deny(
      `this ${cls.commit !== null ? 'commits' : 'rewrites history'} and pushes in one command, so the push's check cannot see what it publishes, and nothing ran. Run the push on its own afterwards. The command: ${quote(e.command)}`,
    );
  }
  const finishes = cls.commit?.finishes ?? null;
  const ran: Unasked[] = [];
  let note: string | null = null;
  if (cls.push) {
    const verdict = await judgePush(
      gitOf($),
      () => ladderOf($),
      root.top,
      pushConsent(e.command),
      false,
      cls.push,
      granted,
      prUpdating($),
    );
    if ('deny' in verdict) return deny(verdict.deny, verdict.step);
    const coverage = await gitPushUnreviewed(gitOf($), root.top, cls.push, state.reviews);
    if ('deny' in coverage) return deny(`${coverage.deny} The command: ${quote(e.command)}`);
    // Only a push that would run is steered, so its own refusals come first.
    const layer = await stackLayerPushed(gitOf($), root.top, cls.push, leaseIoOf($, root));
    if (layer !== null) {
      return deny(
        `\`${layer}\` is a layer of a gh-stack stack, and a plain \`git push\` of it leaves gh-stack's record of the stack behind, so nothing ran. Push the stack with \`gh stack push\`, which runs on the user's push request while each of its branches is where this agent last pushed it. The command: ${quote(e.command)}`,
      );
    }
    if (verdict.ran !== null) ran.push(verdict.ran);
    if (verdict.note !== undefined) note = verdict.note;
    if (coverage.note !== null) note = note === null ? coverage.note : `${note} ${coverage.note}`;
  }
  const checked: Checked =
    finishes !== null
      ? { finishes }
      : cls.commit
        ? 'commit'
        : cls.history !== null
          ? 'history'
          : 'push';
  const r = await watch($, root, e, next, checked, granted, message, ran);
  if (note === null || r.deny !== undefined) return r;
  return { ...r, context: [...(r.context ?? []), note] };
}

// Longer than this, the refusal quotes only the start of the command.
const MAX_SHOWN = 300;

function prUpdating($: $): PrUpdating {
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

// Told to the agent, so the step is never silent. Worded as having run, not
// succeeded: the command may still fail.
function ranUnasked($: $, { step, ladder, ready, prUpdate }: Unasked): string {
  const line =
    prUpdate !== undefined
      ? `review-cycle: ran a push of ${prUpdate.branches.map((b) => `\`${b}\``).join(', ')} to #${prUpdate.pull} without asking, since the prUpdates setting is ${prUpdate.setting} (${where(prUpdate.source)}) and #${prUpdate.pull} is the user's own open pull request. If git rejects it, stop and tell the user rather than force it.`
      : ready === undefined
        ? `review-cycle: ran ${ASKED_FOR[step]} without asking, since the stop-before setting is ${ladder.stopBefore} (${where(ladder.source)}).`
        : `review-cycle: ran ${ASKED_FOR[step]} now, though the user asked for it once the pull request is ready: ${ready}.`;
  // A step the setting lets through repeats a choice the user made once; a
  // push to a pull request already open is shown whatever the notice says.
  if (ready !== undefined || prUpdate !== undefined || state.unaskedNotice) $.ui.log(line);
  return line;
}

function quote(command: string): string {
  const shown = shownCommand(command, state.shellAliases);
  return shown.length > MAX_SHOWN ? `${shown.slice(0, MAX_SHOWN)}…` : shown;
}

// `finishes`: a `--continue` of that history command.
type Checked = 'commit' | 'history' | 'push' | 'unchecked' | { finishes: Finishes };
// The remote-tracking refs before a command, so a push it made can be told.
type Start = { refs: Refs };

// Runs the command, then reports a push the user did not ask for, records the
// review rounds a judged push ends, and names what an unjudged push published
// that no reviewer saw.
async function watch(
  $: $,
  root: Repo | null,
  e: Input<BashHook>,
  next: NextOf<BashHook>,
  checked: Checked,
  // What the user allowed for this call: their message, or their pick.
  granted: Grant = state.message.grant,
  // The message count `granted` was read at; a newer message stops the call.
  message: number | null = null,
  ran: readonly Unasked[] = [],
): Promise<Output<BashHook>> {
  const git = gitOf($);
  let start: Start | null = null;
  let startError: unknown = null;
  if (root !== null) {
    try {
      start = { refs: await remoteRefs(git, root.top) };
    } catch (error) {
      startError = error;
    }
  }
  const stale = message === null ? null : overtaken(message, next.signal, 'command');
  if (stale !== null) return stale;
  const r = await next(e);
  const notes = r.deny === undefined ? unaskedNotes($, ran) : [];
  if (root === null) {
    if (notes.length === 0 || r.deny !== undefined) return r;
    return { ...r, context: [...(r.context ?? []), ...notes] };
  }
  const failed = (what: string, error: unknown) => {
    const why = error instanceof Error ? error.message : String(error);
    notes.push(
      `review-cycle could not check whether this command ${what} (${why}). Tell the user.`,
    );
  };
  if (start === null) {
    failed('committed or pushed', startError);
  } else {
    try {
      const after = await remoteRefs(git, root.top);
      const pushed = await pushedRefs(git, root.top, start.refs, after);
      notePushed(root, pushed);
      // A push the gate judged was told already; one from a script was not.
      const judged = ran.some((step) => step.step === 'push');
      if (pushed.length > 0 && !covers(granted, 'push') && !judged) {
        const ladder = await ladderOf($);
        notes.push(
          permitted(granted, ladder, held()).push
            ? ranUnasked($, { step: 'push', ladder })
            : `review-cycle: this command pushed to ${pushed.map((p) => p.name).join(', ')} without the user asking for a push. Tell the user.`,
        );
      }
      if (pushed.length > 0 && checked === 'push') {
        try {
          await recordPushRounds($, root, pushed);
        } catch (error) {
          notes.push(
            `review-cycle could not record this push's review rounds (${messageOf(error)}).`,
          );
        }
      } else if (pushed.length > 0) {
        const before = start.refs;
        try {
          const unseen = await pushedUnreviewed(
            git,
            root.top,
            pushed.map((p) => ({ ...p, old: before.get(`refs/remotes/${p.name}`) ?? null })),
            state.reviews,
          );
          if (unseen !== null) notes.push(unseen);
        } catch (error) {
          failed('published content no reviewer saw', error);
        }
      }
    } catch (error) {
      failed('pushed', error);
    }
  }
  if (notes.length === 0 || r.deny !== undefined) return r;
  return { ...r, context: [...(r.context ?? []), ...notes] };
}

// The most pushed branches the gate remembers, across repositories.
const PUSHED_MAX = 200;

function notePushed(root: Repo, pushed: readonly { name: string; id: string }[]): void {
  for (const { name, id } of pushed) {
    const key = `${root.common}\t${name}`;
    state.pushed = [...state.pushed.filter(([k]) => k !== key), [key, id]];
  }
  state.pushed = state.pushed.slice(-PUSHED_MAX);
}

// Records the rounds reviewed since the last entry, once a push lands; a count
// the store does not take is named in the error.
async function recordPushRounds(
  $: $,
  root: Repo,
  pushed: readonly { name: string; id: string }[],
): Promise<void> {
  const after = pushed.at(-1)?.id;
  if (after === undefined) return;
  const from = state.roundsFrom;
  const rounds = roundsOf(state.reviews.slice(from));
  state.roundsFrom = state.reviews.length;
  state.reviewing = null;
  // What the legs dropped or changed describes the cycle this push ends,
  // unless a counted leg still runs: the review skill reads its entries once it
  // finishes. A review-pr leg counts toward nothing, and nothing prunes it.
  if (![...state.legs.values()].some((l) => l.counts && !l.done)) {
    state.dropped = [];
    state.reviewerChanges = [];
  }
  void keep($);
  const now = await $.clock.now();
  roundsAt = Math.max(now, roundsAt + 1);
  const entry = {
    commit: after.slice(0, 12),
    rounds,
    date: new Date(now).toISOString().slice(0, 10),
  };
  try {
    await within(
      $,
      recordRounds(storeOf($), root.common, entry, roundsAt, STORE_TAG),
      'recording review rounds',
    );
  } catch (error) {
    throw new Error(`${rounds} round${rounds === 1 ? '' : 's'}: ${messageOf(error)}`, {
      cause: error,
    });
  }
}

// Orders this session's entries even when the clock does not move between them.
let roundsAt = 0;

// A throw is skipped by the engine and the call proceeds, so a failure while
// judging any step readCommand finds is caught here and refused.
// Anything else runs, with a note that the gate could not watch it.
export function onBashError(
  $: $,
  e: Input<BashHook>,
  next: NextOf<BashHook> & Caught,
): ReturnType<CatchHandler<BashHook>> {
  if (next.called) return next(e);
  const why =
    next.error.message ??
    (next.error.kind === 'timeout'
      ? 'it ran out of time; running it again may work'
      : next.error.kind);
  const r = readCommand(e.command, state.shellAliases);
  const quiet =
    r.classification.kind === 'none' &&
    r.aliasCalls.length === 0 &&
    r.gh.length === 0 &&
    r.stackRewrite === null;
  if (quiet) {
    return withNote(
      next(e),
      `review-cycle could not watch this command (${why}); a commit it made would not be reported. Tell the user.`,
    );
  }
  return deny(
    gateFailed('failed while checking this command', why, 'running the step outside the gate'),
  );
}
