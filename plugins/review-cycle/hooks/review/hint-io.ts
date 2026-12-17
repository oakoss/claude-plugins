import { ensureRoot, gitOf, type $ } from '../base/engine';
import { reviewBase, worktreeTree } from '../base/git';
import { coverageOf } from './coverage-git';
import { inFlight, reviewState, settleEndedLegs } from './state';
import { uncoveredOf } from './witness';

// Whether a leg in flight before the agents were listed still runs, once the
// ones that ended are settled; throws when the agents cannot be listed.
export async function legsStillRunning($: $): Promise<boolean> {
  const pending = [...reviewState.legs.values()].filter((leg) => inFlight(leg));
  if (pending.length === 0) return false;
  settleEndedLegs(await $.agent.list());
  return pending.some((leg) => !leg.done);
}

// Counts what no reviewer has seen, as the push gate reads it; a count git
// cannot give leaves the line empty rather than guessed.
export async function refreshHint($: $): Promise<void> {
  reviewState.hint.stale = false;
  try {
    await legsStillRunning($);
    const root = await ensureRoot($);
    if (root === null) {
      reviewState.hint.unreviewed = 0;
      return;
    }
    const tree = await worktreeTree(gitOf($), root.top);
    const base = await reviewBase(gitOf($), root.top);
    const c = await coverageOf(gitOf($), root.top, base, tree, reviewState.reviews);
    reviewState.hint.unreviewed = uncoveredOf(c.rows).length;
  } catch {
    reviewState.hint.unreviewed = 0;
    reviewState.hint.stale = true;
  }
}
