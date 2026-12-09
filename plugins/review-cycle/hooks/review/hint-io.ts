import { ensureRoot, gitOf, type $ } from '../base/engine';
import { reviewBase, worktreeTree } from '../base/git';
import { coverageOf } from './coverage-git';
import { reviewState, settleEndedLegs } from './state';
import { uncoveredOf } from './witness';

// Counts what no reviewer has seen, as the push gate reads it; a count git
// cannot give leaves the line empty rather than guessed.
export async function refreshHint($: $): Promise<void> {
  reviewState.hint.stale = false;
  try {
    if ([...reviewState.legs.values()].some((leg) => leg.counts && !leg.done)) {
      settleEndedLegs(await $.agent.list());
    }
    const root = await ensureRoot($);
    if (root === null) {
      reviewState.hint.unreviewed = 0;
      return;
    }
    const tree = await worktreeTree(gitOf($), root.top);
    const base = await reviewBase(gitOf($), root.top);
    const c = await coverageOf(gitOf($), root.top, base, tree, reviewState.reviews);
    reviewState.hint.unreviewed = c === null ? 0 : uncoveredOf(c.rows).length;
    // coverageOf answers a git failure with null, read again like a throw.
    if (c === null) reviewState.hint.stale = true;
  } catch {
    reviewState.hint.unreviewed = 0;
    reviewState.hint.stale = true;
  }
}
