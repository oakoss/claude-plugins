// Whether the GitHub writes in a call may run on the stop-before ladder, and
// the refusals when they may not. Pure: what it needs from gh or the settings
// comes through `GhLookups`, which judge.ts builds.

import { covers, NAMED_ELSEWHERE, type Grant, type UnreadOffer } from '../consent/consent';
import { holds, settingLets, type Hold, type HoldReason, type HoldStep } from '../consent/hold';
import type { Ladder, Step } from '../consent/ladder';
import { namedShort, phraseOffer, UNLED, type Offer } from '../consent/offers';
import { type MergeSet, mergeSet, type readStack } from '../shell/stack';
import type { GhAction, PushRef, Unlookable } from './github';
import type { Coverage } from './push-coverage';
import {
  askingReason,
  coveredRefusal,
  offerThem,
  pushOutcome,
  refusedTail,
  unnamedTail,
  unnamedTarget,
  type DefaultBranch,
  type DryRunRef,
  type Needed,
  type Needs,
  type Unnamed,
} from './push-verdict';

// `unreadable` names the settings file that could not be read, and why.
// `retired` names a retired rung the setting in force was read from.
export type InForce = Ladder & { unreadable?: string; retired?: string };
// A step that runs without the user asking for it directly, by the ladder.
// `ready` says why a merge asked for once the pull request is ready ran now.
export type Unasked = { step: Step; ladder: Ladder; ready?: string };

// What a gh read printed, or why the step asks instead; `slow` when gh never
// answered, so running the step again may get through.
export type Lookup =
  | { out: string; asks?: never; slow?: never }
  | { asks: string; out?: never; slow?: true };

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

export type GhLookups = {
  ladder: () => Promise<InForce>;
  // The pull request `gh pr view <lookup>` names: "<url> <state> <mergeStateStatus>".
  mergeTarget: (lookup: readonly string[]) => Promise<Lookup>;
  // The current repository's URL.
  repoUrl: () => Promise<Lookup>;
  // The branch the checkout is on, empty when HEAD is on none.
  branch: () => Promise<Lookup>;
  // The default branch and the rolled-up state of its head commit's checks and
  // statuses: "<branch> <SUCCESS|PENDING|EXPECTED|FAILURE|ERROR|NONE>".
  mainChecks: () => Promise<Lookup>;
  // This repository's version pull requests, newest first: "<n>:<STATE> …".
  versionPulls: () => Promise<Lookup>;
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
  ) => Promise<{ ok: true } | { asks: string }>;
  // Why gh-stack's push of the current stack to `remote` may not run for
  // content no reviewer saw, or a note for one that may.
  stackUnreviewed: (remote: string | null) => Promise<Coverage>;
  // The same for the branches `gh stack link` pushes, measured from
  // `defaultBranch`, or from nothing when it could not be read.
  branchesUnreviewed: (
    remote: string | null,
    branches: readonly string[],
    defaultBranch: string | null,
  ) => Promise<Coverage>;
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
export function permitted(granted: Grant, ladder: Ladder, held: Hold): Allowed {
  const free = (step: Step) => settingLets(step, ladder, held);
  return {
    push: covers(granted, 'push') || free('push'),
    pr: granted.pr || free('pr'),
    merge: granted.merge || free('merge'),
    approve: granted.approve || free('approve'),
    release: granted.release || free('release'),
  };
}

// Names the step for the agent to fill in; `sample` is that step with stand-in names.
export function askThem(sample: Offer, shown: string): string {
  return `stop and end your reply with the question mcp__review-cycle__offer gives for step ${sample.step}, word for word and alone in its last paragraph, ${UNLED}, such as "${phraseOffer(sample)}", then end your turn; their answer decides. Without that tool, ask in the example's form, naming the real pull request, branch or version. The command: ${shown}`;
}

const askFor = (offer: Offer, shown: string): string => offerThem(phraseOffer(offer), shown);
// A repository `owner/name#n` cannot name is asked for by its link, which
// names a pull request on github.com alone.
function askMerge(t: Pick<Target, 'number' | 'repo' | 'home' | 'github'>, shown: string): string {
  if (!t.home && !t.github && !namedShort(t.repo)) {
    return `give the user the command to run themselves: no question can name a pull request in ${t.repo} on this host. The command: ${shown}`;
  }
  return askFor({ step: 'merge', pulls: [t.home ? t.number : `${t.repo}#${t.number}`] }, shown);
}

const STEP_NAME: Record<HoldStep, string> = {
  push: 'a push',
  pr: 'a pull request',
  merge: 'a merge',
  approve: 'an approval',
  release: 'a release',
  comment: 'a comment on GitHub',
};

// For a message that asks for steps beside other work (`besideOf`): what the
// agent does about a request the gate did not grant.
export function besideNote(steps: readonly HoldStep[]): string {
  const named = steps.map((s) => STEP_NAME[s]).join(' and ');
  return `review-cycle: this message seems to ask for ${named} beside other work, which the gate reads as no request, so it granted nothing. If the user asked for it, do the other work, then end your reply with the question mcp__review-cycle__offer gives for it, or for the first of them when no one question covers them all, on a line of its own ${UNLED}, and run a step only once they answer; do not try it first. If they were only talking about it, carry on.`;
}

// What held the steps, so the agent can tell the user.
function heldWhy(held: HoldReason): string {
  const step = STEP_NAME[held.step];
  return held.how === 'mentioned'
    ? `their message mentioned ${step} without asking for one`
    : `they put off ${step}`;
}

// Why a reply granted nothing, when the refused step is one its offer named;
// merging the version pull request is the release a merge offer covers.
function unreadFor(unread: UnreadOffer | null, step: HoldStep | 'commit'): string | null {
  if (unread === null) return null;
  const named =
    unread.steps.includes(step) || (step === 'release' && unread.steps.includes('merge'));
  return named ? unread.why : null;
}

export const ASKED_FOR: Record<Step | 'comment', string> = STEP_NAME;

// Why the user's latest message does not cover the step, the setting
// included when its files could not be read.
export function notAsked(
  step: Step | 'comment',
  ladder: InForce,
  held: Hold,
  offered: UnreadOffer | null = null,
): string {
  const what = ASKED_FOR[step];
  const unread = unreadFor(offered, step);
  const offer = unread === null ? '' : ` (${unread})`;
  const why =
    held !== null && holds(held, step)
      ? `the user held off (${heldWhy(held)}) and hasn't asked for ${what} since`
      : `the user's latest message doesn't ask for ${what}${offer}`;
  return ladder.unreadable === undefined
    ? why
    : `could not read ${ladder.unreadable}, so the gate stops before every step, and ${why}`;
}

function prRefusal(shown: string, ladder: InForce, held: Hold, unread: UnreadOffer | null): string {
  return `${notAsked('pr', ladder, held, unread)}, so nothing ran. To open one, ${askFor({ step: 'pr' }, shown)}`;
}

function submitRefusal(
  shown: string,
  ladder: InForce,
  held: Hold,
  unread: UnreadOffer | null,
): string {
  return `${notAsked('pr', ladder, held, unread)}, and \`gh stack submit\` also pushes every active branch of the stack with --force-with-lease, so nothing ran. To run it, ${askFor({ step: 'stack-submit' }, shown)}`;
}

// The branch oakum's version pull request comes from: merging it is the release.
export const VERSION_BRANCH = 'oakum/version-packages';

const CANNOT: Record<'elsewhere' | 'unnamed', string> = {
  elsewhere:
    'something outside the words the gate looks up picks where it merges (a `--repo` built at run time, `GH_REPO=`, `GIT_DIR=`, `env -C`, `--hostname`, a URL on another host), so the gate cannot tell a release from a merge',
  unnamed:
    'it does not name the pull request by number and repository, so the gate cannot tell a release from a merge',
};

// The merge states GitHub merges at once, which is all `--auto` waits for:
// required checks passed and nothing blocks (pr-watch reads ready the same).
const READY = new Set(['CLEAN', 'HAS_HOOKS', 'UNSTABLE']);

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
    remedy: 'Run the merge as its own command.',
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

// The pull requests the user named to merge now and once ready. One the gate
// cannot tell (`?`) names none.
function namedOf(granted: Grant): { now: string[]; ready: string[] } {
  return { now: knownOf(granted.mergeNamed), ready: knownOf(granted.readyNamed) };
}
const knownOf = (named: readonly string[]) => named.filter((n) => n !== NAMED_ELSEWHERE);

// A merge the user asked for whose lookup GitHub was too slow to answer is
// retried, not put back to them.
const SLOW =
  'GitHub did not answer in time. Run the same command again, and the gate checks it once GitHub answers; ask the user only if it fails the same way again.';
// Asking the user again would not help: the next yes meets the same failure.
const UNREAD =
  'Check that gh can reach GitHub (`gh auth status`), then run the same command again; tell the user if it still fails.';

const hostOf = (url: string) => /^https?:\/\/([^/]+)\//.exec(url)?.[1];
const pathOf = (url: string) => url.replace(/^https?:\/\/[^/]+\//, '');

async function homeOf(
  lookups: GhLookups,
): Promise<Omit<Target, 'number' | 'state' | 'mergeState'> | null> {
  const home = read(await lookups.repoUrl(), 'the current repository');
  if (home.asks !== undefined) return null;
  const here = home.out.trim().toLowerCase();
  const m = /^([^/]+)\/[^/]+$/.exec(pathOf(here));
  if (hostOf(here) === undefined || m === null) return null;
  return { repo: m[0], home: true, homeOwner: m[1] ?? '', github: hostOf(here) === 'github.com' };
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

// Whether a merge asked for once the pull request is ready may run now: why
// not, or why it may.
function readyNow(t: Target): { asks: string; closed?: true } | { ready: string } {
  // GitHub reports a merged pull request UNKNOWN for good.
  if (t.state !== 'OPEN') return { asks: `#${t.number} is ${t.state.toLowerCase()}`, closed: true };
  if (t.mergeState === 'UNKNOWN') {
    return {
      asks: `GitHub has not worked out yet whether #${t.number} can merge; try again shortly`,
    };
  }
  if (!READY.has(t.mergeState)) {
    return { asks: `GitHub reports #${t.number}'s merge state as ${t.mergeState}` };
  }
  return {
    ready: `GitHub reports #${t.number} ${t.mergeState}, which is all \`--auto\` waits for`,
  };
}

// Whether a merge that named no pull request reaches one the conversation
// pointed at: a number the messages or the answer named, or one from this
// repository headed by the current branch or oakum's version branch; a fork's
// branch can share either name. A lookup that fails says why.
async function pointedAt(
  lookups: GhLookups,
  lookup: readonly string[],
  target: Target,
  pointed: readonly string[],
): Promise<boolean | { asks: string; remedy: string | null }> {
  if (pointed.includes(target.number)) return true;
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

// Whether `t` is the version pull request a standing release covers: the one
// open when the user asked, or the first opened after the newest then. A read
// that fails covers nothing.
async function releaseMatches(
  lookups: GhLookups,
  lookup: readonly string[],
  t: Target,
  release: NonNullable<Standing['release']>,
): Promise<boolean> {
  const which = await mergeStep(lookups, lookup);
  if (!('step' in which) || which.step !== 'release') return false;
  if ('pr' in release) return t.number === release.pr;
  const listed = await lookups.versionPulls();
  if (listed.asks !== undefined) return false;
  const after = listed.out
    .split(/\s+/)
    .map((x) => Number.parseInt(x, 10))
    .filter((n) => Number.isInteger(n) && n > release.after);
  return after.length > 0 && t.number === String(Math.min(...after));
}

// Why the default branch is not done yet ("when main is done") and whether a
// retry may clear it, or null when every check on its head commit succeeded.
async function mainNotDone(lookups: GhLookups): Promise<{ asks: string; retry: boolean } | null> {
  const r = read(await lookups.mainChecks(), "the default branch's checks");
  if (r.asks !== undefined) return { asks: r.asks, retry: false };
  const [branch = '', state = ''] = r.out.split(' ');
  const on = `the checks on \`${branch}\``;
  if (state === 'SUCCESS') return null;
  if (state === 'PENDING' || state === 'EXPECTED') {
    return { asks: `${on} have not finished`, retry: true };
  }
  if (state === 'FAILURE' || state === 'ERROR') return { asks: `${on} failed`, retry: false };
  if (state === 'NONE') {
    return {
      asks: `\`${branch}\` reports no checks, so the gate cannot tell it is done`,
      retry: false,
    };
  }
  return { asks: `looking up ${on} printed \`${r.out}\``, retry: false };
}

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
): Promise<{ step: 'merge' | 'release' } | { asks: string }> {
  const pr = await lookups.pullRequest(lookup, MERGED);
  if ('asks' in pr) return { asks: pr.asks };
  return { step: !pr.cross && pr.branch === VERSION_BRANCH ? 'release' : 'merge' };
}

// Why a push the ladder lets through asks anyway, or null: one to the
// default branch, or one whose branch the gate cannot tell.
async function pushAsks(lookups: GhLookups, ref: PushRef): Promise<string | null> {
  const t = await branchOf(lookups, ref);
  if ('asks' in t) return t.asks;
  return askingReason([t.ref], t.defaults);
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
    return { change: { why: ref.asks, fix: WRITE_OUT } };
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
  held: Hold,
  unread: UnreadOffer | null,
  thread: Threads = null,
  then: string | null = null,
): string {
  const asksAnyway = always === null ? '' : ` This asks whatever the setting: ${always}.`;
  const unreviewed =
    kind === 'push' ? ' It writes to GitHub directly, so no review covers it.' : '';
  if (thread === 'reply') {
    return `${notAsked(kind, ladder, held, unread)}, so nothing ran. ${REPLY_TOOL} The command: ${shown}`;
  }
  const resolves = thread === 'resolve' ? ` ${RESOLVE_TOOL}` : '';
  const ask = kind === 'comment' ? askComment(shown) : askThem(GH_ASK[kind], shown);
  return `${notAsked(kind, ladder, held, unread)}, so nothing ran.${asksAnyway}${unreviewed}${resolves} ${then ?? `To go ahead, ${ask}`}`;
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

// A yes reads as consent only to the question the offer tool writes, so a fuller
// one ("Reply to and resolve the four review threads on #109?") grants nothing.
function askComment(shown: string): string {
  return `stop and end your reply with the question mcp__review-cycle__offer gives for step comment and the pull request, word for word and alone in its last paragraph, ${UNLED}, such as "${phraseOffer({ step: 'comment', pull: '116' })}", then end your turn; their answer decides. Put what the replies say above it, not in the question: a question that names the threads, how many, or resolving them is not read as asked. The command: ${shown}`;
}

// Commits and approvals are not kept as misses.
export type MissStep = 'push' | 'pr' | 'merge' | 'release' | 'comment';

// `notes` tell the agent what ran unchecked.
export type GhVerdict =
  | { deny: string; step?: MissStep }
  | { ran: Unasked[]; notes?: readonly string[]; used?: Used };

// The asks for once ready that a merge allowed here fulfils, so they end.
export type Used = { ready: readonly string[]; release: boolean };

// Asks for once ready that outlast their message, covering no merge now.
// `release` is the version pull request open when asked, or the first after.
// `main` lists the asks that also wait on the default branch: numbers, and
// RELEASE_ASK for the version pull request.
export type Standing = Readonly<{
  ready: readonly string[];
  release: { pr: string } | { after: number } | null;
  main: readonly string[];
}>;

export const RELEASE_ASK = 'release';
export const NO_STANDING: Standing = Object.freeze({ ready: [], release: null, main: [] });

export const standsFor = (s: Pick<Standing, 'ready' | 'release'>): boolean =>
  s.ready.length > 0 || s.release !== null;

// What the GitHub writes in a call may run, or the refusal of the first one
// that may not. A comment is off the ladder: it needs the user's request. A
// requested pull request lets no push through GitHub's API, which no review
// covers.
export async function judgeGh(
  shown: string,
  actions: readonly GhAction[],
  consent: GhConsent,
  given: GhLookups,
): Promise<GhVerdict> {
  const { grant: asked, held, unread, pointed, standing } = consent;
  const lookups = pullRequestOnce(given);
  const ran: Unasked[] = [];
  const notes: string[] = [];
  const used = { ready: [] as string[], release: false };
  if (actions.length === 0) return { ran };
  const ladder = await lookups.ladder();
  const refuse = (
    kind: GhKind,
    always: string | null,
    thread: Threads = null,
    then: string | null = null,
  ) => ({
    deny: ghRefusal(shown, kind, ladder, always, held, unread, thread, then),
    ...(kind !== 'approve' && { step: kind }),
  });
  // A stack merge is judged as the merges it expands to, in its place, each
  // under the grant that covered the stack.
  const queue: { action: GhAction; granted?: Grant }[] = actions.map((action) => ({ action }));
  for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
    const { action } = item;
    const granted = item.granted ?? asked;
    const may = permitted(granted, ladder, held);
    switch (action.kind) {
      case 'pr': {
        if (!may.pr) return { deny: prRefusal(shown, ladder, held, unread), step: 'pr' };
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
        // A top-level comment beside a thread action still needs the offer question.
        if (!granted.comment) return refuse('comment', null, threadsOf(actions));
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
        if (
          named.length > 0 &&
          !settingLets('release', ladder, held) &&
          (tag === null || !named.includes(tag))
        ) {
          const asked = named.map((v) => `\`${v}\``).join(', ');
          const which = tag === null ? 'a release the gate cannot name' : `\`${tag}\``;
          const ask =
            tag === null
              ? askThem(GH_ASK.release, shown)
              : askFor({ step: 'release', versions: [tag] }, shown);
          return {
            deny: `the user asked to release ${asked}, and this releases ${which}, so nothing ran. To go ahead, ${ask}`,
            step: 'release',
          };
        }
        if (!granted.release && may.release) ran.push({ step: 'release', ladder });
        break;
      }
      case 'push': {
        const { ref } = action;
        const needed = 'asks' in ref && ref.force ? 'bare' : 'push';
        if (covers(granted, needed)) {
          const c = await coveredAsks(lookups, ref, granted.pushNamed, needed);
          if (c === null) break;
          if ('note' in c) {
            notes.push(c.note);
            break;
          }
          return { deny: coveredRefusal(c, shown) };
        }
        const outcome = await pushOutcome(needed, may.push, () => pushAsks(lookups, ref));
        if (outcome.kind === 'unasked' && may.push) ran.push({ step: 'push', ladder });
        if (outcome.kind !== 'refused') break;
        if (outcome.missing === 'bare') {
          const tag = 'asks' in ref ? ref.tag : undefined;
          const sample: Offer =
            tag === undefined
              ? { step: 'force-push-bare', branch: 'fix/x' }
              : { step: 'force-push-tag', tag };
          return {
            deny: `a forced ref update overwrites whatever the ${tag === undefined ? 'branch' : 'tag'} holds, with no lease, and the user's latest message doesn't ask for a bare force, so nothing ran. If they want one, ${askThem(sample, shown)}`,
            step: 'push',
          };
        }
        // Asked as the push asks once covered, so a yes is not refused again.
        const c = await coveredAsks(lookups, ref, [], needed);
        const then = c === null || 'note' in c ? null : refusedTail(c, shown, outcome.always);
        return refuse('push', outcome.always, null, then);
      }
      case 'merge': {
        if (action.admin) {
          return {
            deny: `--admin merges past branch protection, which the gate never lets an agent do, so nothing ran. Give the user the command to run themselves, and say why it needs --admin. The command: ${shown}`,
          };
        }
        // Named pull requests bind by the repository and number GitHub
        // resolves (namesTarget), whatever the setting. One the gate cannot
        // tell (`?`) binds `--auto` to none.
        const { now: nowNamed, ready: readyNamed } = namedOf(granted);
        // An unnamed merge now never covers one named for once ready ("merge
        // it, and merge 62 once CI passes").
        const nowAny = granted.merge && nowNamed.length === 0;
        const readyAny =
          granted.autoMerge &&
          (action.auto ? readyNamed.length === 0 : granted.readyNamed.length === 0);
        let covers = { now: nowAny, ready: readyAny };
        let target: Target | null = null;
        // A bare merge reaches this branch's pull request, but not beside
        // `gh pr checkout 62`, so an unlookable one must name a pointed number.
        const unlookable = 'cannot' in action.lookup ? action.lookup : null;
        const bare =
          !('cannot' in action.lookup) &&
          (action.lookup[0] === undefined || action.lookup[0] === '--repo');
        const besidePointed =
          unlookable !== null &&
          unlookable.cannot !== 'elsewhere' &&
          unlookable.selector !== undefined &&
          pointed.includes(unlookable.selector);
        const unnamedMay = nowAny || readyAny;
        const free =
          (bare || besidePointed) &&
          ((nowAny && readyNamed.length === 0) || (readyAny && action.auto));
        // An unnamed merge of one nothing pointed at, or whose lookup failed,
        // is judged as if unasked, so it is never stricter than the setting;
        // a refusal there still names the failure (`lost`).
        const settingMay = unnamedMay && settingLets('merge', ladder, held);
        let unasked = false;
        let lost: string | null = null;
        // "release when the PR is ready" covers oakum's version pull request
        // once ready, and the release that merging it is.
        let readyRelease = false;
        // The standing ask that covers the merge, when one does.
        let byStanding: string | null = null;
        const isAsked = granted.merge || granted.autoMerge || granted.readyRelease;
        if ((isAsked || standsFor(standing)) && !free) {
          const t = await targetOf(lookups, action.lookup);
          if ('asks' in t) {
            const named = [...nowNamed, ...readyNamed].map((n) => shownNamed(n)).join(', ');
            const remedy =
              t.remedy === null
                ? `To go ahead, ${askThem(GH_ASK.merge, shown)}`
                : `${t.remedy} The command: ${shown}`;
            lost =
              'unread' in t
                ? `GitHub could not be read (${t.asks}), so the gate cannot tell which pull request this merges or rule out oakum's version pull request, and nothing ran. ${remedy}`
                : `the user asked to merge ${named || 'a pull request'}, and the gate cannot tell whether this is it: ${t.asks}, so nothing ran. ${remedy}`;
            // It may be one they named, and one merged now on readiness alone
            // waits on GitHub whatever the setting.
            unasked = settingMay && named === '' && (nowAny || (readyAny && action.auto));
            if (!unasked) return { deny: lost };
            covers = { now: false, ready: false };
          } else if (
            !t.home &&
            [nowNamed, readyNamed, standing.ready].every((l) => namedIn(l, t) === undefined)
          ) {
            return {
              deny: `it merges #${t.number} in ${t.repo}, not this repository, and the user has not named it with its repository, so nothing ran. To go ahead, ${askMerge(t, shown)}`,
            };
          } else {
            const nowHere = namedIn(nowNamed, t);
            const readyHere = namedIn(readyNamed, t);
            const unnamedHere = nowHere === undefined && readyHere === undefined;
            unasked = settingMay && unnamedHere;
            // A merge naming no pull request covers one the conversation pointed at.
            const pointing =
              t.home && unnamedMay && unnamedHere && !('cannot' in action.lookup)
                ? await pointedAt(lookups, action.lookup, t, pointed)
                : false;
            if (typeof pointing === 'object') {
              const remedy =
                pointing.remedy === null
                  ? `To go ahead, ${askMerge(t, shown)}`
                  : `${pointing.remedy} The command: ${shown}`;
              lost = `the user named no pull request, and the gate cannot tell whether the conversation pointed at #${t.number}: ${pointing.asks}, so nothing ran. ${remedy}`;
              if (!unasked) return { deny: lost };
            }
            const isPointed = pointing === true;
            target = t;
            covers = {
              now:
                granted.merge &&
                (nowAny ? isPointed && readyHere === undefined : nowHere !== undefined),
              ready: granted.autoMerge && (readyAny ? isPointed : readyHere !== undefined),
            };
            const lookable = !('cannot' in action.lookup) && t.home ? action.lookup : null;
            if (granted.readyRelease && !covers.now && lookable !== null) {
              const which = await mergeStep(lookups, lookable);
              readyRelease = 'step' in which && which.step === 'release';
              if (readyRelease) covers = { ...covers, ready: true };
            }
            // Any merge allowed of a pull request a standing ask names ends that
            // ask, now or once ready; it covers only once ready.
            const standingRelease =
              standing.release !== null &&
              lookable !== null &&
              (await releaseMatches(lookups, lookable, t, standing.release));
            const standingNamed = namedIn(standing.ready, t);
            const standingHere = standingNamed !== undefined || standingRelease;
            if (standingHere && !covers.now && !covers.ready) {
              covers = { ...covers, ready: true };
              byStanding = standingRelease ? RELEASE_ASK : (standingNamed ?? t.number);
              readyRelease ||= standingRelease;
            }
            if (standingNamed !== undefined) used.ready.push(standingNamed);
            else if (covers.ready && !covers.now && readyHere !== undefined) {
              used.ready.push(readyHere);
            }
            if (standingRelease || (readyRelease && !covers.now)) used.release = true;
          }
        }
        // A pull request both named and bound as the release keeps either's condition.
        const mainAsked =
          byStanding === null
            ? granted.readyMain
            : standing.main.includes(byStanding) ||
              (target !== null && namedIn(standing.main, target) !== undefined);
        if (mainAsked && covers.ready && !covers.now) {
          const main = await mainNotDone(lookups);
          if (main !== null) {
            const next = main.retry
              ? 'Run the same command again once they pass; there is nothing to ask the user.'
              : 'Tell the user, and merge nothing until they say.';
            return {
              deny: `the user asked to merge once the default branch is done, and ${main.asks}, so nothing ran. ${next} The command: ${shown}`,
            };
          }
        }
        // A merge now of one asked for once ready runs only when it already is.
        if (target !== null && covers.ready && !covers.now && !action.auto) {
          const now = readyNow(target);
          if ('asks' in now && now.closed) {
            return {
              deny: `the user asked to merge only once the pull request is ready, and ${now.asks}, so nothing ran; \`--auto\` cannot merge it either. Tell the user. The command: ${shown}`,
            };
          }
          // `--auto` on oakum's version pull request is a release too.
          const releases = granted.release || readyRelease || settingLets('release', ladder, held);
          if ('asks' in now && !releases && !('cannot' in action.lookup)) {
            const which = await mergeStep(lookups, action.lookup);
            if ('step' in which && which.step === 'release') return refuse('release', null);
          }
          if ('asks' in now) {
            return {
              deny: `the user asked to merge only once the pull request is ready, and ${now.asks}, so nothing ran. Run \`gh pr merge ${target.number} --auto${target.home ? '' : ` --repo ${target.repo}`}\`, which leaves the waiting to GitHub, or ${askMerge(target, shown)}`,
            };
          }
          ran.push({ step: 'merge', ladder, ready: now.ready });
        }
        let known: Awaited<ReturnType<typeof mergeStep>> | null = null;
        if (target !== null && !covers.now && !covers.ready && !unasked) {
          const named = [...nowNamed, ...readyNamed].map((n) => shownNamed(n)).join(', ');
          const wanted = named
            ? `the user asked to merge ${named}`
            : unnamedMay
              ? `the user named no pull request, and neither they nor the answer they replied to named #${target.number}, nor is it this branch's or the version pull request`
              : granted.readyRelease
                ? "the user asked to merge only oakum's version pull request, once it is ready"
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
        const asked = {
          ...granted,
          merge: covers.now || covers.ready,
          release: anyRelease || readyRelease,
        };
        const mayHere = permitted(asked, ladder, held);
        // A release asks its own question, so only a covered merge with a
        // release grant skips the lookup that tells a merge from a release.
        const covered =
          granted.mergeNamed.length === 0 ||
          (target !== null && namedIn(nowNamed, target) !== undefined);
        if (covers.now && covered && anyRelease) break;
        // Allowed either way, a merge needs no lookup to run, except one run
        // now on readiness alone: a release there is noted. One that runs
        // unasked is looked up only so its note names the step it is.
        const readyOnly = target !== null && covers.ready && !covers.now && !action.auto;
        if (mayHere.merge && mayHere.release && !readyOnly) {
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
            deny: `other steps in the same command can change which pull request the merge reaches, so the gate cannot tell a release from a merge, and nothing ran. Run the merge as its own command. The command: ${shown}`,
          };
        } else which = { asks: CANNOT[lookup.cannot] };
        const refused = 'asks' in which || !mayHere[which.step];
        if (refused && lost !== null) return { deny: lost };
        if ('asks' in which && mayHere.merge) {
          return {
            deny: `the merge may be a release, which the user has not allowed: ${which.asks}. Nothing ran. To merge it, ${askThem({ step: 'merge-release', pull: '62' }, shown)}`,
            step: 'release',
          };
        }
        if ('asks' in which) return refuse('merge', which.asks);
        const step = which.step;
        const pull =
          target !== null
            ? target.home
              ? target.number
              : `${target.repo}#${target.number}`
            : 'cannot' in lookup
              ? undefined
              : lookup
                  .map((x) => /^(?:\d+|https:\/\/\S+\/pull\/(\d+)\/?)$/.exec(x))
                  .map((m) => m?.[1] ?? m?.[0])
                  .find((n) => n !== undefined);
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
            step: 'release',
          };
        }
        if (!mayHere[step]) return refuse(step, null);
        if (!asked[step] && mayHere[step]) ran.push({ step, ladder });
        break;
      }
      case 'stack': {
        if (action.step === 'submit' || action.step === 'link') {
          // Asked for both at once unless the push runs on the setting alone,
          // so one answer covers the command: a push asked for in this message
          // does not last to the answer.
          if (!may.pr && action.step === 'submit') {
            const isPushSet = settingLets('push', ladder, held);
            const bound = !isPushSet
              ? null
              : 'unread' in action.where
                ? { asks: action.where.unread }
                : await lookups.stackLease(action.step, action.where.remote);
            if (bound === null || 'asks' in bound) {
              return { deny: submitRefusal(shown, ladder, held, unread), step: 'pr' };
            }
          }
          if (!may.pr) return { deny: prRefusal(shown, ladder, held, unread), step: 'pr' };
          if (!granted.pr && may.pr) ran.push({ step: 'pr', ladder });
        }
        // `link` pushes plainly, asking first for a branch the user must name;
        // the rest lease every active branch.
        if (action.step === 'link') {
          if ('unread' in action.where) {
            return {
              deny: `\`gh stack link\` pushes the branches it names, and ${action.where.unread}, so the gate cannot tell whether one is the default branch, and nothing ran. Run it on its own, from this repository, with at most one \`--remote\`. The command: ${shown}`,
            };
          }
          const branches = action.branches ?? [];
          if (branches.length > 0) {
            const { remote } = action.where;
            // The default branch gh reads is this repository's, not a named remote's.
            const r =
              remote === null
                ? read(await lookups.defaultBranch(null), 'the default branch')
                : {
                    asks: `it pushes to \`${remote}\`, whose default branch the gate does not read`,
                  };
            const defaults = new Map(r.asks === undefined ? [['', { branch: r.out }]] : []);
            const refs = branches.map((b) => ({ flag: ' ', to: `refs/heads/${b}`, url: '' }));
            const u = unnamedTarget(refs, defaults, granted.pushNamed, 'push');
            if (u !== null) {
              return {
                deny: `\`gh stack link\` pushes the branches it names, and ${u.why}, so nothing ran. ${unnamedTail(u, shown)}`,
                ...(!may.push && { step: 'push' as const }),
              };
            }
            if (!may.push) return refuse('push', null);
            // As for `git push`: a push the setting let through asks when its
            // target is unchecked; one the user asked for runs with a note.
            if (r.asks !== undefined && !covers(granted, 'push')) {
              return refuse('push', `the default branch could not be read (${r.asks})`);
            }
            const seen = await lookups.branchesUnreviewed(
              remote,
              branches,
              r.asks === undefined ? r.out : null,
            );
            if ('deny' in seen)
              return { deny: `\`gh stack link\`: ${seen.deny} The command: ${shown}` };
            if (seen.note !== null) notes.push(seen.note);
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
        // A sync's rebased trees do not exist yet, so nothing can be checked.
        if (action.step === 'sync') {
          return {
            deny: `\`gh stack sync\` rebases the stack and pushes it in one step, so the gate cannot check that a reviewer saw what it publishes, and nothing ran. Run \`gh stack rebase\`, review the result, then \`gh stack push\`. The command: ${shown}`,
          };
        }
        if ('unread' in action.where) {
          return {
            deny: `\`gh stack ${action.step}\` pushes the stack, and ${action.where.unread}, so the gate cannot check that a reviewer saw what it publishes, and nothing ran. Run it on its own, with at most one \`--remote\`. The command: ${shown}`,
          };
        }
        const seen = await lookups.stackUnreviewed(action.where.remote);
        if ('deny' in seen)
          return { deny: `\`gh stack ${action.step}\`: ${seen.deny} The command: ${shown}` };
        if (seen.note !== null) notes.push(seen.note);
        if (covers(granted, 'lease')) break;
        const ask = askFor({ step: 'stack-push' }, shown);
        if (!may.push) {
          return {
            deny: `\`gh stack ${action.step}\` pushes every active branch of the stack with --force-with-lease, and the user's latest message doesn't ask for a forced push, so nothing ran. If they want it, ${ask}`,
            step: 'push',
          };
        }
        // A push request covers gh-stack's own leased push while it can only
        // overwrite what this agent pushed.
        const bound = await lookups.stackLease(action.step, action.where.remote);
        if ('asks' in bound) {
          return {
            deny: `\`gh stack ${action.step}\` pushes every active branch of the stack with --force-with-lease. A push request covers that only while each branch is where this agent last pushed it, and ${bound.asks}, so nothing ran. If they want it, ${ask}`,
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
            deny: `\`gh stack merge\` merges a pull request and every unmerged one below it, and the gate cannot tell which: ${set.asks}, so nothing ran. ${remedy} The command: ${shown}`,
          };
        }
        const listed = set.prs.map((n) => `#${n}`).join(', ');
        // "merge the stack", "merge stack 4" or "merge up to #3" names every
        // layer it merges, each still judged as its own merge.
        const top = set.prs.at(-1);
        const { now, ready } = namedOf(granted);
        // A layer named with this repository ("merge o/r#2") needs this repository read.
        const here = [...now, ...ready, ...granted.mergeStack].some((n) => n.includes('#'))
          ? await homeOf(lookups)
          : null;
        const isLayer = (named: string, n: number | undefined) =>
          n !== undefined &&
          (here === null
            ? named === String(n)
            : namesTarget(named, { ...here, number: String(n) }));
        const stacked = granted.mergeStack.some(
          (t) =>
            t === 'stack' ||
            (set.stack && typeof action.target === 'number' && t === `stack:${action.target}`) ||
            (t.startsWith('upto:') && isLayer(t.slice('upto:'.length), top)),
        );
        const layerGrant = stacked
          ? { ...granted, merge: true, mergeNamed: set.prs.map(String) }
          : granted;
        // One "merge it" names one pull request; a stack merge of several
        // needs each named, now or once ready, unless the setting merges
        // without asking.
        const named = [...now, ...ready];
        const ladderMerges = settingLets('merge', ladder, held);
        const [bottom, ...above] = set.prs.map(String);
        if (
          !stacked &&
          bottom !== undefined &&
          above.length > 0 &&
          !ladderMerges &&
          !set.prs.every((n) => named.some((e) => isLayer(e, n)))
        ) {
          return {
            deny: `\`gh stack merge\` merges ${listed} together, and the user's latest message doesn't name them all, so nothing ran. To merge them, ${askFor({ step: 'merge', pulls: [bottom, ...above] }, shown)}`,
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
  const done = used.release || used.ready.length > 0 ? { used } : {};
  return notes.length === 0 ? { ran, ...done } : { ran, notes, ...done };
}

// What judgeGh weighs besides the call.
export type GhConsent = Readonly<{
  grant: Grant;
  held: Hold;
  unread: UnreadOffer | null;
  // The pull request numbers the conversation pointed a merge at.
  pointed: readonly string[];
  standing: Standing;
}>;
