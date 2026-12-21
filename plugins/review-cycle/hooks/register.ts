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
import { ensureRoot, type $, type Input, type NextOf, type Output } from './base/engine';
import { MCP_GITHUB } from './base/github';
import { readOwnAliases } from './base/shell/aliases-io';
import { baseState, HUMAN } from './base/state';
import { gatesOf } from './base/switches';
import { onBash, onBashError, onGithubTool, onGithubToolError } from './bash';
import {
  onActOn,
  onActOnError,
  onConsentMisread,
  onConsentMisreadError,
  registerActOn,
} from './publish/act-on-io';
import { endUnaskedTurn } from './publish/consent-check';
import { clearPublish, keepPublish, recallPublish } from './publish/keep';
import { retiredOf, stopBeforeOf } from './publish/ladder';
import { prUpdatesOf } from './publish/pr-updates';
import { answeredTurn, heardPrompt } from './publish/prompt';
import { isAutomation } from './publish/reading';
import { onReply, onThreads, registerReply } from './publish/reply';
import { publishState } from './publish/state';
import { onCodexCommand, onCodexLog, registerCodexLog } from './review/codex-io';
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
import { onScratch, onSweep, registerScratch } from './review/scratch';
import { onCompact, onReviewSkill, onSkill, onSubagentSkill } from './review/skills';
import { isSpend, NO_SPEND, spentWith } from './review/spend';
import { anyInFlight, claimChurn, leaveWorktree, reviewState, runningLeg } from './review/state';
import { recallMovedReviews } from './review/stored-reviews-io';
import { SUMMARY_TOOL, summaryHeader } from './review/summary';
import { onSummary, registerSummary } from './review/summary-io';
import { onTier, registerTier } from './review/tier-io';
import { onStatus, onStatusOff, registerStatus } from './status';

// Each gate keeps its own record; a hook here that changes either keeps both.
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
  if (isAutomation(typedEvent.text)) {
    if (typedEvent.turnId === undefined) publishState.said = { text: '', before: '', origin: null };
    return next(typedEvent);
  }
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
  answeredTurn(e, e.turnId === automationTurn);
  if (!e.agentId) automationTurn = undefined;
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
      : reviewState.hint.stale || anyInFlight();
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
    await recallMovedReviews($);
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
    await recallMovedReviews($);
    return await onGithubTool($, e, next);
  } finally {
    void keep($);
  }
}

async function keptStatus($: $, e: Args<typeof onStatus>[1], next: Args<typeof onStatus>[2]) {
  await recallMovedReviews($);
  return onStatus($, e, next);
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
  await registerStatus($);
  await registerReply($);
  await registerActOn($);
  return next(e);
}

// A tool that can change files makes the hint line's count worth reading again.
function staled<E>(e: E): E {
  reviewState.hint.stale = true;
  return e;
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

let automationTurn: string | undefined;

export const register: Register = (on, options) => {
  const gates = gatesOf(options);
  baseState.gates = gates;
  baseState.rootMoves = [leaveWorktree];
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
  on('turn.start', (_$, e, next) => {
    if (!e.agentId) {
      automationTurn = isAutomation(e.text) ? e.turnId : undefined;
      if (automationTurn) publishState.said = { text: '', before: '', origin: null };
    }
    return next(e);
  });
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
      const reviewing = anyInFlight();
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
  on('tool.call', { tool: 'mcp__review-cycle__status' }, keptStatus);
  on('tool.call', { tool: 'mcp__review-cycle__act_on' }, onActOn).catch(onActOnError);
  on('tool.call', { tool: 'mcp__review-cycle__consent_misread' }, onConsentMisread).catch(
    onConsentMisreadError,
  );
  on('tool.call', { tool: 'mcp__review-cycle__threads' }, onThreads);
  on('tool.call', { tool: 'mcp__review-cycle__reply' }, onReply);
};
