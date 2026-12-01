// Whether a git push may run, and the refusal when it may not. What it needs
// from git comes through a `Git` runner and the setting through `ladderOf`,
// which bash.ts passes in.

import { covers, type Grant, type UnreadOffer } from '../consent/consent';
import { holds, type Hold } from '../consent/hold';
import { forceTagQuestion } from '../consent/offers';
import { allows, prUpdateOf, type PrReads, type PrUpdatesInForce } from '../consent/pr-updates';
import type { PushSpec } from '../shell/git-args';
import { anonymized, layerOf, parseCatalog, remoteOf, type LeaseIo } from '../shell/stack';
import {
  askThem,
  notAsked,
  permitted,
  type InForce,
  type Unasked as GhUnasked,
} from './gh-verdict';
import { firstLine, type Git } from './git';
import {
  askingReason,
  coveredRefusal,
  neededFor,
  parseDryRun,
  pushOutcome,
  refusedTail,
  unasked,
  unnamedTarget,
  type Blocker,
  type DefaultBranch,
  type DryRunRef,
  type Needed,
  type Needs,
} from './push-verdict';

// A push a requested pull request needs (`forPr`) runs unasked, not noted;
// one `prUpdates` let through names the pull request it updates.
export type Unasked = GhUnasked & {
  forPr?: true;
  prUpdate?: {
    pull: number;
    branches: string[];
    setting: PrUpdatesInForce['prUpdates'];
    source: PrUpdatesInForce['source'];
  };
};

// The `prUpdates` setting and the GitHub reads it needs.
export type PrUpdating = { setting: () => Promise<PrUpdatesInForce>; reads: PrReads };

export const LEASE = '`--force-with-lease --force-if-includes`';

// The user's hold, the offer their reply did not read, and the command as the
// refusal quotes it; read again at each use, since a message can arrive while
// git answers.
export type PushConsent = () => Readonly<{ held: Hold; unread: UnreadOffer | null; shown: string }>;

// Git's own credential prompt fails instead of waiting, so the push asks.
const NO_PROMPT = { GIT_TERMINAL_PROMPT: '0' };
// Also after the push's options, to beat a -q or --verify; the leading
// --dry-run is the one no option value can swallow. Measured on git 2.56.
// A submodule push runs that submodule's hooks, which --no-verify misses.
const DRY_RUN = [
  '--dry-run',
  '--porcelain',
  '--no-verify',
  '--no-quiet',
  '--recurse-submodules=no',
];

const DELETES = 'it deletes a remote branch';

// Why a push asks whatever the setting, or null. Off the ladder: a push that
// changes a remote's default branch, pushes a tag, deletes or force-updates a
// ref, and one the gate cannot see the targets of. Git itself names the refs
// a push updates, with its own push config applied, through a dry run.
async function alwaysAsks(git: Git, top: string, spec: PushSpec): Promise<string | null> {
  if (spec.deletes) return DELETES;
  if (spec.every) return 'it pushes every branch';
  if (spec.tags) return 'it pushes tags';
  if (spec.argv === null) return 'its remote or branch is built at run time';
  if (spec.after !== null) {
    return `\`git ${spec.after}\` runs before it in the same command, which can change where it goes (run that step on its own first, and the push is judged after it)`;
  }
  const targets = await pushTargets(git, top, spec.argv);
  if (targets.failed !== null) {
    return `a dry run of it, which shows what it would push, failed (${targets.failed})`;
  }
  return askingReason(targets.refs, targets.defaults);
}

export type PushTargets = {
  refs: DryRunRef[];
  defaults: Map<string, DefaultBranch>;
  failed: string | null;
};

// What `ls-remote --symref` leaves when it answers with no HEAD: an empty
// remote does (measured on git 2.56.1, CPL-530).
export const NO_DEFAULT_BRANCH = 'no default branch named';

// One dry run per push judged, shared by every check that reads its targets.
const targetsRead = new WeakMap<object, Promise<PushTargets>>();

export function pushTargets(
  git: Git,
  top: string,
  argv: NonNullable<PushSpec['argv']>,
): Promise<PushTargets> {
  const known = targetsRead.get(argv);
  if (known !== undefined) return known;
  const read = readPushTargets(git, top, argv);
  targetsRead.set(argv, read);
  return read;
}

// The refs a push updates, from a dry run with git's own push config applied,
// and the default branch of each remote it goes to. A dry run that fails
// still lists the refs it would update: one ref rejected does not stop the rest.
async function readPushTargets(
  git: Git,
  top: string,
  argv: NonNullable<PushSpec['argv']>,
): Promise<PushTargets> {
  const { config, args, end } = argv;
  const probe = ['--dry-run', ...args.slice(0, end), ...DRY_RUN, ...args.slice(end)];
  const dry = await git(['git', ...config, 'push', ...probe], { cwd: top, env: NO_PROMPT });
  const failed = dry.exitCode === 0 ? null : firstLine(dry.stderr) || `exit ${dry.exitCode}`;
  const refs = parseDryRun(dry.stdout);
  const defaults = new Map<string, DefaultBranch>();
  for (const url of new Set(refs.map((r) => r.url))) {
    const head = await git(['git', 'ls-remote', '--symref', url, 'HEAD'], {
      cwd: top,
      env: NO_PROMPT,
    });
    const branch = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(head.stdout)?.[1];
    if (head.exitCode === 0 && branch !== undefined) defaults.set(url, { branch });
    else defaults.set(url, { unreadable: firstLine(head.stderr) || NO_DEFAULT_BRANCH });
  }
  return { refs, defaults, failed };
}

// No answer covers a push whose targets a step before it can change.
async function pushNeeds(
  git: Git,
  top: string,
  commits: boolean,
  spec: PushSpec,
  named: readonly string[],
): Promise<Needs | null> {
  if (spec.after !== null) {
    const why = `\`git ${spec.after}\` runs before it in the same command, which can change where it goes`;
    return {
      change: { why, fix: 'Run that step on its own first, and the push is judged after it.' },
    };
  }
  if (spec.argv === null) {
    const why = 'its remote or branch is built at run time, which hides where it goes';
    return { change: { why, fix: 'Write the remote and branch out.' } };
  }
  const t = await pushTargets(git, top, spec.argv);
  // Exit 1 is a detached HEAD; any other failure leaves the branch unknown.
  const branch = commits ? await git(['git', 'symbolic-ref', '-q', 'HEAD'], { cwd: top }) : null;
  const moved =
    branch === null
      ? null
      : branch.exitCode === 0
        ? branch.stdout.trim()
        : branch.exitCode === 1
          ? 'HEAD'
          : '*';
  const u = unnamedTarget(t.refs, t.defaults, named, moved);
  if (u !== null) return { unnamed: u };
  const unread = [...t.defaults].filter(([, head]) => 'unreadable' in head);
  const why =
    t.refs.length === 0
      ? t.failed === null
        ? 'its dry run named no ref it would update'
        : `a dry run of it failed (${t.failed})`
      : unread.length > 0
        ? `the default branch of ${unread[0]?.[0]} could not be read, so only \`main\` and \`master\` were checked`
        : null;
  if (why === null) return null;
  return {
    note: `review-cycle ran the push the user asked for without fully checking where it goes: ${why}. If it may have reached the default branch or a tag they did not name, tell them.`,
  };
}

export type PushVerdict = { deny: string; step?: 'push' } | { ran: Unasked | null; note?: string };

// What the push may run, or why not: a grant covers it, or a plain push the
// ladder or a requested pull request lets through, unless it always asks.
export async function judgePush(
  git: Git,
  ladderOf: () => Promise<InForce>,
  top: string,
  consent: PushConsent,
  commits: boolean,
  spec: PushSpec,
  granted: Grant,
  prs?: PrUpdating,
): Promise<PushVerdict> {
  const missing = unasked(spec, granted);
  if (missing === null) {
    const c = await pushNeeds(git, top, commits, spec, granted.pushNamed);
    if (c === null) return { ran: null };
    if ('note' in c) return { ran: null, note: c.note };
    // The plain tag question's yes would drop the bare force already granted.
    const tag = 'unnamed' in c ? c.unnamed.tag : undefined;
    const asked =
      tag !== undefined && 'unnamed' in c && neededFor(spec) === 'bare'
        ? { unnamed: { ...c.unnamed, offer: forceTagQuestion(tag) } }
        : c;
    return { deny: coveredRefusal(asked, consent().shown, aloneOf(commits)) };
  }
  const ladder = await ladderOf();
  const forPr = granted.pr && !holds(consent().held, 'push');
  const bySetting = forPr || permitted(granted, ladder, consent().held).push;
  const update =
    missing === 'push' && !bySetting && !holds(consent().held, 'push')
      ? await prUpdateFor(git, top, spec, prs)
      : null;
  const byUpdate = update !== null && 'pull' in update;
  const outcome = await pushOutcome(missing, bySetting || byUpdate, () =>
    alwaysAsks(git, top, spec),
  );
  if (outcome.kind === 'covered') return { ran: null };
  if (outcome.kind === 'refused') {
    const unmet = update !== null && 'why' in update ? update : null;
    // Asked as the push asks once covered, so a yes is not refused again;
    // refused either way, a target git cannot read leaves the plain question.
    const needs =
      outcome.missing === 'push' || outcome.missing === 'bare'
        ? await pushNeeds(git, top, commits, spec, []).catch(() => null)
        : null;
    const after = needs === null || 'note' in needs ? null : needs;
    return {
      deny: pushRefusal(
        consent,
        commits,
        outcome.missing,
        granted,
        ladder,
        outcome.always,
        unmet,
        after,
      ),
      step: 'push',
    };
  }
  if (byUpdate && !bySetting) {
    return {
      ran: {
        step: 'push',
        ladder,
        prUpdate: {
          pull: update.pull,
          branches: update.branches,
          setting: update.setting,
          source: update.source,
        },
      },
    };
  }
  if (!bySetting) return { ran: null };
  return { ran: forPr ? { step: 'push', ladder, forPr: true } : { step: 'push', ladder } };
}

type Update =
  | {
      pull: number;
      branches: string[];
      setting: PrUpdatesInForce['prUpdates'];
      source: PrUpdatesInForce['source'];
    }
  | { why: string; source: PrUpdatesInForce['source'] };

// Whether `prUpdates` lets this push through, or why not; null when the
// setting asks, so a refusal names it only when it was on.
async function prUpdateFor(
  git: Git,
  top: string,
  spec: PushSpec,
  prs: PrUpdating | undefined,
): Promise<Update | null> {
  if (prs === undefined) return null;
  const { prUpdates, source } = await prs.setting();
  if (!allows(prUpdates, 'push fixes')) return null;
  if (spec.argv === null || spec.after !== null) {
    return { why: 'the gate cannot tell which branch it updates', source };
  }
  const targets = await pushTargets(git, top, spec.argv);
  if (targets.failed !== null) return { why: `a dry run of it failed (${targets.failed})`, source };
  const update = await prUpdateOf(targets.refs, prs.reads);
  return 'why' in update ? { ...update, source } : { ...update, setting: prUpdates, source };
}

// The gate does not ask: the agent asks in its reply, so the user can answer
// with anything at all. Their next message grants through the consent reader.
// `always` is why this push asks whatever the setting, when it does.
function pushRefusal(
  consent: PushConsent,
  commits: boolean,
  missing: Needed,
  granted: Grant,
  ladder: InForce,
  always: string | null,
  unmet: { why: string } | null = null,
  needs: Blocker | null = null,
): string {
  const { held, unread, shown } = consent();
  const alone = aloneOf(commits);
  const update =
    unmet === null
      ? ''
      : ` The prUpdates setting lets a push to the user's own open pull request run, but not this one: ${unmet.why}.`;
  const ask = (step: 'force-push-bare' | 'force-push' | 'delete' | 'push') =>
    askThem({ step, branch: 'fix/x' }, shown);
  switch (missing) {
    case 'bare': {
      const leaseToo = covers(granted, 'lease') ? '' : ', which also needs their request';
      // A forced tag is asked for in one question: the force and the tag
      // asked apart each drop the other's grant.
      const tag = needs !== null && 'unnamed' in needs ? needs.unnamed.tag : undefined;
      const how =
        tag === undefined
          ? ask('force-push-bare')
          : askThem({ step: 'force-push-tag', tag }, shown);
      return `a bare --force (or a \`+refspec\`) overwrites whatever the remote holds, and the user's latest message doesn't ask for a bare force, so nothing ran.${alone} Use ${LEASE} instead${leaseToo}; if they want a bare --force, ${how}`;
    }
    case 'lease': {
      return `the user's latest message doesn't ask for a force push, so nothing ran.${alone} To force-push, ${ask('force-push')}`;
    }
    case 'push': {
      const asksAnyway = always === null ? '' : ` This push asks whatever the setting: ${always}.`;
      const refused = `${notAsked('push', ladder, held, unread)}, so nothing ran.${asksAnyway}`;
      // No answer covers it, so no question is asked, a delete's included.
      if (needs !== null && ('change' in needs || needs.unnamed.offer === null)) {
        return `${refused}${alone} ${refusedTail(needs, shown, always)}`;
      }
      if (always === DELETES) {
        return `${refused}${alone} A merge the user asked for also covers \`gh pr merge --delete-branch\`. To delete it, ${ask('delete')}`;
      }
      const how = needs === null ? `To push, ${ask('push')}` : refusedTail(needs, shown, always);
      return `${refused}${update}${alone} ${how}`;
    }
    default: {
      const unhandled: never = missing;
      throw new Error(`no refusal for the push level ${String(unhandled)}`);
    }
  }
}

const aloneOf = (commits: boolean) =>
  commits ? ' To commit without pushing, run the commit on its own.' : '';

// The unmerged stack layer a `git push` updates, when this clone tracks a
// gh-stack stack. A catalog or dry run it cannot read leaves the push to the
// other checks: this steers to `gh stack push`, and guards nothing they miss.
export async function stackLayerPushed(
  git: Git,
  top: string,
  spec: PushSpec,
  io: Pick<LeaseIo, 'catalog' | 'config' | 'remotes' | 'urls'>,
): Promise<string | null> {
  if (spec.argv === null) return null;
  const text = await io.catalog();
  const stacks = typeof text === 'string' ? parseCatalog(text) : null;
  if (stacks === null || stacks.length === 0) return null;
  const { refs } = await pushTargets(git, top, spec.argv);
  // A deleted ref, or one pushed to a remote other than the one gh-stack
  // pushes the layer to, leaves the stack's record as it was.
  for (const r of refs) {
    if (r.flag === '-' || !r.to.startsWith('refs/heads/')) continue;
    const layer = layerOf(stacks, [r.to.slice('refs/heads/'.length)]);
    if (layer === null) continue;
    const remote = await remoteOf(layer, io);
    if (typeof remote !== 'string') continue;
    const urls = await io.urls(remote);
    if ('asks' in urls) continue;
    if (urls.push.split('\n').some((u) => anonymized(u.trim()) === r.url)) return layer;
  }
  return null;
}
