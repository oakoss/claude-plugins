import type { HookFor, MatchedHook, ToolCallResult } from 'claude-code';

import { ensureRoot, gitOf, type $, type Input, type NextOf, type Output } from '../base/engine';
import { currentBranchOf, reviewablePaths, reviewBase, worktreeTree, type Repo } from '../base/git';
import { baseState } from '../base/state';
import { nudgeReview } from './nudge-io';
import { nextRound } from './rounds';
import {
  endRun,
  inFlight,
  loseRun,
  addRoundTree,
  claimChurn,
  drop,
  LEG_BUDGET_MS,
  reviewState,
  type Leg,
} from './state';
import { storeReview } from './stored-reviews-io';
import { hasReceipt, isReviewerType } from './witness';

// The orchestrator waits on notifications, and a leg that keeps working sends
// none, so the gate keeps the clock and asks the session to stop the leg.
export function overBudget($: $, agentId: string, leg: Leg): void {
  if (leg.done || leg.capped) return;
  leg.capped = true;
  const minutes = LEG_BUDGET_MS / 60_000;
  reviewState.capped.push(`${leg.type} (agent ${agentId}): still running after ${minutes} minutes`);
  // The user sees the prompt whole; what to do with it is in both review skills.
  const text = `review-cycle: reviewer leg ${leg.type} (agent ${agentId}) has run past its ${minutes}-minute budget.`;
  Promise.resolve()
    .then(() => $.prompt.submit({ text }))
    .then(
      (r) => {
        if (r.drop !== undefined)
          reviewState.capped.push(
            `${leg.type} (agent ${agentId}): the request to stop it was refused (${r.drop})`,
          );
      },
      (error: unknown) => {
        reviewState.capped.push(
          `${leg.type} (agent ${agentId}): the request to stop it failed (${error instanceof Error ? error.message : String(error)})`,
        );
      },
    );
}

export async function onAgentSpawn(
  $: $,
  e: Input<HookFor<'agent.spawn'>>,
  next: NextOf<HookFor<'agent.spawn'>>,
): Promise<Output<HookFor<'agent.spawn'>>> {
  let isLeg = false;
  let spawnTree: string | null = null;
  let spawnBase: string | undefined;
  let spawnBranch: string | null = null;
  let spawnTop: string | undefined;
  let why = 'the working tree could not be read when it started';
  try {
    const root = await ensureRoot($);
    const inRoot =
      !e.cwd || (root !== null && (e.cwd === root.top || e.cwd.startsWith(`${root.top}/`)));
    isLeg = root !== null && !e.parentAgentId && isReviewerType(e.subagentType) && inRoot;
    // Captured before the leg starts, so it is the tree the leg is given.
    // The base first: a leg whose base could not be read has no tree, so it is dropped.
    if (isLeg && root !== null) {
      spawnTop = root.top;
      spawnBase = await reviewBase(gitOf($), root.top);
      spawnTree = await worktreeTree(gitOf($), root.top);
      spawnBranch = await currentBranchOf(gitOf($), root.top).catch(() => null);
    }
  } catch (error) {
    isLeg = isReviewerType(e.subagentType) && !e.parentAgentId;
    why = `${why} (${error instanceof Error ? error.message : String(error)})`;
  }
  const r = await next(e);
  if (isLeg && 'agentId' in r && r.agentId) {
    if (spawnTree === null) drop(r.agentId, `${e.subagentType}: ${why}`);
    const counts = !reviewState.turn.prWindow;
    const [spawnedAt, session] = await Promise.all([
      $.clock.now(),
      $.session.id().catch(() => null),
    ]);
    // A /clear fires no session.start, so a round checks whose cycle it joins,
    // before the leg is one of the cycle's.
    if (counts) claimChurn(session);
    // legSpend sums a leg over every round it was sent.
    const earlier = reviewState.legs.get(r.agentId);
    if (earlier && inFlight(earlier)) loseRun(earlier);
    const leg: Leg = {
      type: e.subagentType,
      counts,
      spawnTree,
      ...(spawnBase !== undefined && { spawnBase }),
      spawnBranch,
      ...(spawnTop !== undefined && { spawnTop }),
      done: false,
      timer: null,
      capped: false,
      counted: false,
      spawnedAt,
      runFrom: spawnedAt,
      isLost: false,
      ...(earlier?.spend && { spend: earlier.spend }),
    };
    reviewState.legs.set(r.agentId, leg);
    const id = r.agentId;
    leg.timer = $.clock.after(LEG_BUDGET_MS, () => overBudget($, id, leg));
    if (counts && spawnTree !== null && spawnTree !== reviewState.round?.tree) {
      const { round, note } = nextRound(reviewState.round, spawnTree);
      addRoundTree(spawnTree);
      reviewState.round = round;
      reviewState.roundNote = note ?? reviewState.roundNote;
    }
  }
  return r;
}

function withRoundNote<R extends ToolCallResult>(agentId: string | undefined, r: R): R {
  const note = reviewState.roundNote;
  if (agentId !== undefined || r.deny !== undefined || note === null) return r;
  reviewState.roundNote = null;
  return { ...r, context: [...(r.context ?? []), note] };
}

type AgentCall = MatchedHook<'tool.call', { tool: 'Agent' }>;
type SendCall = MatchedHook<'tool.call', { tool: 'SendMessage' }>;

export async function onAgentCall(
  _$: $,
  e: Input<AgentCall>,
  next: NextOf<AgentCall>,
): Promise<Output<AgentCall>> {
  return withRoundNote(e.agentId, await next(e));
}

export async function onSendCall(
  _$: $,
  e: Input<SendCall>,
  next: NextOf<SendCall>,
): Promise<Output<SendCall>> {
  return withRoundNote(e.agentId, await next(e));
}

// A leg's completion is the review event: the tree it saw is the working tree
// now. Nothing edited after this moment is reviewed until a leg sees it.
export async function onTurnComplete(
  $: $,
  e: Input<HookFor<'turn.complete'>>,
  next: NextOf<HookFor<'turn.complete'>>,
): Promise<Output<HookFor<'turn.complete'>>> {
  if (!e.agentId) {
    const r = await next(e);
    // The nudge is the Review gate's; legs are recorded either way.
    if (!baseState.gates.review) return r;
    try {
      await nudgeReview($, e);
    } catch {
      // A missed nudge leaves the gate to refuse the unreviewed push.
    }
    return r;
  }
  // Resolved first: a move since the leg spawned stops it counting.
  let root: Repo | null = null;
  let lookup: string | null = null;
  try {
    root = await ensureRoot($);
  } catch (error) {
    lookup = error instanceof Error ? error.message : String(error);
  }
  // Read before the leg is looked up, so no summary lands between its end and
  // its run.
  const now = await $.clock.now().catch(() => null);
  const leg = reviewState.legs.get(e.agentId);
  if (leg) {
    leg.done = true;
    leg.timer?.cancel();
    endRun(leg, now);
  }
  if (lookup !== null && leg?.counts && !leg.counted) {
    drop(e.agentId, `${leg.type}: the repository could not be found when it finished (${lookup})`);
  }
  if (!leg?.counts || leg.spawnTree === null || !root) return next(e);
  // A capped leg is already reported as capped, not as a dropped review.
  if (leg.capped && (e.isAborted || e.reason !== 'answer')) return next(e);
  const reported = !e.isAborted && e.reason === 'answer' && hasReceipt(e.answer);
  if (leg.counted && !reported) return next(e);
  if (e.isAborted || e.reason !== 'answer') {
    drop(e.agentId, `${leg.type}: it did not finish (${e.isAborted ? 'aborted' : e.reason})`);
    return next(e);
  }
  if (!hasReceipt(e.answer)) {
    drop(e.agentId, `${leg.type}: its report did not open with the execution receipt`);
    return next(e);
  }
  // Its tree is read from the session's worktree, so a leg given another one counts for nothing.
  if (leg.spawnTop !== undefined && leg.spawnTop !== root.top) {
    drop(e.agentId, `${leg.type}: it reviewed ${leg.spawnTop}, not the worktree the session is in`);
    return next(e);
  }
  try {
    const tree = await worktreeTree(gitOf($), root.top);
    const base = leg.spawnBase ?? (await reviewBase(gitOf($), root.top));
    const reviewedPaths = await reviewablePaths(gitOf($), root.top, base, tree);
    const review = {
      type: leg.type,
      trees: [leg.spawnTree, tree] as const,
      reviewedPaths,
      branch: leg.spawnBranch ?? null,
    };
    reviewState.reviews.push(review);
    leg.counted = true;
    void storeReview($, root, review);
    // Refusals explain the current state; other legs' older failures stay in
    // the status tool, and this leg's own are superseded.
    const agentId = e.agentId;
    reviewState.dropped = reviewState.dropped
      .filter((d) => d.agentId !== agentId)
      .map((d) => ({ ...d, old: true }));
  } catch (error) {
    drop(e.agentId, `${leg.type}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return next(e);
}
