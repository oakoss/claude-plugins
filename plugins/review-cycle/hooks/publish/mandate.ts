// The epic job a typed /pr-kit:do-epic starts, which raises the ladder to merge.

import { EPIC_ID } from './consent';

export type Mandate = Readonly<{ epic: string }>;

// The job a typed message leaves running. Only the typed /pr-kit:do-epic
// starts one: prompt.submit carries a slash command as `command`, prose as
// none (measured on 2.1.334). Any other message that starts a turn ends it; one
// queued into the running turn does not.
export function mandateAfter(
  current: Mandate | null,
  command: { name: string; args: string } | undefined,
  startsTurn: boolean,
): Mandate | null {
  if (command?.name === 'pr-kit:do-epic') {
    const epic = /^#?(\S+)/.exec(command.args.trim())?.[1] ?? '';
    return EPIC_ID.test(epic) ? { epic } : null;
  }
  return startsTurn ? null : current;
}
