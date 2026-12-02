import type { PromptOrigin } from 'claude-code';

import type { Repo } from './git';

export const HUMAN = new Set<PromptOrigin['kind']>(['composer', 'bridge', 'sdk']);

// What both gates read and nothing keeps across a reload.
export type BaseState = {
  // undefined until resolved; null when the session is not in a repository.
  root: Repo | null | undefined;
  // The user's shell aliases, which the Bash tool expands.
  shellAliases: Map<string, string>;
  aliasError: string | null;
  // Whether the agent has been told the aliases could not be read.
  aliasErrorShown: boolean;
  aliasesLoaded: boolean;
  // The session-start read of the user's aliases; its error, or null.
  ownRead: Promise<string | null> | undefined;
  // False when the user switched the gate off; the ledger is still served.
  gateOn: boolean;
};

export const baseState: BaseState = {
  root: undefined,
  shellAliases: new Map(),
  aliasError: null,
  aliasErrorShown: false,
  aliasesLoaded: false,
  ownRead: undefined,
  gateOn: true,
};
