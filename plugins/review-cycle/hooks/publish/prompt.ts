import type { HookFor, MatchedHook } from 'claude-code';

import type { $, Input, NextOf, Output } from '../base/engine';
import { stopWordIn } from './act-on';
import { mandateAfter } from './exact';
import { offerQuestion, UNLED } from './offers';
import { consentOf, ownWords } from './reading';
import { publishState } from './state';

type OfferHook = MatchedHook<'tool.call', { tool: 'mcp__review-cycle__offer' }>;
type PromptEvent = Input<HookFor<'prompt.submit'>>;

export function onOffer(_$: $, e: Input<OfferHook>, _next: NextOf<OfferHook>): Output<OfferHook> {
  const offer = offerQuestion(e);
  if ('error' in offer) return { result: `review-cycle: no question: ${offer.error}` };
  return {
    result: `End your answer with this line, word for word, ${UNLED}: ${offer.question}`,
  };
}

// What the publish gate takes from a message the user typed: it counts, it is
// what they said, and it may start or end an epic job. Returns the event with
// any note it owes, and what the message's consent is read from.
export function heardPrompt(e: PromptEvent): { e: PromptEvent; typed: string; before: string } {
  publishState.messages++;
  const typed = ownWords(e.text);
  const before = publishState.lastAnswer;
  publishState.said = { text: typed, before, origin: e.origin.kind };
  publishState.mandate = mandateAfter(publishState.mandate, e.command, e.turnId === undefined);
  const notes: string[] = [];
  if (e.command?.name === 'pr-kit:do-epic' && publishState.mandate === null) {
    notes.push(
      `review-cycle: /pr-kit:do-epic was typed with ${JSON.stringify(e.command.args.trim())}, which is not an epic id, so no job started and pushes and pull requests follow the stop-before setting. Tell the user.`,
    );
  }
  const stop = publishState.grants.length > 0 ? stopWordIn(typed) : null;
  if (stop !== null) {
    publishState.grants = publishState.grants.map((g) => ({ ...g, held: true }));
    const held = publishState.grants.map((g) => `${g.step} on "${g.quote}"`).join('; ');
    notes.push(
      `review-cycle: the user's message says "${stop}", so the standing grants (${held}) are held. Call mcp__review-cycle__act_on with cancel: true if they are stopping; a grant you make from this message releases only the held ones of its step whose targets it names.`,
    );
  }
  if (notes.length === 0) return { e, typed, before };
  return { e: { ...e, context: [...(e.context ?? []), ...notes] }, typed, before };
}

// A fresh message replaces what the last one granted; a prompt queued into a
// running turn leaves that turn's consent as it is.
export function answerPrompt(typed: string, before: string): void {
  publishState.answer = consentOf(typed, before);
}

// The main session's answer, which the next message's consent is read against.
export function answeredTurn(e: Input<HookFor<'turn.complete'>>): void {
  if (!e.agentId) publishState.lastAnswer = e.answer;
}
