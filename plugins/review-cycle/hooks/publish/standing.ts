// A grant act_on gave, which stands across messages until each target it
// names has run, the user takes it back, or the session ends. Pure.

import type { GhAction, PushRef, Unlookable } from '../base/github';
import { remoteIdentity, repoOf } from '../base/repo-url';
import { coversPr, isGrant, isStrings, NO_GRANT, type Grant, type PrStep } from './consent';
import { OFFER_STEPS, type OfferStep } from './offers';

// `refs`: the only refs a push it grants may update (act-on.ts refsFor);
// `targets`: what it names, a pull request as `<n>` or `<owner/name>#<n>`;
// `record`: its entry's name in the consent record; `message`: the message
// count it was granted at; `held`: a stop word since, until a grant covering
// it releases it; `commented`: its top-level comment posted, so it covers
// replies on review threads alone; `pushed`: a ship's stack push ran, so it
// covers the rest of the ship alone.
export type StandingGrant = Readonly<{
  id: string;
  record: string;
  step: OfferStep;
  grant: Grant;
  refs: readonly string[];
  targets: readonly string[];
  quote: string;
  at: number;
  message: number;
  held: boolean;
  commented?: true;
  pushed?: true;
  // The remote a push, delete or tag grant's question named.
  remote?: string;
}>;

// A ref a git push updates, whether it deletes it, and the URL it goes to,
// as git's dry run names it.
export type PushedRef = Readonly<{ ref: string; deletes: boolean; url?: string }>;

// What a command did: the refs a git push updates, or the GitHub steps a gh
// command or tool call takes. `here` is this repository as `owner/name`, when
// known, so `--repo owner/name` names the same pull request as none.
// `resolved` holds what GitHub said a lookup (joined by spaces) names, as
// `owner/name#n`, for a merge or review its words name by branch.
// `remotes`: each grant remote's push URLs as git prints them after `To`, or
// why they could not be read.
export type Use =
  | { git: readonly PushedRef[]; remotes?: RemoteUrls }
  | {
      gh: readonly GhAction[];
      here?: string | null;
      resolved?: ReadonlyMap<string, string>;
      remotes?: RemoteUrls;
    };

export type RemoteUrls = ReadonlyMap<string, readonly string[] | { asks: string }>;

const STACK_PUSHES: ReadonlySet<OfferStep> = new Set(['stack-push', 'stack-submit']);

const deleting = (s: StandingGrant): boolean => s.step === 'delete';

// Whether pushFits can match the write: one whose words show no branch or
// tag fits no grant, so asking the user for one cannot let it run.
export const grantable = (ref: PushRef): boolean =>
  !('asks' in ref) || ref.branch !== undefined || ref.tag !== undefined;

type Where = {
  here?: string | null;
  resolved?: ReadonlyMap<string, string>;
  remotes?: RemoteUrls;
};

const urlsOf = (s: StandingGrant, remotes: RemoteUrls | undefined): readonly string[] => {
  const urls = remotes?.get(s.remote ?? 'origin');
  return urls === undefined || 'asks' in urls ? [] : urls;
};

// A git push fits a grant only where the grant's remote pushes. A ref with no
// URL is one the gate did not judge, checked by its branch alone.
function toRemote(s: StandingGrant, r: PushedRef, remotes: RemoteUrls | undefined): boolean {
  if (r.url === undefined) return true;
  const to = remoteIdentity(r.url);
  return urlsOf(s, remotes).some((u) => remoteIdentity(u) === to);
}

const ownerName = (r: string): string => r.toLowerCase().split('/').slice(-2).join('/');

// A GitHub write fits a grant only in the repository the grant's remote pushes
// to: the one it names, or `here` for gh's `{owner}/{repo}`. Owner and name are
// compared without the host, which an SSH host alias renames.
function inGrantRepo(s: StandingGrant, repo: string | null | undefined, where: Where): boolean {
  const target = repo ?? where.here;
  if (typeof target !== 'string') return false;
  return urlsOf(s, where.remotes).some((u) => {
    const r = repoOf(u);
    return r !== null && ownerName(r) === ownerName(target);
  });
}

function pushFits(s: StandingGrant, ref: PushRef, where: Where): boolean {
  if (s.grant.push === 'none') return false;
  if ('branch' in ref && typeof ref.branch === 'string') {
    const repo = 'repo' in ref ? ref.repo : null;
    return (
      !deleting(s) && s.refs.includes(`refs/heads/${ref.branch}`) && inGrantRepo(s, repo, where)
    );
  }
  if ('asks' in ref && ref.branch !== undefined) {
    return (
      ref.branch.deletes === deleting(s) &&
      s.refs.includes(`refs/heads/${ref.branch.name}`) &&
      inGrantRepo(s, ref.branch.repo, where)
    );
  }
  if ('asks' in ref && ref.tag !== undefined) {
    return (
      (ref.deletes === true) === deleting(s) &&
      s.refs.includes(`refs/tags/${ref.tag}`) &&
      inGrantRepo(s, ref.tagRepo, where)
    );
  }
  return false;
}

// Whether an approve or a comment names a pull request the grant names, both
// read against this repository, so `o/r#446` in o/r is `446`.
const onTarget = (
  s: StandingGrant,
  lookup: readonly string[] | Unlookable | undefined,
  { here, resolved }: Where,
): boolean => {
  const pull = lookup === undefined ? null : mergedPull(lookup, here, resolved);
  return pull !== null && s.targets.some((t) => pullKey(t, here) === pull);
};

// A stack submit that names its new layers: ship pushes the stack, opens each
// layer's pull request, then submits, all on the one grant, spent by the submit.
const layered = (s: StandingGrant): boolean => s.step === 'stack-submit' && s.targets.length > 0;

export const shipHasPushed = (grants: readonly StandingGrant[]): boolean =>
  grants.some((s) => layered(s) && s.pushed === true && !s.held);

// The layers the standing ships' grants cover, or null for none.
export function shipLayers(grants: readonly StandingGrant[]): readonly string[] | null {
  const layers = grants.filter((s) => layered(s) && !s.held).flatMap((s) => s.targets);
  return layers.length > 0 ? layers : null;
}

function actionFits(s: StandingGrant, a: GhAction, where: Where): boolean {
  const g = s.grant;
  switch (a.kind) {
    case 'pr': {
      if (layered(s)) return a.head !== undefined && s.targets.includes(a.head);
      // A yes to submit the stack opens its pull requests through gh stack submit.
      if (s.step === 'stack-submit') return false;
      return coversPr(g, a.does ?? 'open');
    }
    // Merging the version pull request is a release, so a release grant is judged for it.
    case 'merge': {
      return g.merge || g.release;
    }
    // The gate binds a stack merge to the layers a merge grant names.
    case 'stack-merge': {
      return g.mergeStack.length > 0 || g.merge;
    }
    case 'approve': {
      return g.approve && onTarget(s, a.lookup, where);
    }
    // A grant to comment never covers taking back what someone wrote.
    case 'comment': {
      if (a.moderates === true || (a.thread === undefined && s.commented === true)) return false;
      return g.comment && onTarget(s, a.lookup, where);
    }
    case 'release': {
      return g.release;
    }
    // With the Review gate off, a write past every review is judged as a push.
    case 'push':
    case 'unreviewed': {
      return pushFits(s, a.ref, where);
    }
    // `gh stack link` opens pull requests too, so a grant of one is judged for
    // it; a ship's grant covers its one push and its submit alone.
    case 'stack': {
      if (layered(s)) return a.step === 'submit' || (a.step === 'push' && s.pushed !== true);
      return STACK_PUSHES.has(s.step) || (a.step === 'link' && coversPr(g, 'open'));
    }
    case 'unread': {
      return false;
    }
  }
}

// Whether a standing grant is one to judge the command by: a push only to the
// refs it names, a delete only by a delete grant and an update never by one,
// and GitHub steps of the kinds it grants. The gate's own judges still decide
// whether it covers them. A held grant fits nothing.
export function fits(s: StandingGrant, use: Use): boolean {
  if (s.held) return false;
  if ('git' in use) {
    if (use.git.length === 0) return false;
    // A pull request needs its branch pushed; the push judge still asks
    // before a default branch or a tag.
    if (s.grant.push === 'none') {
      return (
        coversPr(s.grant, 'open') &&
        use.git.every((r) => !r.deletes && r.ref.startsWith('refs/heads/'))
      );
    }
    return use.git.every(
      (r) => r.deletes === deleting(s) && s.refs.includes(r.ref) && toRemote(s, r, use.remotes),
    );
  }
  return (
    use.gh.length > 0 &&
    (layered(s) || !repeatsPrAction(use.gh)) &&
    use.gh.every((a) => actionFits(s, a, use))
  );
}

// A yes names one pull request for each action, so a grant runs none twice in
// a command; a ship's grant opens one for each layer it names.
export const repeatsPrAction = (gh: readonly GhAction[]): boolean => {
  const does = gh.flatMap((a) => (a.kind === 'pr' ? [a.does ?? 'open'] : []));
  return new Set(does).size !== does.length;
};

// Judged by each grant that fits, newest first, then by the setting alone;
// refused by all, the verdict is what the newest lacks. `grants` are as stored,
// oldest first; `by` is the grant that let it through.
export async function firstFit<V extends object>(
  grants: readonly StandingGrant[],
  use: Use,
  judge: (grant: Grant) => Promise<V>,
): Promise<{ verdict: V; by: StandingGrant | null }> {
  let lacks: V | null = null;
  for (const s of grants.filter((g) => fits(g, use)).toReversed()) {
    const mine = await judge(s.grant);
    if (!('deny' in mine)) return { verdict: mine, by: s };
    lacks ??= mine;
  }
  const verdict = await judge(NO_GRANT);
  return { verdict: 'deny' in verdict && lacks !== null ? lacks : verdict, by: null };
}

// A pull request as a grant names it: `<n>` for this repository, else
// `<owner/name>#<n>`, lower case.
export function pullKey(name: string, here: string | null | undefined): string {
  const at = name.lastIndexOf('#');
  if (at === -1) return String(Number(name));
  // `--repo` may name the host too: HOST/OWNER/NAME.
  const repo = name.slice(0, at).toLowerCase().split('/').slice(-2).join('/');
  const n = String(Number(name.slice(at + 1)));
  return repo === here?.toLowerCase() ? n : `${repo}#${n}`;
}

const URL_PULL = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/i;

// The pull request a step names, as pullKey writes it: from its words, else
// from what GitHub resolved them to; null when neither says.
export function mergedPull(
  lookup: readonly string[] | Unlookable,
  here: string | null | undefined,
  resolved?: ReadonlyMap<string, string>,
): string | null {
  if (!Array.isArray(lookup)) return null;
  const [selector = '', ...rest] = lookup as readonly string[];
  const url = URL_PULL.exec(selector);
  if (url) return pullKey(`${url[1]}#${url[2]}`, here);
  if (!/^\d+$/.test(selector)) {
    const found = resolved?.get(lookup.join(' '));
    return found === undefined ? null : pullKey(found, here);
  }
  const repo = rest[0] === '--repo' ? rest[1] : undefined;
  return pullKey(repo === undefined ? selector : `${repo}#${selector}`, here);
}

const without = (g: Grant, part: Partial<Grant>): Grant => Object.freeze({ ...g, ...part });
const NO_PUSH = { push: 'none', pushNamed: [] } as const;
const lessPr = (g: Grant, ran: PrStep): Grant => {
  const prDoes = g.prDoes.filter((d) => d !== ran);
  return without(g, { pr: prDoes.length > 0, prDoes });
};
const NO_RELEASE = { release: false, releaseNamed: [] } as const;

const refName = (ref: string): string =>
  ref.startsWith('refs/tags/')
    ? `tag:${ref.slice('refs/tags/'.length)}`
    : ref.slice('refs/heads/'.length).toLowerCase();

// The grant less the refs a push updated: its push goes once none it names is left.
function lessPushed(s: StandingGrant, refs: readonly string[]): StandingGrant {
  const left = s.refs.filter((r) => !refs.includes(r));
  const named = s.grant.pushNamed.filter((n) => !refs.some((r) => refName(r) === n));
  const grant =
    left.length === 0 || named.length === 0
      ? without(s.grant, NO_PUSH)
      : without(s.grant, { pushNamed: named });
  return { ...s, refs: left, grant };
}

// The grant less a merged pull request. `sole`: the merge was judged by this
// grant, so a merge whose words do not name its pull request merged its only one.
function lessMerged(
  s: StandingGrant,
  pull: string | null,
  at: string | null | undefined,
  sole: boolean,
): StandingGrant {
  const named = s.grant.mergeNamed;
  const gone =
    pull === null
      ? sole && named.length === 1
        ? named
        : []
      : named.filter((n) => pullKey(n, at) === pull);
  if (gone.length === 0) return s;
  const left = named.filter((n) => !gone.includes(n));
  if (left.length > 0) return { ...s, grant: without(s.grant, { mergeNamed: left }) };
  // A release no version names was the merge of its pull request.
  const released = s.grant.release && s.grant.releaseNamed.length === 0;
  return {
    ...s,
    grant: without(s.grant, { merge: false, mergeNamed: [], ...(released ? NO_RELEASE : {}) }),
  };
}

function lessReleased(s: StandingGrant, tag: string | null): StandingGrant {
  const named = s.grant.releaseNamed;
  const left = tag === null ? (named.length <= 1 ? [] : named) : named.filter((v) => v !== tag);
  if (left.length === named.length && named.length > 0) return s;
  return {
    ...s,
    grant: without(s.grant, left.length === 0 ? NO_RELEASE : { releaseNamed: left }),
  };
}

// What is left of a standing grant once a command it fits has run: each
// target that ran goes, and a step with none left goes. A reply on a review
// thread is several calls, so a grant stands through them. `judged`: this
// grant is the one that let the command through.
export function spent(s: StandingGrant, use: Use, judged = false): StandingGrant {
  if ('git' in use)
    return lessPushed(
      s,
      use.git.map((r) => r.ref),
    );
  let left = s;
  for (const a of use.gh) {
    const g = left.grant;
    switch (a.kind) {
      case 'pr': {
        if (!layered(s)) left = { ...left, grant: lessPr(g, a.does ?? 'open') };
        break;
      }
      case 'merge': {
        left = lessMerged(left, mergedPull(a.lookup, use.here, use.resolved), use.here, judged);
        break;
      }
      // The judge let it through only on every layer named, so all of them merged.
      case 'stack-merge': {
        const merged = judged && g.mergeStack.length === 0 ? { merge: false, mergeNamed: [] } : {};
        left = { ...left, grant: without(g, { mergeStack: [], ...merged }) };
        break;
      }
      case 'approve': {
        if (onTarget(left, a.lookup, use)) {
          left = { ...left, grant: without(g, { approve: false }) };
        }
        break;
      }
      case 'release': {
        left = lessReleased(left, a.tag);
        break;
      }
      case 'push':
      case 'unreviewed': {
        left = { ...left, grant: without(g, NO_PUSH) };
        break;
      }
      case 'stack': {
        if (layered(s) && a.step === 'push') {
          left = { ...left, pushed: true };
          break;
        }
        const pushed = without(g, NO_PUSH);
        left = { ...left, grant: a.step === 'push' ? pushed : lessPr(pushed, 'open') };
        break;
      }
      // A top-level comment posts once, and the grant still covers replies on
      // review threads, which are several calls.
      case 'comment': {
        const posts = a.thread === undefined && a.moderates !== true;
        if (posts && onTarget(left, a.lookup, use)) left = { ...left, commented: true };
        break;
      }
      case 'unread': {
        break;
      }
    }
  }
  return left;
}

// A grant with nothing left to run.
export const isSpent = (g: Grant): boolean =>
  (Object.keys(NO_GRANT) as (keyof Grant)[]).every((k) => {
    const v = g[k];
    return Array.isArray(v) ? v.length === 0 : v === NO_GRANT[k];
  });

// Whether a new grant releases a held one: the same step, naming every
// target and pull request action the held one names; a ship's grant releases
// only another ship's.
export const releases = (fresh: StandingGrant, held: StandingGrant): boolean =>
  fresh.step === held.step &&
  layered(fresh) === layered(held) &&
  held.targets.every((t) => fresh.targets.includes(t)) &&
  held.grant.prDoes.every((d) => fresh.grant.prDoes.includes(d));

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

export function isStandingGrant(x: unknown): x is StandingGrant {
  return (
    isRecord(x) &&
    typeof x.id === 'string' &&
    typeof x.record === 'string' &&
    (OFFER_STEPS as readonly unknown[]).includes(x.step) &&
    isGrant(x.grant) &&
    isStrings(x.refs) &&
    isStrings(x.targets) &&
    typeof x.quote === 'string' &&
    Number.isFinite(x.at) &&
    Number.isFinite(x.message) &&
    typeof x.held === 'boolean' &&
    (x.commented === undefined || x.commented === true) &&
    (x.pushed === undefined || x.pushed === true) &&
    (x.remote === undefined || typeof x.remote === 'string')
  );
}
