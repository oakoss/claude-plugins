import type { HookFor, MatchedHook } from 'claude-code';

import { ensureRoot, gitOf, type $, type Input, type NextOf, type Output } from '../base/engine';
import { worktreeTree } from '../base/git';
import { HUMAN } from '../base/state';
import { recallReview } from '../review/keep';
import { reminderFor } from '../review/nudge-io';
import { reviewState } from '../review/state';
import { mandateAfter } from './exact';
import { recallPublish } from './keep';
import { offerQuestion, UNLED } from './offers';
import { consentOf, ownWords } from './reading';
import { publishState } from './state';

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
  await recallPublish($);
  await recallReview($);
  let e = typedEvent;
  if (HUMAN.has(e.origin.kind)) {
    publishState.messages++;
    const typed = ownWords(e.text);
    const before = publishState.lastAnswer;
    publishState.said = { text: typed, before, origin: e.origin.kind };
    publishState.mandate = mandateAfter(publishState.mandate, e.command, e.turnId === undefined);
    if (e.command?.name === 'pr-kit:do-epic' && publishState.mandate === null) {
      const note = `review-cycle: /pr-kit:do-epic was typed with ${JSON.stringify(e.command.args.trim())}, which is not an epic id, so no job started and pushes and pull requests follow the stop-before setting. Tell the user.`;
      e = { ...e, context: [...(e.context ?? []), note] };
    }
    // A prompt queued into a running turn leaves that turn's consent, its
    // review-pr run and its starting tree as they are. Updated in place:
    // nudgeReview tells a new message's turn from this one by identity.
    if (e.turnId !== undefined) {
      // An owed reminder already covers this turn's changes.
      reviewState.turn.nudged = reviewState.owed !== null;
    } else {
      let tree: string | null = null;
      try {
        const root = await ensureRoot($);
        if (root !== null) tree = await worktreeTree(gitOf($), root.top);
      } catch {
        // No starting tree means no nudge this message; the commit gate still holds.
      }
      // Read after the awaits, so a reminder armed meanwhile rides on this prompt.
      const owed = reviewState.owed;
      const reviews = e.command?.name === 'review-cycle:review';
      // A slash command may never reach the agent, so the reminder waits for
      // the next message; typing the review skill is the review itself.
      const waits = owed !== null && e.command !== undefined && !reviews;
      publishState.answer = consentOf(typed, before);
      reviewState.turn = { tree, nudged: waits || reviews, prWindow: false };
      if (owed === null || waits) return next(e);
      const reminder = reviews ? null : await reminderFor($, owed.since, tree);
      const r = await next(
        reminder === null ? e : { ...e, context: [...(e.context ?? []), reminder] },
      );
      // Consumed once the prompt is accepted, and only if nothing has since
      // replaced or retired it: a refused or failed prompt leaves it owed.
      if (!('drop' in r && r.drop !== undefined) && reviewState.owed === owed)
        reviewState.owed = null;
      return r;
    }
  }
  return next(e);
}
