// What a grant act_on gives covers. act-on.ts builds one.

// How far a grant lets a push go; each level covers those before it.
const PUSH_LEVELS = ['none', 'push', 'lease', 'bare'] as const;
export type PushLevel = (typeof PUSH_LEVELS)[number];
export const pushRank = (level: PushLevel): number => PUSH_LEVELS.indexOf(level);

// What a pull request action does: `open` opens one from a branch.
export const PR_STEPS = ['open', 'ready', 'revert'] as const;
export type PrStep = (typeof PR_STEPS)[number];

// What a step the user asked for grants. `push` is only the push it
// named: the push a pull request needs is judged by the gate, which still asks
// before a tag or default-branch push it would carry. `pushNamed` holds where
// the push goes: a branch, or a tag as `tag:<name>`. `comment` is a reply on a
// pull request. `mergeNamed` holds the pull requests a merge names,
// as a number or `<repo>#<n>`. `mergeStack` holds the gh-stack merges a
// step named, which cover `gh stack merge` alone: `stack` for the whole
// stack, `upto:<n>` for the layers up to pull request <n>. `releaseNamed`
// holds the versions a release named, empty for one that named none.
// `prDoes` holds the pull request actions a `pr` grant covers.
export type Grant = Readonly<{
  push: PushLevel;
  pushNamed: readonly string[];
  pr: boolean;
  prDoes: readonly PrStep[];
  merge: boolean;
  mergeNamed: readonly string[];
  mergeStack: readonly string[];
  approve: boolean;
  release: boolean;
  releaseNamed: readonly string[];
  comment: boolean;
}>;

// Its lists are frozen too, since every grant built from it shares them.
export const NO_GRANT: Grant = Object.freeze({
  push: 'none',
  pushNamed: Object.freeze([]),
  pr: false,
  prDoes: Object.freeze([]),
  merge: false,
  mergeNamed: Object.freeze([]),
  mergeStack: Object.freeze([]),
  approve: false,
  release: false,
  releaseNamed: Object.freeze([]),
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
  prDoes: (v): v is readonly PrStep[] =>
    Array.isArray(v) && v.every((s) => (PR_STEPS as readonly unknown[]).includes(s)),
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

export const coversPr = (g: Grant, step: PrStep): boolean => g.pr && g.prDoes.includes(step);

// Compared by rank, so a level added between two others keeps its meaning.
export function covers(grant: Grant, level: PushLevel): boolean {
  return pushRank(grant.push) >= pushRank(level);
}

export const EPIC_NAME = String.raw`[a-z][a-z0-9-]*-[a-z0-9]+(?:\.\d+)*`;
export const EPIC_ID = new RegExp(`^${EPIC_NAME}$`, 'i');
