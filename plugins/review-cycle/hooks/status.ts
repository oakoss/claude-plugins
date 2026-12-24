// The status tool: what the gates read of the working tree and what may run
// now, with the rollup of past pushes and cycles on request.

import type { MatchedHook } from 'claude-code';

import {
  ensureRoot,
  gitOf,
  storeOf,
  within,
  type $,
  type Input,
  type NextOf,
  type Output,
} from './base/engine';
import {
  currentBranchOf,
  headOf,
  messageOf,
  reviewBaseRead,
  snapshotOf,
  worktreeTree,
  type Repo,
} from './base/git';
import { baseState } from './base/state';
import { consentStatus } from './publish/act-on-io';
import { NO_GRANT } from './publish/consent';
import { unaskedKept, unaskedLost } from './publish/consent-check';
import { permitted, where } from './publish/ladder';
import { ladderOf, prUpdatesInForce } from './publish/lookups';
import { publishState } from './publish/state';
import { branchReviewOf, type BranchReview } from './review/branch-review';
import { churnLines, readChurn } from './review/churn';
import { coverageOf, type CoverageRows } from './review/coverage-git';
import { cyclesIn, readCycles, rollupOf } from './review/cycles';
import { keepReview } from './review/keep';
import { ownWorkFor } from './review/own-work-io';
import { PERIODS, rollupsBy } from './review/periods';
import { readRounds, roundsOf } from './review/rounds';
import { churnUnread, reviewState } from './review/state';
import { uncoveredOf } from './review/witness';

type StatusHook = MatchedHook<'tool.call', { tool: 'mcp__review-cycle__status' }>;

export async function registerStatus($: $): Promise<void> {
  try {
    await $.tool.register({
      name: 'status',
      description:
        "review-cycle's view of the working tree: which changed paths a reviewer has seen, which were edited after the last review or never reviewed, and whether a push or a pull request may run now: below the user's stop-before setting (mayPush and the others), or by a standing grant act_on gave (consent.standing). With rollup: true it adds rounds, cycles, unasked and legSpend, which a review does not need: `unasked` lists the newest steps the user's settings let run without their asking (step, the stop-before setting and its source, and for a push prUpdates let through, that setting and the pull request), oldest first, and `unaskedLost` how many this load could not keep; `rounds` counts the trees reviewed for each recent push, confirmation passes included; `cycles` totals the review cycles whose summaries this repository kept: their loop iterations, how they ended, the findings fixed and deferred by leg and by side of Phase 6's bar, how many later findings the cycles' own fixes caused, the same cycles, findings and minutes by tier as `byTier`, what the cycles with a cost spent (minutes, leg runs, subagent tokens, the legs' steps and token counts, Codex tokens), and the newest cycles one by one with their commit, cost and findings. `legSpend` lists each reviewer leg's model calls since the last kept summary, by agent id: its steps and the input, cache-write, cache-read and output tokens they used. Given a review round's `findings` and `since`, the tree the cycle's first round reviewed, `ownWork` counts those the cycle's own fixes caused, by the lines the fixes changed since then, and `hold` says to apply none of them. Read-only.",
      inputSchema: {
        type: 'object',
        properties: {
          findings: {
            type: 'array',
            description:
              "The latest round's findings, from round 2 of a review cycle on, each by the path (relative to the repository) and line it cites; fixWrong when it says one of this cycle's fixes is wrong.",
            items: {
              type: 'object',
              properties: {
                path: { type: 'string' },
                line: { type: 'integer', minimum: 1 },
                fixWrong: { type: 'boolean' },
              },
              required: ['path'],
            },
          },
          since: {
            type: 'string',
            description:
              "With findings: the worktreeTree the status tool printed before the cycle's first fan-out.",
          },
          confirmation: {
            type: 'boolean',
            description: 'True when the round was a confirmation pass, which never holds.',
          },
          rollup: {
            type: 'boolean',
            description:
              'True to add rounds, cycles, unasked and legSpend: how past pushes and review cycles went, which steps ran without asking, and what reviewer legs spent.',
          },
          cyclesFrom: {
            type: 'string',
            description:
              'Adds the rollup, totalling only the cycles kept on this UTC day or later, as YYYY-MM-DD, to compare the loop before and after a change.',
          },
          cyclesBefore: {
            type: 'string',
            description:
              'Adds the rollup, totalling only the cycles kept before this UTC day, as YYYY-MM-DD.',
          },
          cyclesBy: {
            type: 'string',
            enum: [...PERIODS],
            description:
              "Adds the rollup and `cyclesBy`: the window's cycles totalled for each UTC day, week (from its Monday) or month, oldest first, each without `recent`.",
          },
          branch: {
            type: ['boolean', 'string'],
            description:
              "True, or a branch's name, to add `branch`: what this machine's review-cycle recorded for the branch checked out, or the one named, for a pull request's body: the pushes the gate recorded for it and their rounds, and the kept summaries of cycles run on it (tier and its reason, iterations, findings fixed and deferred).",
          },
        },
      },
    });
  } catch {
    // The gate works without its status tool; the skill notes when it is missing.
  }
}

export async function onStatus(
  $: $,
  e: Input<StatusHook>,
  _next: NextOf<StatusHook>,
): Promise<Output<StatusHook>> {
  const last = reviewState.reviews.at(-1);
  const status: Record<string, unknown> = {
    // The tree the latest counting reviewer was given: the delta from it is
    // everything that reviewer may not have read.
    lastReviewedTree: last?.trees[0] ?? null,
    reviews: reviewState.reviews.length,
    droppedReviews: reviewState.dropped.map((d) => d.text),
    cappedReviews: reviewState.capped,
    reviewerChanges: reviewState.reviewerChanges,
    shellAliases: baseState.aliasError ?? baseState.shellAliases.size,
    review: gateStatus('review'),
    publish: gateStatus('publish'),
    error: null,
    worktreeTree: null,
  };
  const ladder = await ladderOf($);
  // What may run with no grant: what the setting lets through.
  const may = permitted(NO_GRANT, ladder);
  const from = ladder.unreadable === undefined ? where(ladder.source) : 'unreadable settings';
  status.stopBefore = { ...ladder, from, mandate: publishState.mandate };
  const updates = await prUpdatesInForce($);
  status.prUpdates = {
    ...updates,
    from: updates.unreadable === undefined ? where(updates.source) : 'unreadable settings',
  };
  status.mayPush = may.push;
  status.mayOpenPr = may.pr;
  status.mayMerge = may.merge;
  status.mayRelease = may.release;
  status.consent = await consentStatus($);
  try {
    const root = await ensureRoot($);
    if (!root) return { result: 'Not in a git repository; review-cycle gates nothing here.' };
    const head = await headOf(gitOf($), root.top);
    const tree = await worktreeTree(gitOf($), root.top);
    // A review shows the branch from where it left the default branch, and
    // coverage is read from there, so committed work counts too.
    // A base git cannot read leaves coverage unknown; the rest still holds.
    let c: CoverageRows | null = null;
    let diffError = '';
    try {
      const { base, fallback } = await reviewBaseRead(gitOf($), root.top);
      status.reviewBase = base;
      if (fallback !== null) status.reviewBaseNote = fallback;
      c = await coverageOf(gitOf($), root.top, base, tree, reviewState.reviews).catch(
        (error: unknown) => {
          diffError = ` (${messageOf(error)})`;
          return null;
        },
      );
    } catch (error) {
      status.reviewBase = null;
      status.reviewBaseError = messageOf(error);
    }
    status.worktreeTree = tree;
    // Its listing is the longest here, so it can fail where the others answer.
    status.snapshot = await snapshotOf(gitOf($), root.top, head, tree).catch((error: unknown) => {
      status.snapshotError = messageOf(error);
      return null;
    });
    status.changed = c?.rows.length ?? null;
    status.uncovered = c ? uncoveredOf(c.rows) : null;
    status.unreadReviews = c?.unread ?? null;
    const checkedOut = await currentBranchOf(gitOf($), root.top).catch(() => null);
    // On a detached HEAD no branch's rounds are pending.
    status.roundsSinceCommit =
      checkedOut === null
        ? 0
        : roundsOf(reviewState.reviews.filter((r) => !r.published && r.branch === checkedOut));
    if (reviewState.round !== null) {
      const unread = churnUnread();
      status.churn =
        unread !== null
          ? { error: unread }
          : await readChurn(gitOf($), root.top, reviewState.roundTrees, tree).then(
              (c) => ({ ...churnLines(c), fixingRounds: c.fixing, rounds: c.rounds }),
              (error: unknown) => ({ error: messageOf(error) }),
            );
    }
    // `true` as text too, as a client without the option's schema sends it.
    if (
      String(e.rollup) === 'true' ||
      e.cyclesFrom !== undefined ||
      e.cyclesBefore !== undefined ||
      e.cyclesBy !== undefined
    ) {
      const window = { from: dayOf(e.cyclesFrom), before: dayOf(e.cyclesBefore) };
      await addRollup($, root.common, status, window, e.cyclesBy);
    }
    // A client that does not know the option's schema sends `true` as text.
    const current = e.branch === true || e.branch === 'true';
    const named = !current && typeof e.branch === 'string' && e.branch !== '' ? e.branch : null;
    if (current || named !== null) {
      status.branch = await within(
        $,
        branchFor($, root, named),
        "reading the branch's review",
      ).catch((error: unknown) => ({ error: messageOf(error) }));
    }
    if (e.findings !== undefined) {
      // Counted even when ownWork errs: the error tells the agent to count by hand.
      if (reviewState.round !== null && !reviewState.round.counted) {
        reviewState.round.counted = true;
        void keepReview($);
      }
      const own = await ownWorkFor($, e.since, e.findings, e.confirmation).catch(
        (error: unknown) => ({ error: messageOf(error) }),
      );
      status.ownWork = own;
      reviewState.hint.held = 'hold' in own && own.hold;
      // A cycle with no round kept has nothing to hold.
      if (reviewState.hint.held && !reviewState.held && reviewState.roundTrees.length > 0) {
        reviewState.held = true;
        void keepReview($);
      }
    }
    if (c === null) status.error = `could not diff the working tree${diffError}`;
  } catch (error) {
    status.error = error instanceof Error ? error.message : String(error);
  }
  return { result: JSON.stringify(status, null, 2) };
}

// A day given as anything but a string reaches cyclesIn's format error.
const dayOf = (x: unknown) => (x === undefined || typeof x === 'string' ? x : JSON.stringify(x));

// What was recorded for `named`, or for the branch checked out when it is null.
async function branchFor($: $, root: Repo, named: string | null): Promise<BranchReview> {
  const branch = named ?? (await currentBranchOf(gitOf($), root.top));
  if (branch === null) throw new Error('HEAD is detached, so no branch is checked out');
  const [rounds, cycles] = await Promise.all([
    readRounds(storeOf($), root.common),
    readCycles(storeOf($), root.common),
  ]);
  return branchReviewOf(branch, rounds, cycles);
}

// How past pushes and cycles went and what legs spent, each null with the reason
// when unreadable, so the rest of the status still holds.
async function addRollup(
  $: $,
  common: string,
  status: Record<string, unknown>,
  window: { from?: string; before?: string },
  by: unknown,
): Promise<void> {
  status.legSpend = [...reviewState.legs].flatMap(([agentId, l]) =>
    l.spend === undefined ? [] : [{ agentId, type: l.type, ...l.spend }],
  );
  try {
    const rounds = await within($, readRounds(storeOf($), common), 'reading review rounds');
    status.rounds = rounds.slice(-10);
  } catch (error) {
    status.rounds = null;
    status.roundsError = messageOf(error);
  }
  try {
    const kept = await within($, readCycles(storeOf($), common), 'reading review cycles');
    const cycles = cyclesIn(kept, window);
    status.cycles = rollupOf(cycles);
    if (by !== undefined) status.cyclesBy = rollupsBy(cycles, by);
  } catch (error) {
    status.cycles = null;
    status.cyclesError = messageOf(error);
  }
  try {
    const unasked = await unaskedKept($, common);
    status.unasked = unasked.slice(-20);
  } catch (error) {
    status.unasked = null;
    status.unaskedError = messageOf(error);
  }
  const lost = unaskedLost();
  if (lost > 0) status.unaskedLost = lost;
}

// Which fields each gate enforces, so a reader can tell coverage reported from
// coverage refused.
function gateStatus(gate: 'review' | 'publish'): Record<string, unknown> {
  const { review, publish, publishFollows } = baseState.gates;
  if (gate === 'review') {
    return {
      on: review,
      enforces: review ? 'coverage at push, reviewer containment, the nudge' : 'nothing',
    };
  }
  return {
    on: publish,
    ...(publishFollows && { follows: 'Review gate' }),
    enforces: publish
      ? 'the stop-before setting and the steps that always ask'
      : 'a release, a force push, a remote delete and --admin only',
  };
}

export function onStatusOff(
  _$: $,
  _e: Input<StatusHook>,
  _next: NextOf<StatusHook>,
): ReturnType<StatusHook> {
  return {
    result:
      "review-cycle's Review gate and Publish gate are both switched off in /config, so nothing is gated.",
  };
}
