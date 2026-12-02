// What a yes to an offered question grants, and how grants combine. exact.ts
// reads a yes into one.

// How far a yes lets a push go; each level covers those before it.
const PUSH_LEVELS = ['none', 'push', 'lease', 'bare'] as const;
export type PushLevel = (typeof PUSH_LEVELS)[number];
export const pushRank = (level: PushLevel): number => PUSH_LEVELS.indexOf(level);

// The steps a question or message names, lowest first.
export const NAMED_STEPS = ['push', 'pr', 'merge', 'approve', 'release', 'comment'] as const;
export type NamedStep = (typeof NAMED_STEPS)[number];

// What the question the user said yes to grants. `push` is only the push it
// named: the push a pull request needs is judged by the gate, which still asks
// before a tag or default-branch push it would carry. `pushNamed` holds where
// the push goes: a branch, or a tag as `tag:<name>`. `comment` is a reply on a
// pull request. `mergeNamed` holds the pull requests a merge question named,
// as a number or `<repo>#<n>`. `mergeStack` holds the gh-stack merges a
// question named, which cover `gh stack merge` alone: `stack` for the whole
// stack, `upto:<n>` for the layers up to pull request <n>. `releaseNamed`
// holds the versions a release question named, empty for one that named none.
export type Grant = Readonly<{
  push: PushLevel;
  pushNamed: readonly string[];
  pr: boolean;
  merge: boolean;
  mergeNamed: readonly string[];
  mergeStack: readonly string[];
  approve: boolean;
  release: boolean;
  releaseNamed: readonly string[];
  comment: boolean;
}>;

export const NO_GRANT: Grant = Object.freeze({
  push: 'none',
  pushNamed: [],
  pr: false,
  merge: false,
  mergeNamed: [],
  mergeStack: [],
  approve: false,
  release: false,
  releaseNamed: [],
  comment: false,
});

const isFlag = (v: unknown): v is boolean => typeof v === 'boolean';
export const isStrings = (v: unknown): v is readonly string[] =>
  Array.isArray(v) && v.every((s) => typeof s === 'string');

// One check per field, typed against Grant, so a field added there fails to
// compile until it is checked here.
const GRANT_CHECKS: { readonly [K in keyof Grant]-?: (v: unknown) => v is Grant[K] } = {
  push: (v): v is PushLevel => (PUSH_LEVELS as readonly unknown[]).includes(v),
  pushNamed: isStrings,
  pr: isFlag,
  merge: isFlag,
  mergeNamed: isStrings,
  mergeStack: isStrings,
  approve: isFlag,
  release: isFlag,
  releaseNamed: isStrings,
  comment: isFlag,
};

// A grant taken back from a reload's record, field by field.
export function isGrant(x: unknown): x is Grant {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return false;
  const g = x as Record<string, unknown>;
  return Object.entries(GRANT_CHECKS).every(([k, ok]) => ok(g[k]));
}

// Compared by rank, so a level added between two others keeps its meaning.
export function covers(grant: Grant, level: PushLevel): boolean {
  return pushRank(grant.push) >= pushRank(level);
}

// A merge or release with nothing named covers any, so adding a named one must
// not narrow it.
export function combine(a: Grant, b: Grant): Grant {
  const open = (g: Grant) => g.merge && g.mergeNamed.length === 0;
  const anyRelease = (g: Grant) => g.release && g.releaseNamed.length === 0;
  return Object.freeze({
    push: pushRank(b.push) > pushRank(a.push) ? b.push : a.push,
    pushNamed: [...new Set([...a.pushNamed, ...b.pushNamed])],
    pr: a.pr || b.pr,
    merge: a.merge || b.merge,
    mergeNamed: open(a) || open(b) ? [] : [...a.mergeNamed, ...b.mergeNamed],
    mergeStack: [...new Set([...a.mergeStack, ...b.mergeStack])],
    approve: a.approve || b.approve,
    release: a.release || b.release,
    releaseNamed:
      anyRelease(a) || anyRelease(b) ? [] : [...new Set([...a.releaseNamed, ...b.releaseNamed])],
    comment: a.comment || b.comment,
  });
}

// Why a yes granted nothing, and the steps the answer before it named, for
// their refusals to say.
export type UnreadOffer = Readonly<{ why: string; steps: readonly (NamedStep | 'commit')[] }>;

export const EPIC_NAME = String.raw`[a-z][a-z0-9-]*-[a-z0-9]+(?:\.\d+)*`;
export const EPIC_ID = new RegExp(`^${EPIC_NAME}$`, 'i');

// What a message keeps of its consent, which /clear and switching the gate off drop.
export const UNGRANTED = { grant: NO_GRANT } as const;
