// What the review gate says of a push: refuse it, or let it run with a note.
export type CoverageVerdict = { deny: string } | { note: string | null };

// The review gate's checks of gh-stack's pushes, which the root supplies.
export type CoverageLookups = {
  // Why gh-stack's push of the current stack to `remote` may not run for
  // content no reviewer saw, or a note for one that may.
  stackUnreviewed: (remote: string | null) => Promise<CoverageVerdict>;
  // The same for the branches `gh stack link` pushes, measured from
  // `defaultBranch`, or from nothing when it could not be read.
  branchesUnreviewed: (
    remote: string | null,
    branches: readonly string[],
    defaultBranch: string | null,
  ) => Promise<CoverageVerdict>;
  // The Review gate is on: a write no review could cover is refused.
  reviewOn: boolean;
};

export function deny(reason: string): { deny: string } {
  return { deny: `review-cycle: ${reason}` };
}
