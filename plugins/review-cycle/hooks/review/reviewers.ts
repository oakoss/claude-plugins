// Which reviewer legs a full review spawns, from its changed paths. Pure.
// Only the tier's own kinds decide: a guess at which code is "source" misses
// some file that runs (a workflow, an rc file), and a skipped leg can miss a
// defect where an extra one costs a report.

export const ALL_LEGS = [
  'code-reviewer',
  'pr-test-analyzer',
  'silent-failure-hunter',
  'type-design-analyzer',
  'maintainability-auditor',
] as const;
export type Leg = (typeof ALL_LEGS)[number];

export type LegPick = Readonly<{ leg: Leg; reason: string }>;

// Instruction markdown is code to the tier, and prompt text to the legs.
const MARKDOWN = /\.(?:md|markdown|mdx)$/i;

export const everyLeg = (reason: string): LegPick[] => ALL_LEGS.map((leg) => ({ leg, reason }));

const names = (paths: readonly string[]): string =>
  paths.length > 3
    ? `${paths.slice(0, 3).join(', ')} and ${paths.length - 3} more`
    : paths.join(', ');

// `code`: the changed paths the tier counts as code, both sides of a rename.
// The light tier's single leg is the skills' rule, so a tier they raise reads
// these legs as they stand.
export function legsOf(code: readonly string[]): LegPick[] {
  const always: LegPick = { leg: 'code-reviewer', reason: 'always' };
  const changed = [...new Set(code.filter((p) => !MARKDOWN.test(p)))];
  if (changed.length === 0) return [always];
  const reason = `code changed: ${names(changed)}`;
  return [
    always,
    ...ALL_LEGS.filter((leg) => leg !== 'code-reviewer').map((leg) => ({ leg, reason })),
  ];
}
