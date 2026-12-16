// Whether the GitHub writes in a call may run on the stop-before ladder, and
// the refusals when they may not. Pure: what it needs from gh or the settings
// comes through `GhLookups`, which lookups.ts builds.

import type { Lookup } from '../base/engine';
import type { GhAction, PushRef, Unlookable } from '../base/github';
import type { DefaultBranch, DryRunRef } from '../base/push-targets';
import type { CoverageLookups } from '../base/refusal';
import { type MergeSet, mergeSet, type readStack } from '../base/shell/stack';
import { covers, type Grant, type NamedStep } from './consent';
import { asks, isCore, type Ladder, type Step } from './ladder';
import { askUser, type Offer, type PrDoes } from './offers';
import {
  askingReason,
  coveredRefusal,
  handOver,
  pushOutcome,
  refusedTail,
  unnamedTarget,
  type Needed,
  type Needs,
  type Unnamed,
} from './push-verdict';
import { grantable, mergedPull, pullKey } from './standing';

// `unreadable` names the settings file that could not be read, and why.
// `retired` names a retired rung the setting in force was read from.
export type InForce = Ladder & { unreadable?: string; retired?: string };
// A step that runs without the user asking for it directly, by the ladder.
export type Unasked = { step: Step; ladder: Ladder };

export type PullRequest = { cross: boolean; repo: string; branch: string };

export const PR_FIELDS = 'url,isCrossRepository,headRefName';
export const PR_JQ = String.raw`"\(.isCrossRepository) \(.url) \(.headRefName)"`;

export function parsePullRequest(out: string, what: string): PullRequest | { asks: string } {
  const read = /^(true|false) https?:\/\/([^/\s]+\/[^/\s]+\/[^/\s]+)\/pull\/\d+ (\S+)$/.exec(out);
  if (read === null) return { asks: `looking up ${what} printed \`${out}\`` };
  const [, cross = '', repo = '', branch = ''] = read;
  // The repository from the pull request's URL, so an Enterprise host survives.
  return { cross: cross === 'true', repo, branch };
}

export type GhLookups = CoverageLookups & {
  ladder: () => Promise<InForce>;
  // The pull request `gh pr view <lookup>` names: "<url> <state> <mergeStateStatus>".
  mergeTarget: (lookup: readonly string[]) => Promise<Lookup>;
  // The current repository's URL.
  repoUrl: () => Promise<Lookup>;
  // The branch the checkout is on, empty when HEAD is on none.
  branch: () => Promise<Lookup>;
  // The pull request `gh pr view <lookup>` names, `what` saying which in a failure.
  pullRequest: (
    lookup: readonly string[],
    what: string,
  ) => Promise<PullRequest | { asks: string; slow?: true }>;
  // The default branch of `repo` (HOST/OWNER/NAME or OWNER/NAME), or of the
  // repository gh picks when it is null.
  defaultBranch: (repo: string | null) => Promise<Lookup>;
  stack: (n: number) => ReturnType<typeof readStack>;
  // Whether gh-stack's leased push of the current stack to `remote` (null:
  // the one gh-stack picks) can only overwrite what this agent pushed.
  stackLease: (
    step: 'push' | 'sync' | 'submit',
    remote: string | null,
  ) => Promise<{ ok: true } | { asks: string; remedy?: string }>;
};

// A read's text without surrounding space; one that printed nothing names
// nothing, so the step asks.
function read(r: Lookup, what: string): Lookup {
  if (r.asks !== undefined) return r;
  const out = r.out.trim();
  return out === '' ? { asks: `looking up ${what} printed nothing` } : { out };
}

// What may run: what the user asked for, and what the ladder lets through.
type Allowed = Readonly<Record<Step, boolean>>;
export function permitted(granted: Grant, ladder: Ladder): Allowed {
  const free = (step: Step) => !asks(ladder, step);
  return {
    push: covers(granted, 'push') || free('push'),
    pr: granted.pr || free('pr'),
    comment: granted.comment || free('comment'),
    merge: granted.merge || free('merge'),
    approve: granted.approve || free('approve'),
    release: granted.release || free('release'),
  };
}

// `sample` is the step with stand-in names for the agent to replace.
export const askThem = (sample: Offer, shown: string): string => askUser([sample], shown, true);

const askFor = (offer: Offer, shown: string): string => askUser([offer], shown);
const askMerge = (t: Pick<Target, 'number' | 'repo' | 'home'>, shown: string): string =>
  askFor({ step: 'merge', pulls: [t.home ? t.number : `${t.repo}#${t.number}`] }, shown);

const STEP_NAME: Record<NamedStep, string> = {
  push: 'a push',
  pr: 'a pull request',
  merge: 'a merge',
  approve: 'an approval',
  release: 'a release',
  comment: 'a comment on GitHub',
};

export const ASKED_FOR: Record<Step | 'comment', string> = STEP_NAME;

// Why no grant covers the step, the setting included when its files could
// not be read.
export function notAsked(step: Step | 'comment', ladder: InForce): string {
  const why = `the user has not asked for ${ASKED_FOR[step]}`;
  return ladder.unreadable === undefined
    ? why
    : `could not read ${ladder.unreadable}, so the gate stops before every step, and ${why}`;
}

function prRefusal(shown: string, ladder: InForce, does?: PrDoes): string {
  const offer: Offer = does === undefined ? { step: 'pr' } : { step: 'pr', does };
  const to = does === undefined ? 'open one' : 'run it';
  return `${notAsked('pr', ladder)}, so nothing ran. To ${to}, ${askFor(offer, shown)}`;
}

// One pr grant covers every pr action in a command, so the question names each.
function prDoes(actions: readonly GhAction[]): PrDoes | undefined {
  const [first = 'open', ...rest] = new Set(
    actions.flatMap((a): PrDoes[number][] => (a.kind === 'pr' ? [a.does ?? 'open'] : [])),
  );
  return first === 'open' && rest.length === 0 ? undefined : [first, ...rest];
}

// An unnamed pr action may be no layer's at all (an MCP tool, an API call),
// so the layer rule is a condition and the usual ask stays.
function layerRefusal(shown: string, layers: readonly string[], ladder: InForce): string {
  const named = layers.map((l) => `\`${l}\``).join(', ');
  return `no grant fits this pull request as written. If it opens the pull request of ${named}, which the user's yes to ship covers, run it as \`gh pr create --head <layer>\`, the bare layer name, as its own command in this repository, with nothing before it, not even a \`cd\`, and no word built at run time. Otherwise, ${prRefusal(shown, ladder)}`;
}

function submitRefusal(shown: string, ladder: InForce): string {
  return `${notAsked('pr', ladder)}, and \`gh stack submit\` also pushes every active branch of the stack with --force-with-lease, so nothing ran. To run it, ${askFor({ step: 'stack-submit' }, shown)}`;
}

// The branch oakum's version pull request comes from: merging it is the release.
export const VERSION_BRANCH = 'oakum/version-packages';

const CANNOT: Record<'elsewhere' | 'unnamed', string> = {
  elsewhere:
    'something outside the words the gate looks up picks where it merges (a `--repo` built at run time, `GH_REPO=`, `GIT_DIR=`, `env -C`, `--hostname`, a URL on another host), so the gate cannot tell a release from a merge',
  unnamed:
    'it does not name the pull request by number and repository, so the gate cannot tell a release from a merge',
};

// `repo` is `<owner>/<name>`, on this repository's host; `home` whether it is
// this repository, whose owner is `homeOwner`.
type Target = {
  number: string;
  state: string;
  mergeState: string;
  repo: string;
  home: boolean;
  homeOwner: string;
  // Whether this repository's host, which is the pull request's, is github.com.
  github: boolean;
};

// Whether a pull request the user named is the target: a number names one in
// this repository, `<name>#<n>` one of this repository's owner, and
// `<owner>/<name>#<n>` that one.
function namesTarget(named: string, t: Omit<Target, 'state' | 'mergeState'>): boolean {
  if (/^\d+$/.test(named)) return t.home && named === t.number;
  const m = /^(?:([^/#]+)\/)?([^/#]+)#(\d+)$/.exec(named);
  if (m === null || m[3] !== t.number) return false;
  return `${m[1] ?? t.homeOwner}/${m[2]}` === t.repo;
}

const namedIn = (list: readonly string[], t: Target) => list.find((n) => namesTarget(n, t));
export const shownNamed = (named: string) =>
  /^\d+$/.test(named)
    ? `#${named}`
    : named.startsWith('?#')
      ? `${named.slice(1)} in a repository they did not name`
      : named;

// Why the gate cannot tell which pull request a merge reaches, and the fix.
const UNTOLD: Record<'elsewhere' | 'unnamed' | 'beside', { asks: string; remedy: string }> = {
  beside: {
    asks: 'other steps in the same command can change which pull request it reaches',
    remedy:
      'Run the merge as its own command. To merge in another repository, name the pull request and the repository: `gh pr merge <number> --repo <owner>/<name>`; `gh stack merge` takes no `--repo`, so give the user the command to run there themselves.',
  },
  elsewhere: {
    asks: 'something outside its words picks where it merges (`GH_REPO=`, `GH_HOST=`, `GIT_DIR=`, `env -C`, `--hostname`, a `--repo` built at run time, a URL on another host)',
    remedy:
      'For another repository on this host, write it out as `--repo <owner>/<name>`; for another host, give the user the command to run themselves; otherwise run it from this repository without those.',
  },
  unnamed: { asks: 'it does not name the pull request', remedy: 'Name it by number.' },
};

// What `gh stack merge <target>` merges, or why the gate cannot tell and the
// fix (null: ask the user).
async function stackSetOf(
  lookups: GhLookups,
  target: number | Unlookable,
): Promise<MergeSet | { asks: string; remedy: null }> {
  if (typeof target !== 'number') {
    if (target.cannot !== 'unnamed') return UNTOLD[target.cannot];
    return {
      asks: 'with no number it merges the current branch’s stack, which the gate does not look up',
      remedy: 'Name the stack or pull request: `gh stack merge <number> --yes`.',
    };
  }
  const read = await lookups.stack(target);
  if (read.asks !== undefined) return { asks: read.asks, remedy: read.slow ? SLOW : null };
  return mergeSet(target, read);
}

// A lookup GitHub was too slow to answer is retried, then the command handed to the user.
const SLOW =
  'GitHub did not answer in time. Run the same command again, and the gate checks it once GitHub answers; if it fails the same way again, give the user the gh command that does the same, written out whole, to run themselves.';
// A merge the gate could not tell from a release, handed to the user.
const HANDOVER =
  "If you hand it over, tell the user it may merge oakum's version pull request, which releases.";
const mergeRemedy = (remedy: string, shown: string) =>
  remedy === SLOW ? `${SLOW} ${HANDOVER} The command: ${shown}` : `${remedy} The command: ${shown}`;
// Asking the user again would not help: the next yes meets the same failure.
const UNREAD =
  'Check that gh can reach GitHub (`gh auth status`), then run the same command again; tell the user if it still fails.';

const hostOf = (url: string) => /^https?:\/\/([^/]+)\//.exec(url)?.[1];
const pathOf = (url: string) => url.replace(/^https?:\/\/[^/]+\//, '');

type Home = Omit<Target, 'number' | 'state' | 'mergeState'>;
type HomeRead = { home: Home } | { failed: 'slow' | 'unread' };

async function homeRead(lookups: GhLookups): Promise<HomeRead> {
  const home = read(await lookups.repoUrl(), 'the current repository');
  if (home.asks !== undefined) return { failed: home.slow === true ? 'slow' : 'unread' };
  const here = home.out.trim().toLowerCase();
  const m = /^([^/]+)\/[^/]+$/.exec(pathOf(here));
  if (hostOf(here) === undefined || m === null) return { failed: 'unread' };
  return {
    home: { repo: m[0], home: true, homeOwner: m[1] ?? '', github: hostOf(here) === 'github.com' },
  };
}

async function homeOf(lookups: GhLookups): Promise<Home | null> {
  const r = await homeRead(lookups);
  return 'failed' in r ? null : r.home;
}

const UNREAD_HOME = 'The gate could not read which repository this is.';
// A layer named bare or with any repository, by its number alone.
const byNumber = (named: string, n: number | undefined) =>
  n !== undefined && named.slice(named.lastIndexOf('#') + 1) === String(n);
const failedRemedy = (r: { failed: 'slow' | 'unread' }) => (r.failed === 'slow' ? SLOW : UNREAD);

// A delete grant, not a push grant, fits a delete (pushFits), and its question
// names `origin`, so it is offered only for this repository's branch.
async function deleteTail(
  lookups: GhLookups,
  { name, repo }: { name: string; repo: string | null },
  shown: string,
): Promise<string> {
  const ask = `To go ahead, ${askFor({ step: 'delete', branch: name }, shown)}`;
  if (repo === null) return ask;
  const r = await homeRead(lookups);
  if ('failed' in r) return `${UNREAD_HOME} ${failedRemedy(r)}`;
  return r.home.repo === repo.toLowerCase().split('/').slice(-2).join('/')
    ? ask
    : `It deletes \`${name}\` in \`${repo}\`, which a delete question names only on \`origin\`: give the user the command to run themselves.`;
}

// The pull request a merge reaches in this repository, as GitHub resolves its
// selector (a number, branch or URL), or why the gate cannot tell and the fix
// (null: retry, or ask the user).
async function targetOf(
  lookups: GhLookups,
  lookup: readonly string[] | { cannot: 'elsewhere' | 'unnamed' | 'beside' },
): Promise<Target | { asks: string; remedy: string | null; unread?: true }> {
  if ('cannot' in lookup) return UNTOLD[lookup.cannot];
  const r = read(await lookups.mergeTarget(lookup), 'the pull request it merges');
  if (r.asks !== undefined) return { asks: r.asks, remedy: r.slow ? SLOW : UNREAD, unread: true };
  const m = /^(https?:\/\/\S+)\/pull\/(\d+) ([A-Z]+) ([A-Z_]+)$/.exec(r.out);
  if (m === null) {
    return {
      asks: `looking up the pull request it merges printed ${JSON.stringify(r.out)}`,
      remedy: UNREAD,
      unread: true,
    };
  }
  const [, url = '', number = '', state = '', mergeState = ''] = m;
  const home = read(await lookups.repoUrl(), 'the current repository');
  if (home.asks !== undefined) {
    return { asks: home.asks, remedy: home.slow ? SLOW : UNREAD, unread: true };
  }
  const here = home.out.trim().toLowerCase();
  const there = url.toLowerCase();
  // A named repository is read on this repository's host only.
  if (hostOf(there) !== hostOf(here)) {
    return {
      asks: `it merges a pull request in ${url}, on another host than this repository`,
      remedy: 'If the user meant that one, give them the command to run themselves.',
    };
  }
  const repo = pathOf(there);
  const homeOwner = pathOf(here).split('/')[0] ?? '';
  const github = hostOf(here) === 'github.com';
  return { number, state, mergeState, repo, home: there === here, homeOwner, github };
}

// Whether a merge that named no pull request reaches one from this repository
// headed by the current branch or oakum's version branch; a fork's branch can
// share either name. A lookup that fails says why.
async function pointedAt(
  lookups: GhLookups,
  lookup: readonly string[],
): Promise<boolean | { asks: string; remedy: string | null }> {
  const pr = await lookups.pullRequest(lookup, MERGED);
  if ('asks' in pr) return { asks: pr.asks, remedy: pr.slow ? SLOW : null };
  if (pr.cross) return false;
  if (pr.branch === VERSION_BRANCH) return true;
  const here = await lookups.branch();
  return here.asks === undefined
    ? here.out.trim() === pr.branch
    : { asks: here.asks, remedy: null };
}

const MERGED = 'the pull request it merges';

// One verdict reads a pull request at most once: pointing and the release
// check both ask for it.
function pullRequestOnce(lookups: GhLookups): GhLookups {
  const seen = new Map<string, ReturnType<GhLookups['pullRequest']>>();
  return {
    ...lookups,
    pullRequest: (lookup, what) => {
      const key = `${what}\n${lookup.join('\n')}`;
      const read = seen.get(key) ?? lookups.pullRequest(lookup, what);
      seen.set(key, read);
      return read;
    },
  };
}

// Which step a merge is: a release when it merges this repository's version
// pull request. A lookup that fails says why, and the merge asks.
async function mergeStep(
  lookups: GhLookups,
  lookup: readonly string[],
): Promise<{ step: 'merge' | 'release' } | { asks: string; slow?: true }> {
  const pr = await lookups.pullRequest(lookup, MERGED);
  if ('asks' in pr) return pr.slow ? { asks: pr.asks, slow: true } : { asks: pr.asks };
  return { step: !pr.cross && pr.branch === VERSION_BRANCH ? 'release' : 'merge' };
}

// Why a push the ladder lets through asks anyway, or null: one to the
// default branch, or one whose branch the gate cannot tell.
async function pushAsks(lookups: GhLookups, ref: PushRef, core: boolean): Promise<string | null> {
  // Only a write the parser named as a tag push or a write to the default
  // branch, neither forcing nor deleting; a GraphQL ref mutation names neither.
  const plain =
    'asks' in ref &&
    (ref.tag !== undefined || ref.toDefault === true) &&
    !ref.force &&
    ref.deletes !== true &&
    ref.unknown !== true &&
    ref.branch === undefined;
  if (core && plain) return null;
  const t = await branchOf(lookups, ref);
  if ('asks' in t) return t.asks;
  return askingReason([t.ref], t.defaults, core);
}

// The branch a GitHub write updates and its repository's default branch.
// `asks` keeps the branch when only the default branch could not be read.
async function branchOf(
  lookups: GhLookups,
  ref: PushRef,
): Promise<
  { ref: DryRunRef; defaults: Map<string, DefaultBranch> } | { asks: string; ref?: DryRunRef }
> {
  if ('asks' in ref) return { asks: ref.asks };
  let target: { branch: string; repo: string | null } = { branch: '', repo: null };
  if ('head' in ref) {
    const head = await lookups.pullRequest(ref.head, 'the pull request it updates');
    if ('asks' in head) return { asks: head.asks };
    if (head.cross) return { asks: "it updates a branch in the pull request's fork" };
    if (head.branch === '') return { asks: 'the pull request it updates names no branch' };
    target = head;
  } else target = ref;
  const url = target.repo ?? '';
  const branch: DryRunRef = { flag: ' ', to: `refs/heads/${target.branch}`, url };
  const r = read(await lookups.defaultBranch(target.repo), 'the default branch');
  if (r.asks !== undefined) return { asks: r.asks, ref: branch };
  return { ref: branch, defaults: new Map([[url, { branch: r.out }]]) };
}

const judged = (u: Unnamed | null) => (u === null ? null : { unnamed: u });

// What a push the user asked for still needs: their naming of the default
// branch or tag it writes, or a word to the agent that its target went
// unchecked. A write that names no branch lands on the default one.
async function coveredAsks(
  lookups: GhLookups,
  ref: PushRef,
  named: readonly string[],
  level: Needed,
): Promise<Needs | null> {
  if ('asks' in ref && ref.tag !== undefined) {
    const flag = ref.deletes ? '-' : ' ';
    const tag: DryRunRef = { flag, to: `refs/tags/${ref.tag}`, url: '' };
    return judged(unnamedTarget([tag], new Map(), named, level));
  }
  if ('asks' in ref && (ref.toDefault || ref.unknown)) {
    return { change: { why: ref.asks, fix: ref.remedy ?? WRITE_OUT } };
  }
  if ('asks' in ref && ref.branch !== undefined) {
    const { name, repo, deletes } = ref.branch;
    const r = read(await lookups.defaultBranch(repo), 'the default branch');
    const url = repo ?? '';
    const defaults = new Map(r.asks === undefined ? [[url, { branch: r.out }]] : []);
    const to: DryRunRef = { flag: deletes ? '-' : '+', to: `refs/heads/${name}`, url };
    const u = unnamedTarget([to], defaults, named, level);
    if (u !== null) return { unnamed: u };
    return r.asks === undefined ? null : unchecked(r.asks);
  }
  const t = await branchOf(lookups, ref);
  if ('defaults' in t) return judged(unnamedTarget([t.ref], t.defaults, named, level));
  const u = t.ref === undefined ? null : unnamedTarget([t.ref], new Map(), named, level);
  return u === null ? unchecked(t.asks) : { unnamed: u };
}

const WRITE_OUT =
  'Write the branch and repository out in the call, and the push is judged by where it goes.';

const unchecked = (why: string): Needs => ({
  note: `review-cycle ran the push the user asked for without checking where it goes: ${why}. If it may have reached the default branch or a tag they did not name, tell them.`,
});

// Each kind's sample is typed to that kind's step.
const GH_ASK: { [K in 'merge' | 'approve' | 'release' | 'push']: Offer & { step: K } } = {
  merge: { step: 'merge', pulls: ['116'] },
  approve: { step: 'approve', pull: '116' },
  release: { step: 'release', versions: ['v0.25.0'] },
  push: { step: 'push', branch: 'fix/x' },
};
type GhKind = keyof typeof GH_ASK | 'comment';

function ghRefusal(
  shown: string,
  kind: GhKind,
  ladder: InForce,
  always: string | null,
  thread: Threads = null,
  then: string | null = null,
): string {
  const asksAnyway = always === null ? '' : ` This asks whatever the setting: ${always}.`;
  const unreviewed =
    kind === 'push' ? ' It writes to GitHub directly, so no review covers it.' : '';
  if (thread === 'reply') {
    return `${notAsked(kind, ladder)}, so nothing ran. ${REPLY_TOOL} The command: ${shown}`;
  }
  const resolves = thread === 'resolve' ? ` ${RESOLVE_TOOL}` : '';
  const ask = kind === 'comment' ? askComment(shown) : askThem(GH_ASK[kind], shown);
  return `${notAsked(kind, ladder)}, so nothing ran.${asksAnyway}${unreviewed}${resolves} ${then ?? `To go ahead, ${ask}`}`;
}

// The thread actions of a refused call: replies alone, which the reply tool
// posts instead, or replies and resolves, which it does only under one setting.
type Threads = 'reply' | 'resolve' | null;

function threadsOf(actions: readonly GhAction[]): Threads {
  const comments = actions.filter((a) => a.kind === 'comment');
  if (comments.every((a) => a.thread === 'reply')) return 'reply';
  return comments.every((a) => a.thread !== undefined) ? 'resolve' : null;
}

// The reply tool decides by the prUpdates setting, which a `gh` call cannot.
const REPLY_TOOL =
  "Reply to a review thread with review-cycle's mcp__review-cycle__reply tool instead, taking thread ids from mcp__review-cycle__threads: it runs without asking when the user's prUpdates setting allows the reply, and says what to ask when it does not.";

const RESOLVE_TOOL =
  "When the user's prUpdates setting is `push, reply and resolve`, review-cycle's mcp__review-cycle__reply tool resolves a thread a bot opened, with the reply that names its fix commit, without asking; otherwise ask.";

// A reply grant covers replies on one pull request; what the replies say is
// shown to the user above the question, not granted by it.
function askComment(shown: string): string {
  return `show the user what the replies would say, then ${askThem({ step: 'comment', pull: '116' }, shown)}`;
}

const MODERATES = 'it dismisses, deletes, hides or reopens what someone wrote';
// A grant covers a comment only on the pull request or issue it names.
const UNPLACED =
  'The gate cannot tell which pull request or issue it lands on, so no grant covers it: comment with `gh pr comment <number>` or `gh issue comment <number>` instead, or give the user the command to run themselves.';

// The pull request or issue a comment lands on, as act_on names it: by its
// number here, with its repository elsewhere; null when the gate cannot tell.
async function commentedOn(
  lookups: GhLookups,
  lookup: readonly string[] | Unlookable | undefined,
): Promise<string | null> {
  if (lookup === undefined || 'cannot' in lookup) return null;
  const named = mergedPull(lookup, null);
  if (named !== null && !named.includes('#')) return named;
  if (named !== null) {
    const home = await homeOf(lookups);
    return pullKey(named, home?.repo);
  }
  const t = await targetOf(lookups, lookup);
  if ('asks' in t) return null;
  return t.home ? t.number : `${t.repo}#${t.number}`;
}

// `notes` tell the agent what ran unchecked.
export type GhVerdict = { deny: string } | { ran: Unasked[]; notes?: readonly string[] };

// What the GitHub writes in a call may run, or the refusal of the first one
// that may not. A requested pull request lets no push through GitHub's API,
// which no review covers.
export async function judgeGh(
  shown: string,
  actions: readonly GhAction[],
  consent: GhConsent,
  given: GhLookups,
): Promise<GhVerdict> {
  const { grant: asked } = consent;
  const lookups = pullRequestOnce(given);
  const ran: Unasked[] = [];
  const notes: string[] = [];
  if (actions.length === 0) return { ran };
  const ladder = await lookups.ladder();
  const refuse = (
    kind: GhKind,
    always: string | null,
    thread: Threads = null,
    then: string | null = null,
  ) => ({ deny: ghRefusal(shown, kind, ladder, always, thread, then) });
  // A stack merge is judged as the merges it expands to, in its place, each
  // under the grant that covered the stack.
  const queue: { action: GhAction; granted?: Grant }[] = actions.map((action) => ({ action }));
  for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
    // With the Review gate off, a file committed on GitHub is a push to its branch.
    const action: GhAction =
      item.action.kind === 'unreviewed' && !lookups.reviewOn
        ? { kind: 'push', ref: item.action.ref }
        : item.action;
    const granted = item.granted ?? asked;
    const may = permitted(granted, ladder);
    switch (action.kind) {
      case 'pr': {
        if (!may.pr) {
          const does = prDoes(actions);
          if (action.head === undefined && does === undefined && consent.layers !== undefined) {
            return { deny: layerRefusal(shown, consent.layers, ladder) };
          }
          return { deny: prRefusal(shown, ladder, does) };
        }
        if (!granted.pr && may.pr) ran.push({ step: 'pr', ladder });
        break;
      }
      case 'unreviewed': {
        return {
          deny: `${action.why}, so no reviewer sees what it publishes, and nothing ran. Make the change here, run \`/review-cycle:review\`, and push it with git. The command: ${shown}`,
        };
      }
      case 'unread': {
        const remedy = action.remedy ?? 'Run the gh command itself, written out.';
        return {
          deny: `${action.why}, so the gate cannot tell which step it takes, and nothing ran. ${remedy} The command: ${shown}`,
        };
      }
      case 'comment': {
        // A reply on a review thread follows prUpdates, which only the reply tool reads.
        if (action.thread !== undefined) {
          if (!granted.comment && !isCore(ladder)) {
            return refuse('comment', null, threadsOf(actions));
          }
          break;
        }
        // Taking back what someone wrote runs only with the Publish gate off: no
        // grant covers it (standing.ts actionFits), so the user runs it.
        if (action.moderates === true) {
          if (isCore(ladder)) break;
          return {
            deny: `${MODERATES}, so nothing ran, whatever the setting or request. ${handOver(shown)}`,
          };
        }
        if (!may.comment) {
          const pull = await commentedOn(lookups, action.lookup);
          const then =
            pull === null
              ? `${UNPLACED} The command: ${shown}`
              : `To go ahead, ${askFor({ step: 'comment', pull }, shown)}`;
          return { deny: `${notAsked('comment', ladder)}, so nothing ran. ${then}` };
        }
        if (!granted.comment) ran.push({ step: 'comment', ladder });
        break;
      }
      case 'approve': {
        if (!may.approve) return refuse('approve', null);
        if (!granted.approve && may.approve) ran.push({ step: 'approve', ladder });
        break;
      }
      case 'release': {
        if (!may.release) return refuse('release', null);
        const named = granted.releaseNamed;
        const { tag } = action;
        if (named.length > 0 && asks(ladder, 'release') && (tag === null || !named.includes(tag))) {
          const asked = named.map((v) => `\`${v}\``).join(', ');
          const which = tag === null ? 'a release the gate cannot name' : `\`${tag}\``;
          const ask =
            tag === null
              ? askThem(GH_ASK.release, shown)
              : askFor({ step: 'release', versions: [tag] }, shown);
          return {
            deny: `the user asked to release ${asked}, and this releases ${which}, so nothing ran. To go ahead, ${ask}`,
          };
        }
        if (!granted.release && may.release) ran.push({ step: 'release', ladder });
        break;
      }
      case 'push': {
        const { ref } = action;
        const needed = 'asks' in ref && ref.force ? 'bare' : 'push';
        // With the Publish gate off a plain write runs, asked for or not.
        if (isCore(ladder) && needed === 'push' && (await pushAsks(lookups, ref, true)) === null) {
          break;
        }
        if (covers(granted, needed)) {
          const c = await coveredAsks(lookups, ref, granted.pushNamed, needed);
          if (c === null) break;
          if ('note' in c) {
            notes.push(c.note);
            break;
          }
          return { deny: coveredRefusal(c, shown) };
        }
        if ('asks' in ref && !grantable(ref)) {
          return {
            deny: `nothing ran, and no answer lets it run as written: ${ref.asks}. ${ref.remedy ?? WRITE_OUT}`,
          };
        }
        const outcome = await pushOutcome(needed, may.push, () =>
          pushAsks(lookups, ref, isCore(ladder)),
        );
        if (outcome.kind === 'unasked' && may.push) ran.push({ step: 'push', ladder });
        if (outcome.kind !== 'refused') break;
        if (outcome.missing === 'bare') {
          const tag = 'asks' in ref ? ref.tag : undefined;
          const branch = 'asks' in ref ? ref.branch?.name : undefined;
          const ask =
            tag !== undefined
              ? askFor({ step: 'force-push-tag', tag }, shown)
              : branch === undefined
                ? askThem({ step: 'force-push-bare', branch: 'fix/x' }, shown)
                : askFor({ step: 'force-push-bare', branch }, shown);
          return {
            deny: `a forced ref update overwrites whatever the ${tag === undefined ? 'branch' : 'tag'} holds, with no lease, and the user has not asked for a bare force, so nothing ran. If they want one, ${ask}`,
          };
        }
        // Asked as the push asks once covered, so a yes is not refused again.
        const c = await coveredAsks(lookups, ref, [], needed);
        const then = c === null || 'note' in c ? null : refusedTail(c, shown, outcome.always);
        const del =
          then === null && 'asks' in ref && ref.branch?.deletes
            ? await deleteTail(lookups, ref.branch, shown)
            : null;
        return refuse('push', outcome.always, null, then ?? del);
      }
      case 'merge': {
        if (action.admin) {
          return {
            deny: `--admin merges past branch protection, which the gate never lets an agent do, so nothing ran. Give the user the command to run themselves, and say why it needs --admin. The command: ${shown}`,
          };
        }
        // Named pull requests bind by the repository and number GitHub
        // resolves (namesTarget), whatever the setting.
        const nowNamed = granted.mergeNamed;
        const nowAny = granted.merge && nowNamed.length === 0;
        let coversNow = nowAny;
        let target: Target | null = null;
        // A bare merge reaches this branch's pull request.
        const bare =
          !('cannot' in action.lookup) &&
          (action.lookup[0] === undefined || action.lookup[0] === '--repo');
        const free = bare && nowAny;
        // An unnamed merge whose target nothing named, or whose lookup failed,
        // is judged as if unasked, so it is never stricter than the setting;
        // a refusal there still names the failure (`lost`).
        const settingMay = nowAny && !asks(ladder, 'merge');
        let unasked = false;
        let lost: string | null = null;
        if (granted.merge && !free) {
          const t = await targetOf(lookups, action.lookup);
          if ('asks' in t) {
            const named = nowNamed.map((n) => shownNamed(n)).join(', ');
            const remedy =
              t.remedy === null
                ? `To go ahead, ${askThem(GH_ASK.merge, shown)}`
                : mergeRemedy(t.remedy, shown);
            lost =
              'unread' in t
                ? `GitHub could not be read (${t.asks}), so the gate cannot tell which pull request this merges or rule out oakum's version pull request, and nothing ran. ${remedy}`
                : `the user asked to merge ${named || 'a pull request'}, and the gate cannot tell whether this is it: ${t.asks}, so nothing ran. ${remedy}`;
            unasked = settingMay && named === '';
            if (!unasked) return { deny: lost };
            coversNow = false;
          } else if (!t.home && namedIn(nowNamed, t) === undefined) {
            return {
              deny: `it merges #${t.number} in ${t.repo}, not this repository, and the user has not named it with its repository, so nothing ran. To go ahead, ${askMerge(t, shown)}`,
            };
          } else {
            const nowHere = namedIn(nowNamed, t);
            unasked = settingMay && nowHere === undefined;
            // A merge naming no pull request covers this branch's or the version one.
            const pointing =
              t.home && nowAny && !('cannot' in action.lookup)
                ? await pointedAt(lookups, action.lookup)
                : false;
            if (typeof pointing === 'object') {
              const remedy =
                pointing.remedy === null
                  ? `To go ahead, ${askMerge(t, shown)}`
                  : mergeRemedy(pointing.remedy, shown);
              lost = `the user named no pull request, and the gate cannot tell whether #${t.number} is this branch's or the version pull request: ${pointing.asks}, so nothing ran. ${remedy}`;
              if (!unasked) return { deny: lost };
            }
            target = t;
            coversNow = nowAny ? pointing === true : nowHere !== undefined;
          }
        }
        let known: Awaited<ReturnType<typeof mergeStep>> | null = null;
        if (target !== null && !coversNow && !unasked) {
          const named = nowNamed.map((n) => shownNamed(n)).join(', ');
          const wanted = named
            ? `the user asked to merge ${named}`
            : nowAny
              ? `the user named no pull request, and #${target.number} is neither this branch's nor the version pull request`
              : 'the gate cannot tell which pull request the user asked to merge';
          // A release bound to a named pull request covers no other one.
          if (granted.release && named === '' && !('cannot' in action.lookup)) {
            known = await mergeStep(lookups, action.lookup);
          }
          const unread = known !== null && 'asks' in known ? ` (${known.asks})` : '';
          if (known === null || 'asks' in known || known.step !== 'release') {
            return {
              deny: `it merges #${target.number}, and ${wanted}${unread}, so nothing ran. To go ahead, ${askMerge(target, shown)}`,
            };
          }
        }
        // A release that named versions cannot say which a version pull
        // request carries, so it does not cover merging one.
        const anyRelease = granted.release && granted.releaseNamed.length === 0;
        const asked = { ...granted, merge: coversNow, release: anyRelease };
        const mayHere = permitted(asked, ladder);
        // A release asks its own question, so only a covered merge with a
        // release grant skips the lookup that tells a merge from a release.
        const covered =
          granted.mergeNamed.length === 0 ||
          (target !== null && namedIn(nowNamed, target) !== undefined);
        if (coversNow && covered && anyRelease) break;
        // Allowed either way, a merge needs no lookup to run. One that runs
        // unasked is looked up only so its note names the step it is.
        if (mayHere.merge && mayHere.release) {
          if (!asked.merge) {
            const it = 'cannot' in action.lookup ? null : await mergeStep(lookups, action.lookup);
            const step = it !== null && 'step' in it ? it.step : 'merge';
            if (!asked[step]) ran.push({ step, ladder });
          }
          break;
        }
        const { lookup } = action;
        let which: Awaited<ReturnType<typeof mergeStep>>;
        if (known !== null) which = known;
        else if (!('cannot' in lookup)) which = await mergeStep(lookups, lookup);
        else if (lookup.cannot === 'beside') {
          return {
            deny: `other steps in the same command can change which pull request the merge reaches, so the gate cannot tell a release from a merge, and nothing ran. ${UNTOLD.beside.remedy} The command: ${shown}`,
          };
        } else which = { asks: CANNOT[lookup.cannot] };
        const refused = 'asks' in which || !mayHere[which.step];
        if (refused && lost !== null) return { deny: lost };
        if ('asks' in which && mayHere.merge) {
          if (which.slow === true) {
            return {
              deny: `the gate could not tell this merge from a release: ${which.asks}. Nothing ran. ${mergeRemedy(SLOW, shown)}`,
            };
          }
          const pull =
            target === null
              ? null
              : target.home
                ? target.number
                : `${target.repo}#${target.number}`;
          const ask =
            pull === null
              ? askThem({ step: 'merge-release', pull: '62' }, shown)
              : askFor({ step: 'merge-release', pull }, shown);
          return {
            deny: `the merge may be a release, which the user has not allowed: ${which.asks}. Nothing ran. To merge it, ${ask}`,
          };
        }
        if ('asks' in which) return refuse('merge', which.asks);
        const step = which.step;
        // A pull request named with its repository keeps it unless that is this one.
        const named = target === null ? mergedPull(lookup, null) : null;
        const home = named?.includes('#') ? await homeOf(lookups) : null;
        const pull =
          target !== null
            ? target.home
              ? target.number
              : `${target.repo}#${target.number}`
            : named === null
              ? undefined
              : pullKey(named, home?.repo);
        if (step === 'release' && !mayHere.release && !anyRelease && granted.release) {
          const named = granted.releaseNamed.map((v) => `\`${v}\``).join(', ');
          const merging =
            pull === undefined
              ? 'the version pull request'
              : pull.includes('#')
                ? pull
                : `#${pull}`;
          const ask =
            pull === undefined
              ? askThem({ step: 'release', pull: '130' }, shown)
              : askFor({ step: 'release', pull }, shown);
          return {
            deny: `the user asked to release ${named}, and merging ${merging} releases what it carries, which the gate does not read, so nothing ran. To go ahead, ${ask}`,
          };
        }
        if (!mayHere[step]) {
          const known: Offer | null =
            pull === undefined
              ? null
              : step === 'release'
                ? { step, pull }
                : { step, pulls: [pull] };
          const then = known === null ? null : `To go ahead, ${askFor(known, shown)}`;
          return refuse(step, null, null, then);
        }
        if (!asked[step] && mayHere[step]) ran.push({ step, ladder });
        break;
      }
      case 'stack': {
        // Review before consent, as for `git push`: what no review covers is
        // refused before the user is asked.
        let link: { remote: string | null; branches: string[]; r: Lookup } | null = null;
        let remote: string | null = null;
        if (action.step === 'link') {
          if ('unread' in action.where) {
            return {
              deny: `\`gh stack link\` pushes the branches it names, and ${action.where.unread}, so the gate cannot tell whether one is the default branch, and nothing ran. Run it on its own, from this repository, with at most one \`--remote\`. The command: ${shown}`,
            };
          }
          const branches = action.branches ?? [];
          remote = action.where.remote;
          if (branches.length > 0) {
            // The default branch gh reads is this repository's, not a named remote's.
            const r: Lookup =
              remote === null
                ? read(await lookups.defaultBranch(null), 'the default branch')
                : {
                    asks: `it pushes to \`${remote}\`, whose default branch the gate does not read`,
                  };
            const seen = await lookups.branchesUnreviewed(
              remote,
              branches,
              r.asks === undefined ? r.out : null,
            );
            if ('deny' in seen)
              return { deny: `\`gh stack link\`: ${seen.deny} The command: ${shown}` };
            if (seen.note !== null) notes.push(seen.note);
            link = { remote, branches, r };
          }
        } else {
          // A sync's rebased trees do not exist yet, so nothing can be checked.
          if (action.step === 'sync' && lookups.reviewOn) {
            return {
              deny: `\`gh stack sync\` rebases the stack and pushes it in one step, so the gate cannot check that a reviewer saw what it publishes, and nothing ran. Run \`gh stack rebase\`, review the result, then \`gh stack push\`. The command: ${shown}`,
            };
          }
          if ('unread' in action.where) {
            const cannot = lookups.reviewOn
              ? 'check that a reviewer saw what it publishes'
              : 'tell which remote its leased push overwrites';
            return {
              deny: `\`gh stack ${action.step}\` pushes the stack, and ${action.where.unread}, so the gate cannot ${cannot}, and nothing ran. Run it on its own, with at most one \`--remote\`. The command: ${shown}`,
            };
          }
          remote = action.where.remote;
          const seen = await lookups.stackUnreviewed(remote);
          if ('deny' in seen)
            return { deny: `\`gh stack ${action.step}\`: ${seen.deny} The command: ${shown}` };
          if (seen.note !== null) notes.push(seen.note);
        }
        if (action.step === 'submit' || action.step === 'link') {
          // Asked for both at once unless the push runs on the setting alone,
          // so one answer covers the command: a push asked for in this message
          // does not last to the answer.
          if (!may.pr && action.step === 'submit') {
            const bound = asks(ladder, 'push')
              ? null
              : await lookups.stackLease(action.step, remote);
            if (bound === null || 'asks' in bound) {
              return { deny: submitRefusal(shown, ladder) };
            }
          }
          if (!may.pr) return { deny: prRefusal(shown, ladder) };
          if (!granted.pr && may.pr) ran.push({ step: 'pr', ladder });
        }
        // `link` pushes plainly, asking first for a branch the user must name;
        // the rest lease every active branch.
        if (action.step === 'link') {
          // With the Publish gate off, a push to the default branch runs.
          if (link !== null && !isCore(ladder)) {
            const { branches, r } = link;
            const defaults = new Map(r.asks === undefined ? [['', { branch: r.out }]] : []);
            const refs = branches.map((b) => ({ flag: ' ', to: `refs/heads/${b}`, url: '' }));
            // The grants that fit a link name no branch, so none covers the default one.
            const u = unnamedTarget(refs, defaults, granted.pushNamed, 'push');
            if (u !== null) {
              return {
                deny: `\`gh stack link\` pushes the branches it names, and ${u.why}, so nothing ran. ${handOver(shown)}`,
              };
            }
            if (!may.push) return refuse('push', null);
            // As for `git push`: a push the setting let through asks when its
            // target is unchecked; one the user asked for runs with a note.
            if (r.asks !== undefined && !covers(granted, 'push')) {
              return refuse('push', `the default branch could not be read (${r.asks})`);
            }
            if (r.asks !== undefined) {
              notes.push(
                `review-cycle ran \`gh stack link\` without checking whether a branch it pushes is the default branch: ${r.asks}. If it may have pushed one the user did not name, tell them.`,
              );
            }
          }
          if (!may.push) return refuse('push', null);
          if (!covers(granted, 'push')) ran.push({ step: 'push', ladder });
          break;
        }
        if (covers(granted, 'lease')) break;
        const ask = askFor({ step: 'stack-push' }, shown);
        if (!may.push) {
          const asked =
            consent.shipPushed === true && action.step === 'push'
              ? "the stack push the user's yes to ship covered has run, and it covers one"
              : 'the user has not asked for a forced push';
          return {
            deny: `\`gh stack ${action.step}\` pushes every active branch of the stack with --force-with-lease, and ${asked}, so nothing ran. If they want it, ${ask}`,
          };
        }
        // A push request covers gh-stack's own leased push while it can only
        // overwrite what this agent pushed.
        const bound = await lookups.stackLease(action.step, remote);
        if ('asks' in bound) {
          return {
            deny: `\`gh stack ${action.step}\` pushes every active branch of the stack with --force-with-lease. A push request covers that only while each branch is where this agent last pushed it, and ${bound.asks}, so nothing ran. ${bound.remedy ?? `If they want it, ${ask}`}`,
          };
        }
        if (!covers(granted, 'push') && may.push) ran.push({ step: 'push', ladder });
        break;
      }
      case 'stack-merge': {
        const set = await stackSetOf(lookups, action.target);
        if ('asks' in set) {
          const remedy = set.remedy ?? 'Give the user the command to run themselves.';
          return {
            deny: `\`gh stack merge\` merges a pull request and every unmerged one below it, and the gate cannot tell which: ${set.asks}, so nothing ran. ${mergeRemedy(remedy, shown)}`,
          };
        }
        const listed = set.prs.map((n) => `#${n}`).join(', ');
        // "Merge the stack?" or "Merge up to #3?" names every layer it merges,
        // each still judged as its own merge.
        const top = set.prs.at(-1);
        const named = granted.mergeNamed;
        // A layer named with its repository ("o/r#2") needs this repository read.
        const homeLookup = [...named, ...granted.mergeStack].some((n) => n.includes('#'))
          ? await homeRead(lookups)
          : null;
        const unread = homeLookup !== null && 'failed' in homeLookup ? homeLookup : null;
        const here = homeLookup === null || 'failed' in homeLookup ? null : homeLookup.home;
        const isLayer = (named: string, n: number | undefined) =>
          n !== undefined &&
          (here === null
            ? named === String(n)
            : namesTarget(named, { ...here, number: String(n) }));
        // Whether the grant names the stack, by a layer matcher.
        const stackedBy = (layer: typeof isLayer) =>
          granted.mergeStack.some(
            (t) =>
              t === 'stack' ||
              (set.stack && typeof action.target === 'number' && t === `stack:${action.target}`) ||
              (t.startsWith('upto:') && layer(t.slice('upto:'.length), top)),
          );
        const stacked = stackedBy(isLayer);
        const layerGrant = stacked
          ? { ...granted, merge: true, mergeNamed: set.prs.map(String) }
          : granted;
        // A stack merge of several needs each named, unless the setting
        // merges without asking.
        const [bottom, ...above] = set.prs.map(String);
        if (
          !stacked &&
          bottom !== undefined &&
          above.length > 0 &&
          asks(ladder, 'merge') &&
          !set.prs.every((n) => named.some((e) => isLayer(e, n)))
        ) {
          // The unread repository is to blame only when reading it could cover
          // the stack: when the layers match by number alone.
          if (
            unread !== null &&
            (stackedBy(byNumber) || set.prs.every((n) => named.some((e) => byNumber(e, n))))
          ) {
            return {
              deny: `\`gh stack merge\` merges ${listed} together, and the user named some with their repository. ${UNREAD_HOME} Nothing ran. ${mergeRemedy(failedRemedy(unread), shown)}`,
            };
          }
          return {
            deny: `\`gh stack merge\` merges ${listed} together, and the user has not named them all, so nothing ran. To merge them, ${askFor({ step: 'merge', pulls: [bottom, ...above] }, shown)}`,
          };
        }
        queue.unshift(
          ...set.prs.map((n) => ({
            action: {
              kind: 'merge' as const,
              admin: false,
              auto: false,
              lookup: [String(n)],
            },
            granted: layerGrant,
          })),
        );
        break;
      }
      default: {
        const unhandled: never = action;
        throw new Error(`no judgment for the gh action ${JSON.stringify(unhandled)}`);
      }
    }
  }
  return notes.length === 0 ? { ran } : { ran, notes };
}

// What judgeGh weighs besides the call.
// `layers`: the standing ships' layers (standing.ts shipLayers);
// `shipPushed`: a ship's grant whose push has run.
export type GhConsent = Readonly<{
  grant: Grant;
  layers?: readonly string[];
  shipPushed?: boolean;
}>;
