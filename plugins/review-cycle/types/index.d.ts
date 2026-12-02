// What the gate remembers for the session, kept in the host's state so a
// reload of the module (a saved hooks file, a /config change) keeps it. The
// shapes repeat the hooks' own types, since a contract imports nothing;
// register.ts checks each against its own type for exact equality.

export type KeptStep = 'push' | 'pr' | 'merge' | 'approve' | 'release' | 'comment';

// A reviewer leg as kept across a reload: its budget timer is re-armed from
// `spawnedAt`.
export type KeptLeg = {
  type: string;
  counts: boolean;
  spawnTree: string | null;
  // The review base as the leg started, which its scope was read from.
  spawnBase?: string;
  done: boolean;
  capped: boolean;
  counted: boolean;
  spawnedAt: number;
  // What the leg's model calls cost, summed as they answer; absent on a leg
  // kept before it was recorded.
  spend?: KeptSpend;
};

// Token counts as the API reports them, summed over a leg's steps.
export type KeptSpend = {
  steps: number;
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
};

// What the user's latest message granted, as consent.ts's Grant.
export type KeptGrant = Readonly<{
  commit: boolean;
  finish: readonly ('merge' | 'cherry-pick' | 'revert' | 'rebase')[];
  push: 'none' | 'push' | 'lease' | 'bare';
  pushNamed: readonly string[];
  pr: boolean;
  merge: boolean;
  mergeNamed: readonly string[];
  autoMerge: boolean;
  readyNamed: readonly string[];
  readyRelease: boolean;
  readyMain: boolean;
  mergeStack: readonly string[];
  approve: boolean;
  release: boolean;
  releaseNamed: readonly string[];
  comment: boolean;
}>;

export type Kept = {
  reviews: { type: string; trees: readonly [string, string]; reviewedPaths: readonly string[] }[];
  legs: [string, KeptLeg][];
  // The latest message and what it granted, until the next message or the session ends.
  message: {
    tree: string | null;
    nudged: boolean;
    prWindow: boolean;
    grant: KeptGrant;
    pointed: { named: readonly string[]; answer: readonly string[]; unplaced: boolean };
  };
  messages: number;
  lastAnswer: string;
  // `Miss` in hooks/register.ts.
  misses: {
    message: string;
    offer: string;
    steps: KeptStep[];
    refusal: string;
    kind: 'refused' | 'model';
    saved: boolean;
    key: string | null;
  }[];
  dropped: { agentId: string; text: string; old: boolean }[];
  capped: string[];
  scratch: string[];
  reviewerChanges: string[];
  // `HoldState` in hooks/consent/hold.ts.
  hold: Readonly<{
    floor: Readonly<{ step: KeptStep; how: 'mentioned' | 'declined' }>;
    declined: Readonly<{ step: KeptStep; how: 'mentioned' | 'declined' }> | null;
  }> | null;
  // The epic a "do epic <id>" message started a job on, until a hold ends it.
  mandate: Readonly<{ epic: string }> | null;
  roundsFrom: number;
  pushed: [string, string][];
  reviewing: string | null;
};

declare module 'claude-code' {
  interface PluginState {
    'review-cycle': {
      // null until the gate first keeps its record.
      gate: Shaped<Kept | null>;
    };
  }
}
