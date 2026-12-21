import type { HookFor } from 'claude-code';

import type { Input } from '../base/engine';
import { stopWordIn } from './act-on';
import { mandateAfter } from './mandate';
import { ownWords } from './reading';
import { publishState } from './state';

type PromptEvent = Input<HookFor<'prompt.submit'>>;

// What the publish gate takes from a message the user typed: it counts, it is
// what act_on quotes, and it may start or end an epic job or hold the
// standing grants. Returns the event with any note it owes.
export function heardPrompt(e: PromptEvent): PromptEvent {
  publishState.messages++;
  const typed = ownWords(e.text);
  const running = e.turnId !== undefined;
  const queued = running && e.origin.kind !== 'composer' && e.origin.kind !== 'bridge';
  publishState.said = {
    text: typed,
    before: publishState.said.pending ?? publishState.lastAnswer,
    origin: e.origin.kind,
    queued,
  };
  if (!queued) publishState.lastAnswer = '';
  publishState.mandate = mandateAfter(publishState.mandate, e.command, !running);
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
      `review-cycle: the user's message says "${stop}", so the standing grants (${held}) are held. Call mcp__review-cycle__act_on with cancel: true if they are stopping; a grant you make from this message releases only the held ones of its step whose targets and pull request actions it names.`,
    );
  }
  if (notes.length === 0) return e;
  return { ...e, context: [...(e.context ?? []), ...notes] };
}

export function suspendQuote(): void {
  publishState.said = { ...publishState.said, stale: true };
}

export function answeredTurn(e: Input<HookFor<'turn.complete'>>): void {
  if (e.agentId) return;
  const { said, lastAnswer } = publishState;
  const pending = said.pending ?? lastAnswer;
  // Keep the pending question separate from a status-only answer.
  if (said.stale || said.pending) {
    publishState.said = {
      ...said,
      stale: false,
      pending:
        said.stale && !e.answer.includes('?') && pending.trimEnd().endsWith('?')
          ? pending
          : undefined,
    };
  }
  publishState.lastAnswer = e.answer;
}
