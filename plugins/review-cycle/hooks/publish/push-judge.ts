// Whether a git push may run, and the refusal when it may not. What it needs
// from git comes through a `Git` runner and the setting through `ladderOf`,
// which bash.ts passes in.

import { messageOf, type Git } from '../base/git';
import { pushTargets } from '../base/push-targets';
import { remoteIdentity } from '../base/repo-url';
import { runTimeWords, type PushSpec } from '../base/shell/git-args';
import { anonymized, layerOf, parseCatalog, remoteOf, type LeaseIo } from '../base/shell/stack';
import { covers, coversPr, type Grant } from './consent';
import { isCore, notAsked, permitted, type InForce, type Unasked as LadderUnasked } from './ladder';
import { askThem, askUser, isBranchName, isRemoteName } from './offers';
import { allows, prUpdateOf, type PrReads, type PrUpdatesInForce } from './pr-updates';
import {
  askingReason,
  coveredRefusal,
  neededFor,
  pushOutcome,
  refusedTail,
  unasked,
  unnamedTarget,
  type Blocker,
  type Needed,
  type Needs,
} from './push-verdict';

// A push a requested pull request needs (`forPr`) runs unasked, not noted;
// one `prUpdates` let through names the pull request it updates.
export type Unasked = LadderUnasked & {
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

const DELETES = 'it deletes a remote branch';

// Why a push asks whatever the setting, or null. Off the ladder: a push that
// changes a remote's default branch, pushes a tag, deletes or force-updates a
// ref, and one the gate cannot see the targets of. Git itself names the refs
// a push updates, with its own push config applied, through a dry run.
// `core`: every branch or tag goes, unless its dry run shows a delete or a force.
async function alwaysAsks(
  git: Git,
  top: string,
  spec: PushSpec,
  core: boolean,
): Promise<string | null> {
  if (spec.deletes) return DELETES;
  if (spec.every && !core) return 'it pushes every branch';
  if (spec.tags && !core) return 'it pushes tags';
  if (spec.argv === null) return runTimeWords(spec).why;
  if (spec.after !== null) {
    return `\`git ${spec.after}\` runs before it in the same command, which can change where it goes (run that step on its own first, and the push is judged after it)`;
  }
  const targets = await pushTargets(git, top, spec.argv);
  if (targets.failed !== null) {
    return `a dry run of it, which shows what it would push, failed (${targets.failed})`;
  }
  return askingReason(targets.refs, targets.defaults, core);
}

// No answer covers a push whose targets a step before it can change.
async function pushNeeds(
  git: Git,
  top: string,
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
    const { why, fix } = runTimeWords(spec);
    return { change: { why: `${why}, which hides where it goes`, fix } };
  }
  const t = await pushTargets(git, top, spec.argv);
  const u = unnamedTarget(t.refs, t.defaults, named, neededFor(spec), true);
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
    why,
  };
}

export type PushVerdict = { deny: string } | { ran: Unasked | null; note?: string };

// What the push may run, or why not: a grant covers it, or a plain push the
// ladder or a requested pull request lets through, unless it always asks.
// `shown` is the command as a refusal quotes it.
export async function judgePush(
  git: Git,
  ladderOf: () => Promise<InForce>,
  top: string,
  shown: string,
  spec: PushSpec,
  granted: Grant,
  prs?: PrUpdating,
): Promise<PushVerdict> {
  const ladder = await ladderOf();
  const core = isCore(ladder);
  // A plain push that neither deletes nor forces runs whatever was asked.
  if (core && neededFor(spec) === 'push' && (await alwaysAsks(git, top, spec, true)) === null) {
    return { ran: null };
  }
  const missing = unasked(spec, granted);
  if (missing === null) {
    const c = await pushNeeds(git, top, spec, granted.pushNamed);
    if (c === null) return { ran: null };
    if ('note' in c) return { ran: null, note: c.note };
    return { deny: coveredRefusal(c, shown) };
  }
  const forPr = coversPr(granted, 'open');
  const bySetting = forPr || permitted(granted, ladder).push;
  const update = missing === 'push' && !bySetting ? await prUpdateFor(git, top, spec, prs) : null;
  const byUpdate = update !== null && 'pull' in update;
  const outcome = await pushOutcome(missing, bySetting || byUpdate, () =>
    alwaysAsks(git, top, spec, core),
  );
  if (outcome.kind === 'covered') return { ran: null };
  if (outcome.kind === 'refused') {
    const unmet = update !== null && 'why' in update ? update : null;
    // Asked as the push asks once covered, so a yes is not refused again;
    // refused either way, a target git cannot read leaves the plain question.
    let unchecked: string | null = null;
    const needs = await pushNeeds(git, top, spec, []).catch((error: unknown) => {
      unchecked = messageOf(error);
      return null;
    });
    if (needs !== null && 'note' in needs) unchecked = needs.why ?? needs.note;
    const after = needs === null || 'note' in needs ? null : needs;
    return {
      deny: pushRefusal(
        shown,
        outcome.missing,
        granted,
        ladder,
        outcome.always,
        unmet,
        after,
        unchecked,
        await namedRef(git, top, spec),
      ),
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

type Named = { branch: string; deletes: boolean; remote?: string };

// The one branch a push writes, with the remote git sends it to, so the grant
// an offer makes fits the same push. A push of several refs, or one an offer
// cannot name, gets none: a grant covers a whole push, and one offer would not.
async function namedRef(git: Git, top: string, spec: PushSpec): Promise<Named | null> {
  if (spec.argv === null || spec.after !== null) return null;
  const t = await pushTargets(git, top, spec.argv).catch(() => null);
  const [ref, ...rest] = t?.refs ?? [];
  if (ref === undefined || rest.length > 0 || !ref.to.startsWith('refs/heads/')) return null;
  const branch = ref.to.slice('refs/heads/'.length);
  const remote = await remoteAt(git, top, ref.url);
  if (!isBranchName(branch) || remote === undefined) return null;
  // An offer without a remote means origin.
  return { branch, deletes: ref.flag === '-', ...(remote !== 'origin' && { remote }) };
}

// The remote that pushes to `url`, compared as a grant compares them. A grant
// fits by URL alone, so a URL two remotes share takes origin, or the first named.
async function remoteAt(git: Git, top: string, url: string): Promise<string | undefined> {
  const to = remoteIdentity(url);
  const names = await git(['git', 'remote'], { cwd: top }).catch(() => null);
  let found: string | undefined;
  for (const name of (names?.stdout ?? '').split('\n').filter((n) => isRemoteName(n))) {
    const r = await git(['git', 'remote', 'get-url', '--push', '--all', name], { cwd: top }).catch(
      () => null,
    );
    const urls = (r?.stdout ?? '').split('\n').filter((u) => u.trim() !== '');
    if (!urls.some((u) => remoteIdentity(anonymized(u.trim())) === to)) continue;
    if (name === 'origin') return name;
    found ??= name;
  }
  return found;
}

// The gate does not ask: the agent ends its reply on the question the refusal
// hands it, and the user's answer grants through act_on. `always` is why this
// push asks whatever the setting, when it does.
function pushRefusal(
  shown: string,
  missing: Needed,
  granted: Grant,
  ladder: InForce,
  always: string | null,
  unmet: { why: string } | null = null,
  needs: Blocker | null = null,
  unchecked: string | null = null,
  named: Named | null = null,
): string {
  const blind =
    unchecked === null
      ? ''
      : ` The gate could not check whether it reaches the default branch or a tag (${unchecked}).`;
  const update =
    unmet === null
      ? ''
      : ` The prUpdates setting lets a push to the user's own open pull request run, but not this one: ${unmet.why}.`;
  // Only a delete's grant fits a deleted branch, and it fits nothing else.
  const ask = (step: 'force-push-bare' | 'force-push' | 'delete' | 'push') =>
    named === null || named.deletes !== (step === 'delete')
      ? askThem({ step, branch: 'fix/x' }, shown)
      : askUser(
          [
            {
              step,
              branch: named.branch,
              ...(named.remote !== undefined && { remote: named.remote }),
            },
          ],
          shown,
        );
  // A force to a default branch or a tag is granted for each ref it names.
  const forced = (step: 'force-push-bare' | 'force-push') =>
    needs !== null && 'unnamed' in needs && needs.unnamed.offers !== null
      ? askUser(needs.unnamed.offers, shown)
      : ask(step);
  // Nothing grants it, so the user is not asked, a force or a delete included.
  const isUnanswerable =
    needs !== null && ('change' in needs || needs.unnamed.offers === null) ? needs : null;
  if (missing !== 'push' && isUnanswerable !== null) {
    return `the user has not asked for a force push, so nothing ran.${blind} ${refusedTail(isUnanswerable, shown, always)}`;
  }
  switch (missing) {
    case 'bare': {
      const leaseToo = covers(granted, 'lease') ? '' : ', which also needs their request';
      return `a bare --force (or a \`+refspec\`) overwrites whatever the remote holds, and the user has not asked for a bare force, so nothing ran.${blind} Use ${LEASE} instead${leaseToo}; if they want a bare --force, ${forced('force-push-bare')}`;
    }
    case 'lease': {
      return `the user has not asked for a force push, so nothing ran.${blind} To force-push, ${forced('force-push')}`;
    }
    case 'push': {
      const asksAnyway = always === null ? '' : ` This push asks whatever the setting: ${always}.`;
      const refused = `${notAsked('push', ladder)}, so nothing ran.${asksAnyway}`;
      if (isUnanswerable !== null) {
        return `${refused} ${refusedTail(isUnanswerable, shown, always)}`;
      }
      if (always === DELETES) {
        return `${refused} A merge the user asked for also covers \`gh pr merge --delete-branch\`. To delete it, ${ask('delete')}`;
      }
      const verb =
        named?.deletes === true ? `To delete it, ${ask('delete')}` : `To push, ${ask('push')}`;
      const how = needs === null ? verb : refusedTail(needs, shown, always);
      return `${refused}${update} ${how}`;
    }
    default: {
      const unhandled: never = missing;
      throw new Error(`no refusal for the push level ${String(unhandled)}`);
    }
  }
}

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
