import type { PromptOrigin } from 'claude-code';

import type { Repo } from './git';
import type { Gates } from './switches';

export const HUMAN = new Set<PromptOrigin['kind']>(['composer', 'bridge', 'sdk']);

// What both gates read and nothing keeps across a reload.
export type BaseState = {
  // undefined until resolved; null when the session is not in a repository.
  root: Repo | null | undefined;
  // The session root `root` was resolved from; EnterWorktree moves it.
  rootAt: string | undefined;
  // Run with the new worktree's tree, null when unread, when the session moves
  // to another worktree, before anything reads the new root.
  rootMoves: ((tree: string | null) => void)[];
  // The user's shell aliases, which the Bash tool expands.
  shellAliases: Map<string, string>;
  aliasError: string | null;
  // Whether the agent has been told the aliases could not be read.
  aliasErrorShown: boolean;
  aliasesLoaded: boolean;
  // The session-start read of the user's aliases; its error, or null.
  ownRead: Promise<string | null> | undefined;
  // The switches in /config; with both off the ledger is still served.
  gates: Gates;
};

export const baseState: BaseState = {
  root: undefined,
  rootAt: undefined,
  rootMoves: [],
  shellAliases: new Map(),
  aliasError: null,
  aliasErrorShown: false,
  aliasesLoaded: false,
  ownRead: undefined,
  gates: { review: true, publish: true, publishFollows: true },
};
