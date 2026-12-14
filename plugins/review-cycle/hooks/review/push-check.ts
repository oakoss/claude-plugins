// The review gate's half of the Bash and GitHub checks: a reviewer's own
// commands, the coverage of gh-stack's pushes, and the rounds a push ends.
// bash.ts composes it with the publish half.

import type { MatchedHook } from 'claude-code';

import { ensureRoot, gitOf, STORE_TAG, storeOf, within, type $, type Input } from '../base/engine';
import { messageOf, type Repo } from '../base/git';
import type { CoverageVerdict } from '../base/refusal';
import type { LeaseIo } from '../base/shell/stack';
import { baseState } from '../base/state';
import { containmentReport, repoStateOf, UNREAD, type Capture } from './containment';
import { keepReview } from './keep';
import { branchesUnreviewed, stackUnreviewed } from './push-coverage';
import { recordRounds, roundsOf } from './rounds';
import { endChurn, endCycle, reviewState, runningLeg } from './state';

type BashHook = MatchedHook<'tool.call', { tool: 'Bash' }>;

// Legs told their background commands go unchecked; a reload may tell one again.
const toldBackground = new Set<string>();

// A reviewer's Bash is not refused, since it cannot be read for where it
// writes; the repository is compared around it instead, and what changed is
// put to the reviewer and kept for the status tool. Taken before the gate
// judges the command; null when it is not a reviewer's, or outside a
// repository. `report` compares after it, whether it ran or threw; `delivered`
// false when its notes cannot reach the reviewer.
export async function reviewerCapture(
  $: $,
  e: Input<BashHook>,
): Promise<{ report: (delivered?: boolean) => Promise<string[]> } | null> {
  const leg = baseState.gates.review ? runningLeg(e.agentId) : null;
  if (!leg) return null;
  let root: Repo | null = null;
  let lookup: string | null = null;
  try {
    root = await ensureRoot($);
  } catch (error) {
    lookup = error instanceof Error ? error.message : String(error);
  }
  if (root === null && lookup === null) return null;
  const capture = async (): Promise<Capture> => {
    if (root === null) return { state: UNREAD, why: lookup };
    try {
      return await repoStateOf(gitOf($), root.top);
    } catch (error) {
      return { state: UNREAD, why: error instanceof Error ? error.message : String(error) };
    }
  };
  const before = await capture();
  const report = async (delivered = true): Promise<string[]> => {
    const id = e.agentId;
    const background = e.run_in_background === true && id !== undefined && !toldBackground.has(id);
    if (background && delivered) toldBackground.add(id);
    const { notes, records } = containmentReport({
      type: leg.type,
      command: e.command,
      before,
      after: await capture(),
      background,
      capped: leg.capped,
    });
    reviewState.reviewerChanges.push(...records);
    return notes;
  };
  return { report };
}

const noCheck = (): Promise<CoverageVerdict> => Promise.resolve({ note: null });

// Whether gh-stack's pushes publish content no reviewer saw. The stack's
// lease reads come from the publish half, through `leaseIo`.
export function coverageLookups(
  $: $,
  leaseIo: (root: Repo) => LeaseIo,
): {
  stackUnreviewed: (remote: string | null) => Promise<CoverageVerdict>;
  branchesUnreviewed: (
    remote: string | null,
    branches: readonly string[],
    defaultBranch: string | null,
  ) => Promise<CoverageVerdict>;
  reviewOn: boolean;
} {
  if (!baseState.gates.review) {
    return { stackUnreviewed: noCheck, branchesUnreviewed: noCheck, reviewOn: false };
  }
  return {
    reviewOn: true,
    stackUnreviewed: async (remote) => {
      const root = await ensureRoot($);
      if (root === null) return { deny: 'the gate cannot find the repository, so nothing ran.' };
      return stackUnreviewed(gitOf($), root.top, leaseIo(root), remote, reviewState.reviews);
    },
    branchesUnreviewed: async (remote, branches, defaultBranch) => {
      const root = await ensureRoot($);
      if (root === null) return { deny: 'the gate cannot find the repository, so nothing ran.' };
      return branchesUnreviewed(
        gitOf($),
        root.top,
        leaseIo(root),
        remote,
        branches,
        defaultBranch,
        reviewState.reviews,
      );
    },
  };
}

// Records, once a push lands, each pushed branch's rounds reviewed on the local
// branch of that name since a push last counted them, so a push that renames
// (`local:other`) counts none; a count the store does not take is named in the
// error.
export async function recordPushRounds(
  $: $,
  root: Repo,
  pushed: readonly { name: string; id: string; branch: string }[],
): Promise<void> {
  if (pushed.length === 0) return;
  const counts = pushed.map((p) => {
    const mine = reviewState.reviews.filter((r) => !r.published && r.branch === p.branch);
    return { p, local: p.branch, rounds: roundsOf(mine) };
  });
  const branches = new Set(counts.map((c) => c.local));
  reviewState.reviews = reviewState.reviews.map((r) =>
    !r.published && typeof r.branch === 'string' && branches.has(r.branch)
      ? { ...r, published: true as const }
      : r,
  );
  endCycle();
  endChurn();
  reviewState.reviewing = null;
  // What the legs dropped or changed describes the cycle this push ends,
  // unless a counted leg still runs: the review skill reads its entries once it
  // finishes. A review-pr leg counts toward nothing, and nothing prunes it.
  if (![...reviewState.legs.values()].some((l) => l.counts && !l.done)) {
    reviewState.dropped = [];
    reviewState.reviewerChanges = [];
  }
  void keepReview($);
  const now = await $.clock.now();
  const date = new Date(now).toISOString().slice(0, 10);
  const failed: string[] = [];
  for (const { p, local, rounds } of counts) {
    roundsAt = Math.max(now, roundsAt + 1);
    const entry = { commit: p.id.slice(0, 12), rounds, date, branch: local };
    try {
      await within(
        $,
        recordRounds(storeOf($), root.common, entry, roundsAt, STORE_TAG),
        'recording review rounds',
      );
    } catch (error) {
      failed.push(`${local}, ${rounds} round${rounds === 1 ? '' : 's'}: ${messageOf(error)}`);
    }
  }
  if (failed.length > 0) throw new Error(failed.join('; '));
}

// Orders this session's entries even when the clock does not move between them.
let roundsAt = 0;
