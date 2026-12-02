import type { Caught, CatchHandler, MatchedHook } from 'claude-code';

import { SWITCHED_BY_USER, withNote, type BashHook } from './base/edits/hooks';
import {
  ensureRoot,
  gitOf,
  run,
  type $,
  type Input,
  type NextOf,
  type Output,
} from './base/engine';
import {
  firstLine,
  messageOf,
  pushedRefs,
  remoteRefs,
  repoAt,
  type Refs,
  type Repo,
} from './base/git';
import { mcpAction, shownCall } from './base/github';
import { deny } from './base/refusal';
import { marketplaceOf } from './base/settings';
import { loadShellAliases } from './base/shell/aliases-io';
import { committingAlias, readCommand, shownCommand } from './base/shell/command';
import type { Finishes } from './base/shell/git-args';
import { baseState } from './base/state';
import { covers, type Grant } from './publish/consent';
import { judgeGh, permitted, type GhLookups } from './publish/gh-verdict';
import { ghLookups, ladderOf, leaseIoOf, overtaken, SUBAGENT } from './publish/judge';
import { keepPublish } from './publish/keep';
import {
  ghConsent,
  notePushed,
  prUpdating,
  pushConsent,
  ranUnasked,
  unaskedNotes,
} from './publish/push-check';
import { judgePush, stackLayerPushed, type Unasked } from './publish/push-judge';
import { publishState } from './publish/state';
import { coverageLookups, recordPushRounds, reviewerCapture } from './review/push-check';
import { gitPushUnreviewed, pushedUnreviewed } from './review/push-coverage';
import { reviewState } from './review/state';

type GithubHook = MatchedHook<'tool.call', { tool: RegExp }>;

// A GitHub MCP tool is judged as the gh command it stands for would be.
export async function onGithubTool(
  $: $,
  e: Input<GithubHook>,
  next: NextOf<GithubHook>,
): Promise<Output<GithubHook>> {
  const action = mcpAction(e.tool, e);
  if (action === null) return next(e);
  const { publish } = baseState.gates;
  if (publish && e.agentId) return deny(SUBAGENT);
  const message = publishState.messages;
  const shown = shownCall(e.tool, e);
  const gh = await judgeGh(shown, [action], ghConsent(publishState.answer.grant), lookupsOf($));
  if ('deny' in gh) return deny(gh.deny);
  const stale = publish ? overtaken(message, next.signal, 'call') : null;
  if (stale !== null) return stale;
  const r = await next(e);
  if (r.deny !== undefined) return r;
  const notes = [...unaskedNotes($, gh.ran), ...(gh.notes ?? [])];
  return notes.length === 0 ? r : { ...r, context: [...(r.context ?? []), ...notes] };
}

// The publish gate's gh reads, with the review gate's checks of gh-stack's pushes.
function lookupsOf($: $): GhLookups {
  return ghLookups(
    $,
    coverageLookups($, (root) => leaseIoOf($, root)),
  );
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

export async function onBash(
  $: $,
  e: Input<BashHook>,
  next: NextOf<BashHook>,
): Promise<Output<BashHook>> {
  const reviewer = await reviewerCapture($, e);
  if (reviewer === null) return judgeBash($, e, next);
  let r: Output<BashHook>;
  try {
    r = await judgeBash($, e, next);
  } catch (error) {
    // The gate's failure handler answers a call that threw, so no note can
    // ride along; the record still reaches the status tool. A separate hook
    // would never see this case, which is why the comparison wraps the gate.
    await reviewer.report();
    throw error;
  }
  if (r.deny !== undefined) return r;
  const notes = await reviewer.report();
  return notes.length === 0 ? r : { ...r, context: [...(r.context ?? []), ...notes] };
}

async function judgeBash(
  $: $,
  e: Input<BashHook>,
  next: NextOf<BashHook>,
): Promise<Output<BashHook>> {
  // A newer message overtakes anything decided from this one.
  const message = publishState.messages;
  const granted = publishState.answer.grant;
  const { review, publish } = baseState.gates;
  await loadShellAliases($);
  const reading = readCommand(e.command, baseState.shellAliases, marketplaceOf($.plugin.root));
  if (reading.touchesGate) return deny(SWITCHED_BY_USER);
  const cls = reading.classification;
  if (cls.kind === 'refuse') return deny(cls.reason);
  // A gh command beside a commit or push is refused by classify.
  if (cls.kind === 'none') {
    const actions = reading.gh;
    // A call the gate cannot read may be a read: judgeGh refuses it with how
    // to write it out.
    if (publish && e.agentId && actions.some((a) => a.kind !== 'unread')) return deny(SUBAGENT);
    // It replays commits as `git rebase` does, so it is watched as history,
    // and alone, so no commit beside it goes unchecked.
    const rewrite = reading.stackRewrite;
    if (rewrite === 'joined') {
      return deny(
        '`gh stack rebase` and `gh stack sync` rewrite commits, so the gate checks them only as their own command. Run it alone.',
      );
    }
    const gh = await judgeGh(quote(e.command), actions, ghConsent(granted), lookupsOf($));
    if ('deny' in gh) return deny(gh.deny);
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
    const notes = gh.notes ?? [];
    const r =
      notes.length === 0 || ran.deny !== undefined
        ? ran
        : { ...ran, context: [...(ran.context ?? []), ...notes] };
    if (baseState.aliasError === null || baseState.aliasErrorShown || r.deny !== undefined)
      return r;
    baseState.aliasErrorShown = true;
    return {
      ...r,
      context: [
        ...(r.context ?? []),
        `review-cycle could not read the user's shell aliases (${baseState.aliasError}), so an aliased git commit or push is not checked. Tell the user.`,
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
  if (publish && e.agentId) return deny(SUBAGENT);

  // A commit needs no review and no request: it stays local, and the push
  // checks what it publishes. That check reads the push's dry run, taken
  // before the command runs, so a commit or rewrite beside the push would
  // publish what it never saw.
  if (review && cls.push && (cls.commit !== null || cls.history !== null)) {
    return deny(
      `this ${cls.commit !== null ? 'commits' : 'rewrites history'} and pushes in one command, so the push's check cannot see what it publishes, and nothing ran. Run the push on its own afterwards. The command: ${quote(e.command)}`,
    );
  }
  const finishes = cls.commit?.finishes ?? null;
  const ran: Unasked[] = [];
  let note: string | null = null;
  if (cls.push) {
    // Review before consent, so the user is never asked to publish what a review
    // would then refuse.
    const coverage = review
      ? await gitPushUnreviewed(gitOf($), root.top, cls.push, reviewState.reviews)
      : { note: null };
    if ('deny' in coverage) return deny(`${coverage.deny} The command: ${quote(e.command)}`);
    const verdict = await judgePush(
      gitOf($),
      () => ladderOf($),
      root.top,
      pushConsent(quote(e.command)),
      cls.push,
      granted,
      prUpdating($),
    );
    if ('deny' in verdict) return deny(verdict.deny);
    // Only a push that would run is steered, so its own refusals come first.
    const layer = publish
      ? await stackLayerPushed(gitOf($), root.top, cls.push, leaseIoOf($, root))
      : null;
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

function quote(command: string): string {
  const shown = shownCommand(command, baseState.shellAliases);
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
  granted: Grant = publishState.answer.grant,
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
  const { review, publish } = baseState.gates;
  const stale = message === null || !publish ? null : overtaken(message, next.signal, 'command');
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
      if (publish && pushed.length > 0 && !covers(granted, 'push') && !judged) {
        const ladder = await ladderOf($);
        notes.push(
          permitted(granted, ladder).push
            ? ranUnasked($, { step: 'push', ladder })
            : `review-cycle: this command pushed to ${pushed.map((p) => p.name).join(', ')} without the user asking for a push. Tell the user.`,
        );
      }
      if (review && pushed.length > 0 && checked === 'push') {
        // Kept with the rounds' reset, not only once the call ends.
        void keepPublish($);
        try {
          await recordPushRounds($, root, pushed);
        } catch (error) {
          notes.push(
            `review-cycle could not record this push's review rounds (${messageOf(error)}).`,
          );
        }
      } else if (review && pushed.length > 0) {
        const before = start.refs;
        try {
          const unseen = await pushedUnreviewed(
            git,
            root.top,
            pushed.map((p) => ({ ...p, old: before.get(`refs/remotes/${p.name}`) ?? null })),
            reviewState.reviews,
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
  const r = readCommand(e.command, baseState.shellAliases);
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
