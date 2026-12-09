import type { Cycle } from './cycles';
import type { Rounds } from './rounds';

export type BranchCycle = Pick<
  Cycle,
  'date' | 'head' | 'tier' | 'tierReason' | 'iterations' | 'fixedCount' | 'deferredCount'
>;

export type BranchReview = Readonly<{
  branch: string;
  // The pushes the gate recorded for the branch, and the rounds they counted.
  pushes: readonly Rounds[];
  rounds: number;
  // The kept summaries of cycles run on the branch, oldest first.
  cycles: readonly BranchCycle[];
}>;

// What this machine's review-cycle recorded for `branch`, by the name each
// record carries, so a rebase, an autosquash or work reviewed before its commit
// loses nothing, and another branch's records never match. Records kept before
// they carried a branch match none.
export function branchReviewOf(
  branch: string,
  rounds: readonly Rounds[],
  cycles: readonly Cycle[],
): BranchReview {
  const pushes = rounds.filter((r) => r.branch === branch);
  return {
    branch,
    pushes,
    rounds: pushes.reduce((n, r) => n + r.rounds, 0),
    cycles: cycles
      .filter((c) => c.branch === branch)
      .map((c) => ({
        date: c.date,
        head: c.head,
        tier: c.tier,
        ...(c.tierReason === undefined ? {} : { tierReason: c.tierReason }),
        iterations: c.iterations,
        fixedCount: c.fixedCount,
        deferredCount: c.deferredCount,
      })),
  };
}
