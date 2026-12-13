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
import { mcpAction, shownCall, type GhAction } from './base/github';
import { pushTargets } from './base/push-targets';
import { deny } from './base/refusal';
import { marketplaceOf } from './base/settings';
import { loadShellAliases } from './base/shell/aliases-io';
import { committingAlias, readCommand, shownCommand } from './base/shell/command';
import type { Finishes } from './base/shell/git-args';
import { anonymized } from './base/shell/stack';
import { baseState } from './base/state';
import { spendAfter, standingFor, standingPushes } from './publish/act-on-io';
import { covers, NO_GRANT, type Grant } from './publish/consent';
import { judgeGh, permitted, type GhLookups, type GhVerdict } from './publish/gh-verdict';
import { ghLookups, ladderOf, leaseIoOf, overtaken, sessionRepo, SUBAGENT } from './publish/judge';
import { keepFailing, keepPublish } from './publish/keep';
import {
  ghConsent,
  notePushed,
  prUpdating,
  pushConsent,
  ranUnasked,
  unaskedNotes,
} from './publish/push-check';
import { judgePush, stackLayerPushed, type Unasked } from './publish/push-judge';
import type { RemoteUrls, StandingGrant, Use } from './publish/standing';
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
  const { gh, by, use } = await judgedGh($, shown, [action], NO_GRANT);
  if ('deny' in gh) return deny(gh.deny);
  const stale = publish ? overtaken(message, next.signal, 'call') : null;
  if (stale !== null) return stale;
  const r = await next(e);
  if (r.deny !== undefined) return r;
  spendAfter($, use, r.isError !== true, by);
  const notes = [...unaskedNotes($, gh.ran), ...(gh.notes ?? []), ...unsaved()];
  return notes.length === 0 ? r : { ...r, context: [...(r.context ?? []), ...notes] };
}

// The push URLs of each remote a standing grant names, as git prints them
// after `To`, or why they could not be read.
async function grantRemotes($: $, root: Repo | null): Promise<RemoteUrls> {
  const remotes = new Map<string, string[] | { asks: string }>();
  const named = publishState.grants.filter((g) => g.refs.length > 0);
  if (named.length === 0) return remotes;
  if (root === null) return new Map([['origin', { asks: 'no repository is open' }]]);
  const io = leaseIoOf($, root);
  for (const name of new Set(named.map((g) => g.remote ?? 'origin'))) {
    const urls = await io.urls(name);
    remotes.set(
      name,
      'asks' in urls
        ? urls
        : urls.push
            .split('\n')
            .map((u) => u.trim())
            .filter((u) => u !== '')
            .map((u) => anonymized(u)),
    );
  }
  return remotes;
}

// Why a standing grant could not be judged, for a refusal to name.
function unreadRemotes(remotes: RemoteUrls | undefined): string | null {
  const why = [...(remotes ?? [])].flatMap(([, u]) => ('asks' in u ? [u.asks] : []));
  return why.length === 0 ? null : `A standing grant was not applied: ${why.join('; ')}.`;
}

// What a GitHub step does, with this repository read only when a standing
// grant may need a pull request or a ref it names told apart from another's.
// `resolved` fills in as merges and reviews named by branch are looked up.
async function ghUse(
  $: $,
  actions: readonly GhAction[],
): Promise<Extract<Use, { gh: unknown }> & { resolved: Map<string, string> }> {
  const resolved = new Map<string, string>();
  if (publishState.grants.length === 0) return { gh: actions, resolved };
  const pushes = actions.some((a) => a.kind === 'push' || a.kind === 'unreviewed');
  const named = actions.some(
    (a) =>
      (a.kind === 'merge' || a.kind === 'approve' || a.kind === 'comment') &&
      Array.isArray(a.lookup),
  );
  if (!pushes && !named) return { gh: actions, resolved };
  const here = await sessionRepo($);
  if (!pushes) return { gh: actions, here, resolved };
  return { gh: actions, here, resolved, remotes: await grantRemotes($, await ensureRoot($)) };
}

// The gh reads, each pull request looked up once for every grant the call is
// judged by, keeping what it resolved to as `owner/name#n`.
function recording(lookups: GhLookups, resolved: Map<string, string>): GhLookups {
  const read = new Map<string, ReturnType<GhLookups['mergeTarget']>>();
  const lookUp = async (lookup: readonly string[]) => {
    const r = await lookups.mergeTarget(lookup);
    const m = /\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)\s/.exec(`${r.out ?? ''} `);
    if (m) resolved.set(lookup.join(' '), `${m[1]}#${m[2]}`);
    return r;
  };
  const heads = new Map<string, ReturnType<GhLookups['pullRequest']>>();
  return {
    ...lookups,
    mergeTarget: (lookup) => {
      const key = lookup.join(' ');
      const known = read.get(key) ?? lookUp(lookup);
      read.set(key, known);
      return known;
    },
    pullRequest: (lookup, what) => {
      const key = `${what}\n${lookup.join('\n')}`;
      const known = heads.get(key) ?? lookups.pullRequest(lookup, what);
      heads.set(key, known);
      return known;
    },
  };
}

// A write that updates a pull request's branch, as the branch GitHub resolves
// it to, so a standing push grant naming that branch fits it.
async function headsNamed(lookups: GhLookups, actions: readonly GhAction[]): Promise<GhAction[]> {
  const named: GhAction[] = [];
  for (const a of actions) {
    if ((a.kind !== 'push' && a.kind !== 'unreviewed') || !('head' in a.ref)) {
      named.push(a);
      continue;
    }
    const pr = await lookups.pullRequest(a.ref.head, 'the pull request it updates');
    named.push(
      'asks' in pr || pr.cross || pr.branch === ''
        ? a
        : { ...a, ref: { branch: pr.branch, repo: pr.repo } },
    );
  }
  return named;
}

// While the publish gate cannot save, a reload would bring back what this
// session already spent.
function unsaved(): string[] {
  return keepFailing() && publishState.grants.length > 0
    ? [
        'review-cycle could not save its standing grants, so a reload would bring back one whose step already ran. Tell the user.',
      ]
    : [];
}

// Judged by each standing grant that fits, newest first, then by the setting
// alone; `by` is the standing grant that let it through.
async function judgedGh(
  $: $,
  shown: string,
  actions: readonly GhAction[],
  granted: Grant,
): Promise<{ gh: GhVerdict; by: StandingGrant | null; use: Use }> {
  const found = await ghUse($, actions);
  const lookups = recording(lookupsOf($), found.resolved);
  const pushGrants = publishState.grants.some((g) => g.grant.push !== 'none');
  const use = pushGrants ? { ...found, gh: await headsNamed(lookups, actions) } : found;
  // A review named by its branch is looked up as a merge is, so a standing
  // grant can tell which pull request it reaches; one naming none still asks.
  if (publishState.grants.some((g) => g.grant.approve || g.grant.comment)) {
    for (const a of actions) {
      if (a.kind !== 'approve' && a.kind !== 'comment') continue;
      const lookup = a.lookup;
      if (!Array.isArray(lookup)) continue;
      const selector = (lookup as readonly string[])[0];
      if (selector === undefined || selector.startsWith('-') || /^\d+$|\/pull\//.test(selector)) {
        continue;
      }
      await lookups.mergeTarget(lookup as readonly string[]);
    }
  }
  // Refused by every grant that fits, it says what the newest still lacks.
  let lacks: GhVerdict | null = null;
  for (const s of standingFor(use)) {
    const mine = await judgeGh(shown, actions, ghConsent(s.grant), lookups);
    if (!('deny' in mine)) return { gh: mine, by: s, use };
    lacks ??= mine;
  }
  const gh = await judgeGh(shown, actions, ghConsent(granted), lookups);
  const refused = 'deny' in gh && lacks !== null ? lacks : gh;
  const unread = 'gh' in use ? unreadRemotes(use.remotes) : null;
  if (!('deny' in refused) || unread === null) return { gh: refused, by: null, use };
  return { gh: { ...refused, deny: `${refused.deny} ${unread}` }, by: null, use };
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
    await reviewer.report(false);
    throw error;
  }
  if (r.deny !== undefined) return r;
  const notes = await reviewer.report();
  return notes.length === 0 ? r : { ...r, context: [...(r.context ?? []), ...notes] };
}

// The settings check in base/settings.ts matches text, so a false alarm can be
// told from a catch.
const SWITCHED_BY_BASH = `${SWITCHED_BY_USER} The check reads the command's text, so it can refuse a command that only reads a settings file or only mentions claude plugin disable, uninstall or remove.`;

const otherWorktree = (top: string, root: string) =>
  `this commits or pushes from another worktree of this repository (${top}). Do it from ${root}, where the gate can check it.`;

// A stack push after `cd <dir>` is judged where it runs, as `git push` is: in
// this checkout as any stack push; in another worktree refused; in another
// repository past the gate, but for the pull requests `submit` opens.
async function placeStacks(
  $: $,
  actions: readonly GhAction[],
): Promise<{ actions: GhAction[] } | { deny: string }> {
  const placed: GhAction[] = [];
  for (const a of actions) {
    if (a.kind !== 'stack' || a.dir === undefined) {
      placed.push(a);
      continue;
    }
    const { dir, ...here } = a;
    const root = await ensureRoot($);
    const target = await repoAt(gitOf($), dir);
    if (root !== null && target !== 'none' && target.common === root.common) {
      if (target.top !== root.top) return { deny: otherWorktree(target.top, root.top) };
      placed.push(here);
    } else if (a.step === 'submit') {
      placed.push({ kind: 'pr' });
    }
  }
  return { actions: placed };
}

async function judgeBash(
  $: $,
  e: Input<BashHook>,
  next: NextOf<BashHook>,
): Promise<Output<BashHook>> {
  // A newer message overtakes anything decided from this one.
  const message = publishState.messages;
  const granted = NO_GRANT;
  const { review, publish } = baseState.gates;
  await loadShellAliases($);
  const reading = readCommand(e.command, baseState.shellAliases, marketplaceOf($.plugin.root));
  if (reading.touchesGate) return deny(SWITCHED_BY_BASH);
  const cls = reading.classification;
  if (cls.kind === 'refuse') return deny(cls.reason);
  // A gh command beside a commit or push is refused by classify.
  if (cls.kind === 'none') {
    const placed = await placeStacks($, reading.gh);
    if ('deny' in placed) return deny(placed.deny);
    const actions = placed.actions;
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
    const { gh, by, use } = await judgedGh($, quote(e.command), actions, granted);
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
    const spend = actions.length > 0 && publishState.grants.length > 0 ? { by, use } : null;
    const ran = await watch(
      $,
      await ensureRoot($),
      e,
      next,
      checked,
      by?.grant ?? granted,
      since,
      gh.ran,
      spend,
    );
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
    return deny(otherWorktree(target.top, root.top));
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
  let standing: Spend | null = null;
  if (cls.push) {
    // Review before consent, so the user is never asked to publish what a review
    // would then refuse.
    const coverage = review
      ? await gitPushUnreviewed(gitOf($), root.top, cls.push, reviewState.reviews)
      : { note: null };
    if ('deny' in coverage) return deny(`${coverage.deny} The command: ${quote(e.command)}`);
    const push = cls.push;
    const judged = (grant: Grant) =>
      judgePush(
        gitOf($),
        () => ladderOf($),
        root.top,
        pushConsent(quote(e.command)),
        push,
        grant,
        prUpdating($),
      );
    // Judged by each standing grant that fits, newest first, then by the
    // setting alone; refused by every grant that fits, it says what the newest
    // still lacks.
    let verdict: Awaited<ReturnType<typeof judged>> | null = null;
    let lacks: Awaited<ReturnType<typeof judged>> | null = null;
    if (publishState.grants.length > 0 && push.argv !== null) {
      const t = await pushTargets(gitOf($), root.top, push.argv);
      // A push whose words delete is read as deleting every ref, whatever its dry run shows.
      const use: Use = {
        git: t.refs.map((ref) => ({
          ref: ref.to,
          deletes: ref.flag === '-' || push.deletes,
          url: ref.url,
        })),
        remotes: await grantRemotes($, root),
      };
      standing = { by: null, use };
      for (const s of t.failed === null ? standingFor(use) : []) {
        const mine = await judged(s.grant);
        if ('deny' in mine) {
          lacks ??= mine;
          continue;
        }
        verdict = mine;
        standing = { by: s, use };
        break;
      }
    }
    verdict ??= await judged(granted);
    if ('deny' in verdict && lacks !== null) verdict = lacks;
    if ('deny' in verdict) {
      const use = standing?.use;
      const unread = use !== undefined && 'git' in use ? unreadRemotes(use.remotes) : null;
      return deny(unread === null ? verdict.deny : `${verdict.deny} ${unread}`);
    }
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
  const r = await watch(
    $,
    root,
    e,
    next,
    checked,
    standing?.by?.grant ?? granted,
    message,
    ran,
    standing,
  );
  if (note === null || r.deny !== undefined) return r;
  return { ...r, context: [...(r.context ?? []), note] };
}

// Longer than this, the refusal quotes only the start of the command.
const MAX_SHOWN = 300;

function quote(command: string): string {
  const shown = shownCommand(command, baseState.shellAliases);
  return shown.length > MAX_SHOWN ? `${shown.slice(0, MAX_SHOWN)}…` : shown;
}

// What a judged command does, so the standing grants it fits are spent once it
// ran; `by` is the one it was judged by.
type Spend = { by: StandingGrant | null; use: Use };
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
  // What the standing grant this call runs on allows; none when the setting let it through.
  granted: Grant = NO_GRANT,
  // The message count `granted` was read at; a newer message stops the call.
  message: number | null = null,
  ran: readonly Unasked[] = [],
  standing: Spend | null = null,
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
  if (standing !== null && r.deny === undefined) {
    spendAfter($, standing.use, r.isError !== true, standing.by);
  }
  const notes =
    r.deny === undefined ? [...unaskedNotes($, ran), ...(standing ? unsaved() : [])] : [];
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
      // A push the gate judged was recorded already; one from a script was not.
      const judged = ran.some((step) => step.step === 'push');
      const asked = covers(granted, 'push') || standingPushes(pushed.map((p) => p.branch));
      if (publish && pushed.length > 0 && !asked && !judged) {
        const ladder = await ladderOf($);
        if (permitted(granted, ladder).push) {
          ranUnasked($, { step: 'push', ladder });
        } else {
          notes.push(
            `review-cycle: this command pushed to ${pushed.map((p) => p.name).join(', ')} without the user asking for a push. Tell the user.`,
          );
        }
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
