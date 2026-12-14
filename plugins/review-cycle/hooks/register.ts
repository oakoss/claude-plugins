import type { HookFor, MatchedHook, Register, Timer } from 'claude-code';

import {
  onBashEdits,
  onEdit,
  onEditError,
  onMonitor,
  onMonitorError,
  onWrite,
  onWriteError,
} from './base/edits/hooks';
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
import { MCP_GITHUB } from './base/github';
import { readOwnAliases } from './base/shell/aliases-io';
import { baseState, HUMAN } from './base/state';
import { gatesOf } from './base/switches';
import { onBash, onBashError, onGithubTool, onGithubToolError } from './bash';
import {
  consentStatus,
  onActOn,
  onActOnError,
  onConsentMisread,
  onConsentMisreadError,
  registerActOn,
} from './publish/act-on-io';
import { NO_GRANT } from './publish/consent';
import { endUnaskedTurn, unaskedKept, unaskedLost } from './publish/consent-check';
import { permitted } from './publish/gh-verdict';
import { clearPublish, keepPublish, recallPublish } from './publish/keep';
import { retiredOf, stopBeforeOf, where } from './publish/ladder';
import { ladderOf, prUpdatesInForce } from './publish/lookups';
import { prUpdatesOf } from './publish/pr-updates';
import { answeredTurn, heardPrompt } from './publish/prompt';
import { onReply, onThreads, registerReply } from './publish/reply';
import { publishState } from './publish/state';
import { branchReviewOf, type BranchReview } from './review/branch-review';
import { churnLines, readChurn } from './review/churn';
import { onCodexCommand, onCodexLog, registerCodexLog } from './review/codex-io';
import { coverageOf, type CoverageRows } from './review/coverage-git';
import { cyclesIn, readCycles, rollupOf } from './review/cycles';
import { onEditContained, onNotebookEdit, onWriteContained } from './review/edit-containment';
import { hintTail, withTail } from './review/hint';
import { refreshHint } from './review/hint-io';
import { clearReview, keepReview, recallReview } from './review/keep';
import { onLedger, onLedgerRecord, registerLedger } from './review/ledger/tools';
import { onAgentCall, onAgentSpawn, onSendCall, onTurnComplete } from './review/legs';
import {
  freshTurn,
  nudgeWanted,
  queuedTurn,
  reminderFor,
  settleOwed,
  turnTree,
} from './review/nudge-io';
import { ownWorkFor } from './review/own-work-io';
import { PERIODS, rollupsBy } from './review/periods';
import { readRounds, roundsOf } from './review/rounds';
import { onScratch, onSweep, registerScratch } from './review/scratch';
import { onCompact, onReviewSkill, onSkill, onSubagentSkill } from './review/skills';
import { isSpend, NO_SPEND, spentWith } from './review/spend';
import { churnUnread, claimChurn, reviewState, runningLeg } from './review/state';
import { SUMMARY_TOOL, summaryHeader } from './review/summary';
import { onSummary, registerSummary } from './review/summary-io';
import { onTier, registerTier } from './review/tier-io';
import { uncoveredOf } from './review/witness';

// Each gate keeps its own record; a hook that changes either keeps both.
async function keep($: $): Promise<void> {
  await Promise.all([keepReview($), keepPublish($)]);
}

// Once per load, before a hook reads what either gate remembered. Both records
// stay while either gate is on: reviews are recorded with the Review gate off,
// and the core steps still need a yes with the Publish gate off.
async function recallOnce($: $): Promise<void> {
  await recallPublish($);
  await recallReview($);
}

async function clearOffGates($: $): Promise<void> {
  if (baseState.gates.review || baseState.gates.publish) return;
  await clearReview($);
  await clearPublish($);
}

// The gate watches Bash with a function hook, not the classic PreToolUse
// bridge. While any `tool.call { tool: "Bash" }` hook is loaded, Bash inside an
// `isolation: "worktree"` subagent is refused (anthropics/claude-code#92533);
// the bridge avoids that at the cost of a stub script, should it matter.

type StatusHook = MatchedHook<'tool.call', { tool: 'mcp__review-cycle__status' }>;
type ConfigHook = MatchedHook<
  'config.set',
  {
    key:
      | 'review-cycle.enabled'
      | 'review-cycle.publish'
      | 'review-cycle.stopBefore'
      | 'review-cycle.prUpdates'
      | 'review-cycle.nudge'
      | 'review-cycle.unaskedNotice';
  }
>;

let ticker: Timer | undefined;

// The hooks that change what the gate remembers keep it once they have answered.
type Args<F extends (...args: never[]) => unknown> = Parameters<F>;

async function keptScratch($: $, e: Args<typeof onScratch>[1], next: Args<typeof onScratch>[2]) {
  try {
    return await onScratch($, e, next);
  } finally {
    void keep($);
  }
}

async function keptSweep($: $, e: Args<typeof onSweep>[1], next: Args<typeof onSweep>[2]) {
  try {
    return await onSweep($, e, next);
  } finally {
    void keep($);
  }
}

async function keptPromptSubmit(
  $: $,
  e: Args<typeof onPromptSubmit>[1],
  next: Args<typeof onPromptSubmit>[2],
) {
  try {
    return await onPromptSubmit($, e, next);
  } finally {
    void keep($);
  }
}

// A message the user typed: the publish gate keeps it for act_on to quote, the
// review gate reads what tree it starts from and whether it carries an owed
// reminder.
async function onPromptSubmit(
  $: $,
  typedEvent: Input<HookFor<'prompt.submit'>>,
  next: NextOf<HookFor<'prompt.submit'>>,
): Promise<Output<HookFor<'prompt.submit'>>> {
  await recallOnce($);
  if (!HUMAN.has(typedEvent.origin.kind)) return next(typedEvent);
  // A message of the person's answers held findings, whatever it decides.
  reviewState.hint.held = false;
  const e = heardPrompt(typedEvent);
  const { review } = baseState.gates;
  if (e.turnId !== undefined) {
    if (review) queuedTurn();
    return next(e);
  }
  if (!review) {
    // A new turn still ends a review-pr run, so the next legs count.
    freshTurn(null, e.command?.name);
    return next(e);
  }
  const tree = await turnTree($);
  // After the await, so a reminder armed meanwhile rides on this prompt.
  const { owed, waits, reviews } = freshTurn(tree, e.command?.name);
  if (owed === null || waits) return next(e);
  const reminder = reviews ? null : await reminderFor($, owed.since, tree);
  const r = await next(reminder === null ? e : { ...e, context: [...(e.context ?? []), reminder] });
  settleOwed(owed, !('drop' in r && r.drop !== undefined));
  return r;
}

async function keptAgentSpawn(
  $: $,
  e: Args<typeof onAgentSpawn>[1],
  next: Args<typeof onAgentSpawn>[2],
) {
  try {
    return await onAgentSpawn($, e, next);
  } finally {
    void keep($);
  }
}

async function keptTurnComplete(
  $: $,
  e: Args<typeof onTurnComplete>[1],
  next: Args<typeof onTurnComplete>[2],
) {
  // One turn.complete hook per module: the engine refuses a second without a matcher.
  answeredTurn(e);
  try {
    return await onTurnComplete($, e, next);
  } finally {
    // A reviewer leg's turn ends inside the agent's.
    if (!e.agentId) {
      try {
        await endUnaskedTurn($);
      } catch {
        // The turn's line is a summary; the journal and the rollup still hold the steps.
      }
    }
    // Awaited, so the line is current when the prompt comes back.
    const counts = e.agentId
      ? reviewState.legs.has(e.agentId)
      : reviewState.hint.stale || [...reviewState.legs.values()].some((l) => l.counts && !l.done);
    if (baseState.gates.review && counts) await refreshHint($);
    void keep($);
  }
}

async function keptSkill($: $, e: Args<typeof onSkill>[1], next: Args<typeof onSkill>[2]) {
  try {
    return await onSkill($, e, next);
  } finally {
    void keep($);
  }
}

async function keptBash($: $, e: Args<typeof onBash>[1], next: Args<typeof onBash>[2]) {
  try {
    return await onBash($, e, next);
  } finally {
    void keep($);
  }
}

async function keptGithubTool(
  $: $,
  e: Args<typeof onGithubTool>[1],
  next: Args<typeof onGithubTool>[2],
) {
  try {
    return await onGithubTool($, e, next);
  } finally {
    void keep($);
  }
}

async function onSessionStart(
  $: $,
  e: Input<HookFor<'session.start'>>,
  next: NextOf<HookFor<'session.start'>>,
): Promise<Output<HookFor<'session.start'>>> {
  await registerLedger($);
  await registerScratch($);
  await registerCodexLog($);
  await registerTier($);
  await registerSummary($);
  // A new session owes no reminder for an old one's turns.
  reviewState.owed = null;
  await clearOffGates($);
  if (!baseState.gates.review && !baseState.gates.publish) return next(e);
  await recallOnce($);
  // A review cycle belongs to one session id; a reload keeps it.
  claimChurn(await $.session.id().catch(() => null));
  // What callbacks outside a hook change (a nudge, a capped leg) is kept here.
  ticker?.cancel();
  ticker = $.clock.every(1000, () => void keep($));
  try {
    await ensureRoot($);
  } catch {
    // Resolved again on first use; a gated command refuses if it still fails.
  }
  // Not awaited: the first Bash call waits on it instead of the session start.
  baseState.ownRead ??= readOwnAliases($);
  try {
    await $.tool.register({
      name: 'status',
      description:
        "review-cycle's view of the working tree: which changed paths a reviewer has seen, which were edited after the last review or never reviewed, and whether a push or a pull request may run now: below the user's stop-before setting (mayPush and the others), or by a standing grant act_on gave (consent.standing). With rollup: true it adds rounds, cycles, unasked and legSpend, which a review does not need: `unasked` lists the newest steps the user's settings let run without their asking (step, the stop-before setting and its source, and for a push prUpdates let through, that setting and the pull request), oldest first, and `unaskedLost` how many this load could not keep; `rounds` counts the trees reviewed for each recent push, confirmation passes included; `cycles` totals the review cycles whose summaries this repository kept: their loop iterations, how they ended, the findings fixed and deferred by leg and by side of Phase 6's bar, how many later findings the cycles' own fixes caused, what the cycles that stated a cost spent (minutes, leg runs, subagent tokens, the legs' steps and token counts, Codex tokens), and the newest cycles one by one with their commit, cost and findings. `legSpend` lists each reviewer leg's model calls since the last kept summary, by agent id: its steps and the input, cache-write, cache-read and output tokens they used. Given a review round's `findings` and `since`, the tree the cycle's first round reviewed, `ownWork` counts those the cycle's own fixes caused, by the lines the fixes changed since then, and `hold` says to apply none of them. Read-only.",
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
  await registerReply($);
  await registerActOn($);
  return next(e);
}

async function onStatus(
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
    status.snapshot = await snapshotOf(gitOf($), root.top, head, tree);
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
        void keep($);
      }
      const own = await ownWorkFor($, e.since, e.findings, e.confirmation).catch(
        (error: unknown) => ({ error: messageOf(error) }),
      );
      status.ownWork = own;
      reviewState.hint.held = 'hold' in own && own.hold;
      // A cycle with no round kept has nothing to hold.
      if (reviewState.hint.held && !reviewState.held && reviewState.roundTrees.length > 0) {
        reviewState.held = true;
        void keep($);
      }
    }
    if (c === null) status.error = `could not diff the working tree${diffError}`;
  } catch (error) {
    status.error = error instanceof Error ? error.message : String(error);
  }
  return { result: JSON.stringify(status, null, 2) };
}

// A tool that can change files makes the hint line's count worth reading again.
function staled<E>(e: E): E {
  reviewState.hint.stale = true;
  return e;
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

function onStatusOff(
  _$: $,
  _e: Input<StatusHook>,
  _next: NextOf<StatusHook>,
): ReturnType<StatusHook> {
  return {
    result:
      "review-cycle's Review gate and Publish gate are both switched off in /config, so nothing is gated.",
  };
}

function onConfigSet($: $, e: Input<ConfigHook>, next: NextOf<ConfigHook>): ReturnType<ConfigHook> {
  if (e.origin?.kind !== 'composer') {
    return { deny: "review-cycle's settings are changed only by the user in /config." };
  }
  return e.key === 'review-cycle.nudge' ? nudgeSet($, e, next) : next(e);
}

// The local settings file can keep the nudge on whatever this value says, so
// what is owed goes only when the nudge is off once every setting is read.
async function nudgeSet(
  $: $,
  e: Input<ConfigHook>,
  next: NextOf<ConfigHook>,
): Promise<Output<ConfigHook>> {
  const r = await next(e);
  if (r.deny !== undefined) return r;
  reviewState.nudge = r.value !== false;
  if (reviewState.owed !== null && !(await nudgeWanted($))) reviewState.owed = null;
  return r;
}

export const register: Register = (on, options) => {
  const gates = gatesOf(options);
  baseState.gates = gates;
  publishState.stopBefore = stopBeforeOf(options.stopBefore);
  publishState.stopBeforeRetired = retiredOf(options.stopBefore);
  publishState.prUpdates = prUpdatesOf(options.prUpdates);
  reviewState.nudge = options.nudge !== false;
  publishState.unaskedNotice = options.unaskedNotice === true;
  on('config.set', { key: 'review-cycle.enabled' }, onConfigSet);
  on('config.set', { key: 'review-cycle.publish' }, onConfigSet);
  on('config.set', { key: 'review-cycle.stopBefore' }, onConfigSet);
  on('config.set', { key: 'review-cycle.prUpdates' }, onConfigSet);
  on('config.set', { key: 'review-cycle.nudge' }, onConfigSet);
  on('config.set', { key: 'review-cycle.unaskedNotice' }, onConfigSet);
  on('session.start', onSessionStart);
  // `/clear` and a resume end the session without a fresh session.start.
  on('session.end', async ($, e, next) => {
    // After a reload, take the record back first, or it would restore what this clears.
    if (baseState.gates.review || baseState.gates.publish) await recallOnce($);
    reviewState.reviewing = null;
    // A new turn object, as a new message makes: nudgeReview tells them apart by identity.
    reviewState.turn = { ...reviewState.turn };
    // No message of the old conversation is left for act_on to quote.
    publishState.said = { text: '', before: '', origin: null };
    publishState.lastAnswer = '';
    // A fresh conversation may start something else, so an epic job ends here too.
    publishState.mandate = null;
    publishState.grants = [];
    void keep($);
    return next(e);
  });
  on('tool.call', { tool: 'mcp__review-cycle__ledger' }, onLedger);
  on('tool.call', { tool: 'mcp__review-cycle__ledger_record' }, onLedgerRecord);
  on('tool.call', { tool: 'mcp__review-cycle__scratch' }, keptScratch);
  on('tool.call', { tool: 'mcp__review-cycle__sweep' }, keptSweep);
  on('tool.call', { tool: 'mcp__review-cycle__codex_log' }, onCodexLog);
  on('tool.call', { tool: 'mcp__review-cycle__codex_command' }, onCodexCommand);
  on('tool.call', { tool: 'mcp__review-cycle__tier' }, onTier);
  on('tool.call', { tool: SUMMARY_TOOL }, onSummary);
  on('ui.render', { component: 'ToolUse' }, (_$, e, next) =>
    e.props.tool === SUMMARY_TOOL
      ? next({ ...e, props: { ...e.props, input: summaryHeader(e.props.input) } })
      : next(e),
  );
  on('tool.call', { tool: 'Skill' }, onSubagentSkill);
  on('skill.prompt', { skill: 'review-cycle:review' }, onReviewSkill);
  on('skill.prompt', { skill: 'review-cycle:review-pr' }, onReviewSkill);
  on('session.compact', onCompact);
  const { review, publish } = gates;
  if (!review && !publish) {
    // The status tool stays registered from before the switch; say why it is idle.
    on('tool.call', { tool: 'mcp__review-cycle__status' }, onStatusOff);
    return;
  }
  on('prompt.submit', keptPromptSubmit);
  // Reviewer legs are recorded with the Review gate off too, so a review then
  // counts once it is on, and the summary and status still read them.
  on('agent.spawn', keptAgentSpawn);
  // A leg's notification reports only its final context; its spend is each
  // step's usage, summed here.
  on('turn.step', async function* ($, e, next) {
    const r = yield* next(e);
    const leg = e.agentId === undefined ? undefined : reviewState.legs.get(e.agentId);
    const spent = leg && r.usage && spentWith(leg.spend ?? NO_SPEND, r.usage);
    // A count off the API's shape would make the kept record one isKept refuses.
    if (leg && spent && isSpend(spent)) {
      leg.spend = spent;
      void keep($);
    }
    return r;
  });
  on('turn.complete', keptTurnComplete);
  on('tool.call', { tool: 'Skill' }, keptSkill);
  on('tool.call', { tool: 'Bash' }, keptBash).catch(onBashError);
  on('tool.call', { tool: MCP_GITHUB }, keptGithubTool).catch(onGithubToolError);
  on('tool.call', { tool: 'Bash' }, ($, e, next) =>
    onBashEdits($, e, next, (agentId) => runningLeg(agentId) !== null),
  );
  if (review) {
    on('tool.call', { tool: 'Bash' }, (_$, e, next) => next(staled(e)));
    on('tool.call', { tool: 'Edit' }, (_$, e, next) => next(staled(e)));
    on('tool.call', { tool: 'Write' }, (_$, e, next) => next(staled(e)));
    on('tool.call', { tool: 'NotebookEdit' }, (_$, e, next) => next(staled(e)));
    on('ui.render', { component: 'PromptHint' }, (_$, e, next) => {
      const reviewing = [...reviewState.legs.values()].some((l) => l.counts && !l.done);
      const tail = withTail(e.props.tail, hintTail({ ...reviewState.hint, reviewing }));
      return next(tail === e.props.tail ? e : { ...e, props: { ...e.props, tail } });
    });
    on('tool.call', { tool: 'Agent' }, onAgentCall);
    on('tool.call', { tool: 'SendMessage' }, onSendCall);
    on('tool.call', { tool: 'Edit' }, onEditContained);
    on('tool.call', { tool: 'Write' }, onWriteContained);
  }
  on('tool.call', { tool: 'Edit' }, onEdit).catch(onEditError);
  on('tool.call', { tool: 'Write' }, onWrite).catch(onWriteError);
  if (review) on('tool.call', { tool: 'NotebookEdit' }, onNotebookEdit);
  on('tool.call', { tool: 'Monitor' }, onMonitor).catch(onMonitorError);
  on('tool.call', { tool: 'mcp__review-cycle__status' }, onStatus);
  on('tool.call', { tool: 'mcp__review-cycle__act_on' }, onActOn).catch(onActOnError);
  on('tool.call', { tool: 'mcp__review-cycle__consent_misread' }, onConsentMisread).catch(
    onConsentMisreadError,
  );
  on('tool.call', { tool: 'mcp__review-cycle__threads' }, onThreads);
  on('tool.call', { tool: 'mcp__review-cycle__reply' }, onReply);
};
