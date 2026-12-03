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
import { headOf, messageOf, reviewBaseRead, snapshotOf, worktreeTree } from './base/git';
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
import { covers, UNGRANTED } from './publish/consent';
import { permitted } from './publish/gh-verdict';
import { ladderOf, prUpdatesInForce } from './publish/judge';
import { clearPublish, keepPublish, recallPublish } from './publish/keep';
import { retiredOf, stopBeforeOf, where } from './publish/ladder';
import { OFFER_STEPS } from './publish/offers';
import { prUpdatesOf } from './publish/pr-updates';
import { answeredTurn, answerPrompt, heardPrompt, onOffer } from './publish/prompt';
import { onReply, onThreads, registerReply } from './publish/reply';
import { publishState } from './publish/state';
import { onCodexCommand, onCodexLog, registerCodexLog } from './review/codex-io';
import { coverageOf } from './review/coverage-git';
import { readCycles, rollupOf } from './review/cycles';
import { onEditContained, onNotebookEdit, onWriteContained } from './review/edit-containment';
import { clearReview, keepReview, recallReview } from './review/keep';
import { onLedger, onLedgerRecord, registerLedger } from './review/ledger/tools';
import { onAgentSpawn, onTurnComplete } from './review/legs';
import {
  freshTurn,
  nudgeWanted,
  queuedTurn,
  reminderFor,
  settleOwed,
  turnTree,
} from './review/nudge-io';
import { ownWorkFor } from './review/own-work-io';
import { readRounds, roundsOf } from './review/rounds';
import { onScratch, onSweep, registerScratch } from './review/scratch';
import { onCompact, onReviewSkill, onSkill, onSubagentSkill } from './review/skills';
import { isSpend, NO_SPEND, spentWith } from './review/spend';
import { reviewState, runningLeg } from './review/state';
import { SUMMARY_TOOL, summaryHeader } from './review/summary';
import { onSummary, registerSummary } from './review/summary-io';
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

// A message the user typed: the publish gate reads what it grants, the review
// gate what tree it starts from and whether it carries an owed reminder.
async function onPromptSubmit(
  $: $,
  typedEvent: Input<HookFor<'prompt.submit'>>,
  next: NextOf<HookFor<'prompt.submit'>>,
): Promise<Output<HookFor<'prompt.submit'>>> {
  await recallOnce($);
  if (!HUMAN.has(typedEvent.origin.kind)) return next(typedEvent);
  const { e, typed, before } = heardPrompt(typedEvent);
  const { review } = baseState.gates;
  if (e.turnId !== undefined) {
    if (review) queuedTurn();
    return next(e);
  }
  if (!review) {
    answerPrompt(typed, before);
    // A new turn still ends a review-pr run, so the next legs count.
    freshTurn(null, e.command?.name);
    return next(e);
  }
  const tree = await turnTree($);
  // Both after the await, so a reminder armed meanwhile rides on this prompt.
  answerPrompt(typed, before);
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
  await registerSummary($);
  // A new session owes no reminder for an old one's turns.
  reviewState.owed = null;
  await clearOffGates($);
  if (!baseState.gates.review && !baseState.gates.publish) return next(e);
  await recallOnce($);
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
        "review-cycle's view of the working tree: which changed paths a reviewer has seen, which were edited after the last review or never reviewed, and whether a push or a pull request may run now: below the user's stop-before setting, or granted by their yes to an offered question. `rounds` counts the trees reviewed for each recent push, confirmation passes included; `cycles` totals the review cycles whose summaries this repository kept: their loop iterations, how they ended, the findings fixed and deferred by leg and by side of Phase 6's bar, how many later findings the cycles' own fixes caused, what the cycles that stated a cost spent (minutes, leg runs, subagent tokens, the legs' steps and token counts, Codex tokens), and the newest cycles one by one with their commit, cost and findings. `legSpend` lists each reviewer leg's model calls since the last kept summary, by agent id: its steps and the input, cache-write, cache-read and output tokens they used. Given a review round's `findings` and `since`, the tree the cycle's first round reviewed, `ownWork` counts those the cycle's own fixes caused, by the lines the fixes changed since then, and `hold` says to apply none of them. Read-only.",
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
        },
      },
    });
  } catch {
    // The gate works without its status tool; the skill notes when it is missing.
  }
  try {
    await $.tool.register({
      name: 'offer',
      description:
        "Returns the one question to ask for a step you are about to offer the user, or that the gate refused (a push, force-push, remote branch delete, pull request, merge, stack merge or push, release, approval, or a reply to a pull request's review, resolving its threads included). End your answer with it, word for word, on a line of its own, with nothing after it and no line above it ending in ':' or ',': only the user's bare yes to that question grants the step, and nothing else they write does.",
      inputSchema: {
        type: 'object',
        properties: {
          step: { type: 'string', enum: [...OFFER_STEPS] },
          pulls: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Pull requests: "316", or "owner/name#53" in another repository. merge takes one or more; release, merge-release, approve, comment and stack (up to) one.',
          },
          method: { type: 'string', enum: ['merge', 'squash', 'rebase'] },
          branch: {
            type: 'string',
            description: 'For push, force-push, force-push-bare, delete and push-pr.',
          },
          remote: { type: 'string', description: 'For a push or delete; origin when left out.' },
          version: {
            type: 'string',
            description:
              'For a release with no pull request, push-tag or force-push-tag: its tag or <package>@<version>, "v0.25.0".',
          },
          versions: {
            type: 'array',
            items: { type: 'string' },
            description:
              'For a release of several at once, in place of version: one question, whose yes covers pushing each tag and creating each release.',
          },
        },
        required: ['step'],
      },
    });
  } catch {
    // Without the tool, offers are read from the answer's prose.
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
    legSpend: [...reviewState.legs].flatMap(([agentId, l]) =>
      l.spend === undefined ? [] : [{ agentId, type: l.type, ...l.spend }],
    ),
    reviewerChanges: reviewState.reviewerChanges,
    shellAliases: baseState.aliasError ?? baseState.shellAliases.size,
    review: gateStatus('review'),
    publish: gateStatus('publish'),
    pushRequested: covers(publishState.answer.grant, 'push'),
    prRequested: publishState.answer.grant.pr,
    error: null,
    worktreeTree: null,
  };
  const ladder = await ladderOf($);
  const may = permitted(publishState.answer.grant, ladder);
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
  status.commentRequested = publishState.answer.grant.comment;
  status.consent = await consentStatus($);
  try {
    const root = await ensureRoot($);
    if (!root) return { result: 'Not in a git repository; review-cycle gates nothing here.' };
    const head = await headOf(gitOf($), root.top);
    const tree = await worktreeTree(gitOf($), root.top);
    // A review shows the branch from where it left the default branch, and
    // coverage is read from there, so committed work counts too.
    // A base git cannot read leaves coverage unknown; the rest still holds.
    let c: Awaited<ReturnType<typeof coverageOf>> = null;
    try {
      const { base, fallback } = await reviewBaseRead(gitOf($), root.top);
      c = await coverageOf(gitOf($), root.top, base, tree, reviewState.reviews);
      status.reviewBase = base;
      if (fallback !== null) status.reviewBaseNote = fallback;
    } catch (error) {
      status.reviewBase = null;
      status.reviewBaseError = messageOf(error);
    }
    status.worktreeTree = tree;
    status.snapshot = await snapshotOf(gitOf($), root.top, head, tree);
    status.changed = c?.rows.length ?? null;
    status.uncovered = c ? uncoveredOf(c.rows) : null;
    status.unreadReviews = c?.unread ?? null;
    status.roundsSinceCommit = roundsOf(reviewState.reviews.slice(reviewState.roundsFrom));
    // The newest last: how many rounds each recent push took to converge.
    // Unreadable, it is null with the reason; the rest of the status still holds.
    try {
      const rounds = await within($, readRounds(storeOf($), root.common), 'reading review rounds');
      status.rounds = rounds.slice(-10);
    } catch (error) {
      status.rounds = null;
      status.roundsError = messageOf(error);
    }
    try {
      const cycles = await within($, readCycles(storeOf($), root.common), 'reading review cycles');
      status.cycles = rollupOf(cycles);
    } catch (error) {
      status.cycles = null;
      status.cyclesError = messageOf(error);
    }
    if (e.findings !== undefined) {
      status.ownWork = await ownWorkFor($, e.since, e.findings, e.confirmation).catch(
        (error: unknown) => ({ error: messageOf(error) }),
      );
    }
    if (c === null) status.error = 'could not diff the working tree';
  } catch (error) {
    status.error = error instanceof Error ? error.message : String(error);
  }
  return { result: JSON.stringify(status, null, 2) };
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
    publishState.answer = { ...UNGRANTED, unread: null, said: null };
    // The last offer does not outlast the conversation it was made in.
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
    on('tool.call', { tool: 'Edit' }, onEditContained);
    on('tool.call', { tool: 'Write' }, onWriteContained);
  }
  on('tool.call', { tool: 'Edit' }, onEdit).catch(onEditError);
  on('tool.call', { tool: 'Write' }, onWrite).catch(onWriteError);
  if (review) on('tool.call', { tool: 'NotebookEdit' }, onNotebookEdit);
  on('tool.call', { tool: 'Monitor' }, onMonitor).catch(onMonitorError);
  on('tool.call', { tool: 'mcp__review-cycle__status' }, onStatus);
  on('tool.call', { tool: 'mcp__review-cycle__offer' }, onOffer);
  on('tool.call', { tool: 'mcp__review-cycle__act_on' }, onActOn).catch(onActOnError);
  on('tool.call', { tool: 'mcp__review-cycle__consent_misread' }, onConsentMisread).catch(
    onConsentMisreadError,
  );
  on('tool.call', { tool: 'mcp__review-cycle__threads' }, onThreads);
  on('tool.call', { tool: 'mcp__review-cycle__reply' }, onReply);
};
