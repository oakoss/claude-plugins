import type { HookFor, MatchedHook } from 'claude-code';

import { NO_STANDING } from '../gate/gh-verdict';
import { worktreeTree } from '../gate/git';
import { reminderFor } from '../review/nudge-io';
import { ensureRoot, gitOf, type $, type Input, type NextOf, type Output } from '../state/engine';
import { HUMAN, state } from '../state/gate-state';
import { recallOnce } from '../state/keep';
import { mandateAfter } from './exact';
import { offerQuestion, UNLED } from './offers';
import { consentOf, ownWords, readMessage } from './reading';

type OfferHook = MatchedHook<'tool.call', { tool: 'mcp__review-cycle__offer' }>;

export function onOffer(_$: $, e: Input<OfferHook>, _next: NextOf<OfferHook>): Output<OfferHook> {
  const offer = offerQuestion(e);
  if ('error' in offer) return { result: `review-cycle: no question: ${offer.error}` };
  return {
    result: `End your answer with this line, word for word, ${UNLED}: ${offer.question}`,
  };
}

export async function onPromptSubmit(
  $: $,
  typedEvent: Input<HookFor<'prompt.submit'>>,
  next: NextOf<HookFor<'prompt.submit'>>,
): Promise<Output<HookFor<'prompt.submit'>>> {
  await recallOnce($);
  let e = typedEvent;
  if (HUMAN.has(e.origin.kind)) {
    state.messages++;
    const typed = ownWords(e.text);
    const reading = readMessage(typed, state.lastAnswer);
    state.said = { text: typed, before: state.lastAnswer, origin: e.origin.kind };
    state.hold = null;
    state.standing = NO_STANDING;
    state.mandate = mandateAfter(state.mandate, e.command, e.turnId === undefined);
    if (e.command?.name === 'pr-kit:do-epic' && state.mandate === null) {
      const note = `review-cycle: /pr-kit:do-epic was typed with ${JSON.stringify(e.command.args.trim())}, which is not an epic id, so no job started and pushes and pull requests follow the stop-before setting. Tell the user.`;
      e = { ...e, context: [...(e.context ?? []), note] };
    }
    // A prompt queued into a running turn leaves that turn's consent, its
    // review-pr run and its starting tree as they are. Updated in place:
    // nudgeReview tells a new message from this one by identity.
    if (e.turnId !== undefined) {
      // An owed reminder already covers this turn's changes.
      state.message.nudged = state.owed !== null;
    } else {
      let tree: string | null = null;
      try {
        const root = await ensureRoot($);
        if (root !== null) tree = await worktreeTree(gitOf($), root.top);
      } catch {
        // No starting tree means no nudge this message; the commit gate still holds.
      }
      // Read after the awaits, so a reminder armed meanwhile rides on this prompt.
      const owed = state.owed;
      const reviews = e.command?.name === 'review-cycle:review';
      // A slash command may never reach the agent, so the reminder waits for
      // the next message; typing the review skill is the review itself.
      const waits = owed !== null && e.command !== undefined && !reviews;
      state.message = { ...consentOf(reading), tree, nudged: waits || reviews, prWindow: false };
      if (owed === null || waits) return next(e);
      const reminder = reviews ? null : await reminderFor($, owed.since, tree);
      const r = await next(
        reminder === null ? e : { ...e, context: [...(e.context ?? []), reminder] },
      );
      // Consumed once the prompt is accepted, and only if nothing has since
      // replaced or retired it: a refused or failed prompt leaves it owed.
      if (!('drop' in r && r.drop !== undefined) && state.owed === owed) state.owed = null;
      return r;
    }
  }
  return next(e);
}
