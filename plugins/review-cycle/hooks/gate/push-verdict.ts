// Whether the user's request covers a push the gate is judging. Pure.

import type { PushSpec } from '../base/shell/git-args';
import { covers, type Grant, type PushLevel } from '../consent/consent';
import { pushQuestion, UNLED, type PushTarget } from '../consent/offers';

export type Needed = Exclude<PushLevel, 'none'>;

// A bare force needs a bare-force request, a lease a force request, and any
// other push a push request.
export function neededFor(spec: PushSpec): Needed {
  return spec.force === 'none' ? 'push' : spec.force;
}

// One remote ref a `git push --dry-run --porcelain` would update: its flag
// (` ` fast-forward, `+` forced, `-` deleted, `*` new, `!` rejected, `=` up
// to date), the local source and full destination refs, the remote's URL, and
// the destination's tip before the push, abbreviated, when it has one.
export type DryRunRef = { flag: string; from?: string; to: string; url: string; old?: string };

export function parseDryRun(stdout: string): DryRunRef[] {
  const refs: DryRunRef[] = [];
  let url = '';
  for (const line of stdout.split('\n')) {
    if (line.startsWith('To ')) {
      url = line.slice(3).trim();
      continue;
    }
    const m = /^(.)\t([^\t]*)\t(.*)$/.exec(line);
    if (!m) continue;
    const [, flag = '', refspec = '', summary = ''] = m;
    const colon = refspec.indexOf(':');
    const ref: DryRunRef = {
      flag,
      from: refspec.slice(0, colon),
      to: refspec.slice(colon + 1),
      url,
    };
    const old = /^([0-9a-f]+)\.\.\.?[0-9a-f]+/.exec(summary)?.[1];
    refs.push(old === undefined ? ref : { ...ref, old });
  }
  return refs;
}

// A remote's default branch, or why it could not be read. `opened`: the
// remote's own copy opts in to `pushToDefaultBranch`; `optIn`: why it was unread.
export type DefaultBranch =
  | { branch: string; opened?: boolean; optIn?: string }
  | { unreadable: string };

const optInNote = (head: { optIn?: string }) =>
  head.optIn === undefined ? '' : ` (${head.optIn})`;

// Why a push asks whatever the setting, from the refs git says it updates and
// each remote's default branch. An up-to-date ref still counts: a commit in
// the same command lands before the push but after the dry run.
export function askingReason(
  refs: readonly DryRunRef[],
  defaults: ReadonlyMap<string, DefaultBranch>,
): string | null {
  // A quiet push prints no ref lines, so none read is not none pushed.
  if (refs.length === 0) return 'its dry run named no ref it would update';
  for (const { flag, to, url } of refs) {
    const name = to.replace(/^refs\/(heads|tags)\//, '');
    if (flag === '-') return `it deletes \`${name}\``;
    if (flag === '+') return `it force-updates \`${name}\``;
    if (to.startsWith('refs/tags/')) return `it pushes the tag \`${name}\``;
    const head = defaults.get(url) ?? { unreadable: 'not read' };
    if ('unreadable' in head) {
      return `the default branch of ${url} could not be read (${head.unreadable})`;
    }
    if (to === `refs/heads/${head.branch}` && head.opened !== true) {
      return `it pushes to \`${head.branch}\`, the default branch${optInNote(head)}`;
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

// Why a push the user asked for still asks, and the offer whose yes covers it;
// none for deleting the default branch or a tag, which no answer covers.
export type Unnamed = { why: string; offer: null } | { why: string; offer: string; tag?: string };

// A rejected or up-to-date ref lands nothing. An unreadable default branch is
// taken to be `main` or `master`. The offer names every ref that asks, named
// or not, at the push's force level, so one yes covers the push.
export function unnamedTarget(
  refs: readonly DryRunRef[],
  defaults: ReadonlyMap<string, DefaultBranch>,
  named: readonly string[],
  level: Needed,
): Unnamed | null {
  const asking: PushTarget[] = [];
  const whys: string[] = [];
  let tag: string | undefined;
  for (const { flag, to, url } of refs) {
    if (flag === '!' || flag === '=') continue;
    if (to.startsWith('refs/tags/')) {
      const name = to.slice('refs/tags/'.length);
      // Naming a tag asks for it to be pushed, never deleted.
      if (flag === '-') return { why: `it deletes the tag \`${name}\``, offer: null };
      asking.push({ tag: name });
      if (namesTag(named, name)) continue;
      // With push.followTags set, git sends an annotated tag along with what was named.
      const along = named.some((n) => n.startsWith('tag:'))
        ? ' (git may be sending it along with the one named: --no-follow-tags pushes only what the command names)'
        : '';
      whys.push(`it pushes the tag \`${name}\`, which the request did not name${along}`);
      tag ??= name;
      continue;
    }
    const branch = to.replace(/^refs\/heads\//, '');
    const head = defaults.get(url);
    const isDefault =
      head === undefined || 'unreadable' in head
        ? /^(?:main|master)$/.test(branch)
        : branch === head.branch;
    if (!isDefault) continue;
    if (flag === '-') return { why: `it deletes \`${branch}\`, the default branch`, offer: null };
    // A force still asks, opted in or not.
    const opened = head !== undefined && 'branch' in head && head.opened === true;
    if (opened && level === 'push' && flag !== '+') continue;
    asking.push({ branch });
    if (!named.includes(branch.toLowerCase())) {
      const note = head !== undefined && 'branch' in head ? optInNote(head) : '';
      whys.push(
        `it pushes to \`${branch}\`, the default branch, which the request did not name${note}`,
      );
    }
  }
  const [first, ...rest] = asking;
  if (whys.length === 0 || first === undefined) return null;
  return {
    why: whys.join(', and '),
    offer: pushQuestion([first, ...rest], level),
    ...(tag !== undefined && { tag }),
  };
}

// exact.ts `offered` reads a question only as the answer's whole last
// paragraph, so a yes to it grants nothing when it shares a line.
export function offerThem(question: string, shown: string): string {
  return `stop and end your reply with this question alone in its last paragraph, without quotation marks, ${UNLED}, then end your turn; their answer decides. The question: ${question} The command: ${shown}`;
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

const HAND_OVER = 'Give them the command to run themselves, and say why it is needed.';

export function unnamedTail({ offer }: Unnamed, shown: string): string {
  if (offer !== null) return `To push there, ${offerThem(offer, shown)}`;
  return `The gate never does that for the user. ${HAND_OVER} The command: ${shown}`;
}

// The refusal of a push the user asked for that still needs something.
export function coveredRefusal(b: Blocker, shown: string): string {
  const asked = "the user's latest message asks for a push, but";
  if ('change' in b) return `${asked} ${b.change.why}, so nothing ran. ${b.change.fix}`;
  return `${asked} ${b.unnamed.why}, so nothing ran. ${unnamedTail(b.unnamed, shown)}`;
}

// How a push refused for want of a request asks: as it asks once covered, so
// a yes is not refused again. `always`, the reason the refusal already gave,
// is not repeated.
export function refusedTail(b: Blocker, shown: string, always: string | null): string {
  if ('change' in b) {
    const { why, fix } = b.change;
    return `No answer lets it run as written${why === always ? '' : `: ${why}`}. ${fix}`;
  }
  const { why, offer } = b.unnamed;
  if (offer === null) {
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
