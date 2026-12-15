// Whether the user's request covers a push the gate is judging. Pure.

import type { DefaultBranch, DryRunRef } from '../base/push-targets';
import type { PushSpec } from '../base/shell/git-args';
import { covers, type Grant, type PushLevel } from './consent';
import { askUser, type Offer } from './offers';

export type Needed = Exclude<PushLevel, 'none'>;

// A bare force needs a bare-force request, a lease a force request, and any
// other push a push request.
export function neededFor(spec: PushSpec): Needed {
  return spec.force === 'none' ? 'push' : spec.force;
}

const optInNote = (head: { optIn?: string }) =>
  head.optIn === undefined ? '' : ` (${head.optIn})`;

// A ref the user must agree to by name; a yes to a question that names it does.
// Left out where the command is handed over, since no answer runs it there.
const byName = (answerable: boolean) =>
  answerable
    ? ', which needs the user to agree to it by name: a yes to a question naming it does'
    : '';

function defaultWhy(branch: string, head: DefaultBranch | undefined, answerable = true): string {
  const note = head !== undefined && 'branch' in head ? optInNote(head) : '';
  return `it pushes to \`${branch}\`, the default branch${byName(answerable)}${note}`;
}

// Why a push asks whatever the setting, from the refs git says it updates and
// each remote's default branch. An up-to-date ref still counts: a commit in
// the same command lands before the push but after the dry run.
// `core`: the Publish gate is off, so only a delete or a forced update asks.
export function askingReason(
  refs: readonly DryRunRef[],
  defaults: ReadonlyMap<string, DefaultBranch>,
  core = false,
): string | null {
  // A quiet push prints no ref lines, so none read is not none pushed.
  if (refs.length === 0) return 'its dry run named no ref it would update';
  for (const { flag, to, url } of refs) {
    const name = to.replace(/^refs\/(heads|tags)\//, '');
    if (flag === '-') return `it deletes \`${name}\``;
    if (flag === '+') return `it force-updates \`${name}\``;
    if (core) continue;
    if (to.startsWith('refs/tags/')) return `it pushes the tag \`${name}\``;
    const head = defaults.get(url) ?? { unreadable: 'not read' };
    if ('unreadable' in head) {
      return `the default branch of ${url} could not be read (${head.unreadable})`;
    }
    if (to === `refs/heads/${head.branch}` && head.opened !== true) {
      return defaultWhy(head.branch, head);
    }
  }
  return null;
}

const bare = (name: string) => name.toLowerCase().replace(/^v(?=\d)/, '');

// Whether a request names a tag: `tag:*` any, else `tag:<name>`, with or
// without a leading v ("push the v1 tag" names `1`).
export function namesTag(named: readonly string[], tag: string): boolean {
  return named.some(
    (n) => n === 'tag:*' || (n.startsWith('tag:') && bare(n.slice(4)) === bare(tag)),
  );
}

// Why a push the user asked for still asks, and the steps that grant it, one
// per ref; none for a delete of the default branch or a tag, which nothing grants.
export type Unnamed =
  | { why: string; offers: null }
  | { why: string; offers: readonly Offer[]; tag?: string };

type PushTarget = { branch: string } | { tag: string };

// act_on grants no leased force of a tag, only a bare one.
function offerFor(t: PushTarget, level: Needed): Offer {
  if ('tag' in t) return { step: level === 'push' ? 'push-tag' : 'force-push-tag', tag: t.tag };
  const step = level === 'push' ? 'push' : level === 'lease' ? 'force-push' : 'force-push-bare';
  return { step, branch: t.branch };
}

// A rejected or up-to-date ref lands nothing. An unreadable default branch is
// taken to be `main` or `master`. `every`: the steps name every ref it lands,
// as a git push's must, since one standing grant judges it whole; else only
// the refs that ask.
export function unnamedTarget(
  refs: readonly DryRunRef[],
  defaults: ReadonlyMap<string, DefaultBranch>,
  named: readonly string[],
  level: Needed,
  every = false,
  answerable = true,
): Unnamed | null {
  const landing: Offer[] = [];
  const asking: Offer[] = [];
  const whys: string[] = [];
  let tag: string | undefined;
  for (const { flag, to, url } of refs) {
    if (flag === '!' || flag === '=') continue;
    if (to.startsWith('refs/tags/')) {
      const name = to.slice('refs/tags/'.length);
      // Naming a tag asks for it to be pushed, never deleted.
      if (flag === '-') return { why: `it deletes the tag \`${name}\``, offers: null };
      landing.push(offerFor({ tag: name }, level));
      asking.push(offerFor({ tag: name }, level));
      if (namesTag(named, name)) continue;
      // With push.followTags set, git sends an annotated tag along with what was named.
      const along = named.some((n) => n.startsWith('tag:'))
        ? ' (git may be sending it along with the one named: --no-follow-tags pushes only what the command names)'
        : '';
      whys.push(`it pushes the tag \`${name}\`${byName(answerable)}${along}`);
      tag ??= name;
      continue;
    }
    const branch = to.replace(/^refs\/heads\//, '');
    const head = defaults.get(url);
    const isDefault =
      head === undefined || 'unreadable' in head
        ? /^(?:main|master)$/.test(branch)
        : branch === head.branch;
    if (flag === '-' && isDefault) {
      return { why: `it deletes \`${branch}\`, the default branch`, offers: null };
    }
    landing.push(flag === '-' ? { step: 'delete', branch } : offerFor({ branch }, level));
    if (!isDefault) continue;
    // A force still asks, opted in or not.
    const opened = head !== undefined && 'branch' in head && head.opened === true;
    if (opened && level === 'push' && flag !== '+') continue;
    asking.push(offerFor({ branch }, level));
    if (!named.includes(branch.toLowerCase())) whys.push(defaultWhy(branch, head, answerable));
  }
  if (whys.length === 0) return null;
  return {
    why: whys.join(', and '),
    offers: every ? landing : asking,
    ...(tag !== undefined && { tag }),
  };
}

// What a push still needs once the user's request covers it, on either path:
// a change to the command, since no answer covers it as written; their naming
// of the default branch or tag it pushes; or a note to the agent that its
// target went unchecked.
export type Needs =
  | { change: { why: string; fix: string } }
  | { unnamed: Unnamed }
  | { note: string; why?: string };
export type Blocker = Exclude<Needs, { note: string }>;

// What nothing grants the agent, the user runs: `! <command>` at the prompt.
const HAND_OVER =
  'Give them the command to run themselves (`!` before it at their prompt runs it), and say why it is needed.';
export const handOver = (shown: string): string =>
  `The gate never does that for the user. ${HAND_OVER} The command: ${shown}`;

export function unnamedTail({ offers }: Unnamed, shown: string): string {
  return offers === null ? handOver(shown) : `To push there, ${askUser(offers, shown)}`;
}

// The refusal of a push the user asked for that still needs something.
export function coveredRefusal(b: Blocker, shown: string): string {
  const asked = 'the user asked for a push, but';
  if ('change' in b) return `${asked} ${b.change.why}, so nothing ran. ${b.change.fix}`;
  return `${asked} ${b.unnamed.why}, so nothing ran. ${unnamedTail(b.unnamed, shown)}`;
}

// How a push refused for want of a request asks: as it asks once covered, so
// a grant is not refused again. `always`, the reason the refusal already gave,
// is not repeated.
export function refusedTail(b: Blocker, shown: string, always: string | null): string {
  if ('change' in b) {
    const { why, fix } = b.change;
    return `No answer lets it run as written${why === always ? '' : `: ${why}`}. ${fix}`;
  }
  const { why, offers } = b.unnamed;
  if (offers === null) {
    return `Even asked for, ${why}, and the gate never does that for the user. ${HAND_OVER} The command: ${shown}`;
  }
  return unnamedTail(b.unnamed, shown);
}

// The level the push needs and the grant falls short of; null when covered.
export function unasked(spec: PushSpec, grant: Grant): Needed | null {
  const needed = neededFor(spec);
  return covers(grant, needed) ? null : needed;
}

// What a push may do, git's or GitHub's: run when the grant covers it, run
// unasked when something lets a plain push through and nothing makes it ask,
// or be refused for the level it is missing. `alwaysAsks` runs only for a
// push something would let through.
export type PushOutcome =
  | { kind: 'covered' }
  | { kind: 'unasked' }
  | { kind: 'refused'; missing: 'push'; always: string | null }
  | { kind: 'refused'; missing: Exclude<Needed, 'push'>; always: null };

export async function pushOutcome(
  missing: Needed | null,
  letsThrough: boolean,
  alwaysAsks: () => Promise<string | null>,
): Promise<PushOutcome> {
  if (missing === null) return { kind: 'covered' };
  if (missing !== 'push') return { kind: 'refused', missing, always: null };
  const always = letsThrough ? await alwaysAsks() : null;
  if (letsThrough && always === null) return { kind: 'unasked' };
  return { kind: 'refused', missing, always };
}
