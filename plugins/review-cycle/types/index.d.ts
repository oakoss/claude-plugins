// What the gate remembers for the session, kept in the host's state so a
// reload of the module (a saved hooks file, a /config change) keeps it. The
// shapes repeat the hooks' own types, since a contract imports nothing;
// review/state.ts and publish/state.ts check each against their own types for
// exact equality.

// A reviewer leg as kept across a reload: its budget timer is re-armed from
// `spawnedAt`.
export type KeptLeg = {
  type: string;
  counts: boolean;
  spawnTree: string | null;
  // The review base as the leg started, which its scope was read from.
  spawnBase?: string;
  // The branch checked out as the leg started, which its review is filed under.
  spawnBranch?: string | null;
  // The worktree the leg was given, which it stays contained to.
  spawnTop?: string;
  done: boolean;
  capped: boolean;
  counted: boolean;
  spawnedAt: number;
  // Where the run it is on, or its next answer's, starts; null once its cycle
  // was left without a summary, whose cost the leg adds nothing to.
  runFrom: number | null;
  // It ended without answering, and its run was counted as untimed.
  isLost: boolean;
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

// What a cycle's legs took: when each run started and ended, the runs whose
// end was not seen, and what every step cost.
export type KeptTook = Readonly<{
  runs: readonly (readonly [number, number])[];
  untimed: number;
  spend: KeptSpend;
}>;

// What a standing grant covers, as consent.ts's Grant.
export type KeptGrant = Readonly<{
  push: 'none' | 'push' | 'lease' | 'bare';
  pushNamed: readonly string[];
  pr: boolean;
  prDoes: readonly ('open' | 'ready' | 'revert')[];
  merge: boolean;
  mergeNamed: readonly string[];
  mergeStack: readonly string[];
  approve: boolean;
  release: boolean;
  releaseNamed: readonly string[];
  comment: boolean;
}>;

// What the review gate remembers.
export type KeptReview = {
  reviews: {
    type: string;
    trees: readonly [string, string];
    reviewedPaths: readonly string[];
    branch?: string | null;
    published?: true;
  }[];
  legs: [string, KeptLeg][];
  round: { tree: string; n: number; first: string; counted: boolean } | null;
  // The latest message's turn, until the next message or the session ends.
  turn: {
    tree: string | null;
    nudged: boolean;
    prWindow: boolean;
  };
  dropped: { agentId: string; text: string; old: boolean }[];
  capped: string[];
  scratch: string[];
  reviewerChanges: string[];
  reviewing: string | null;
  // Each round's spawn tree since the cycle's churn began, and its session.
  roundTrees: string[];
  churnSession: string | null;
  held: boolean;
  took: KeptTook;
};

// A grant act_on gave, as standing.ts's StandingGrant.
export type KeptStanding = Readonly<{
  id: string;
  record: string;
  step:
    | 'merge'
    | 'release'
    | 'push'
    | 'force-push'
    | 'pr'
    | 'push-pr'
    | 'approve'
    | 'stack'
    | 'comment'
    | 'delete'
    | 'force-push-bare'
    | 'stack-push'
    | 'stack-submit'
    | 'merge-release'
    | 'push-tag'
    | 'force-push-tag';
  grant: KeptGrant;
  refs: readonly string[];
  targets: readonly string[];
  quote: string;
  at: number;
  // The message count it was granted at.
  message: number;
  // A stop word since: it covers nothing until a grant covering it releases it.
  held: boolean;
  // Its top-level comment posted: it covers replies on review threads alone.
  commented?: true;
  // A ship's stack push ran: it covers the rest of the ship alone.
  pushed?: true;
  // The remote a push, delete or tag grant's question named.
  remote?: string;
}>;

// What the publish gate remembers.
export type KeptPublish = {
  // What act_on granted, until it has run, is taken back, or the session ends.
  grants: KeptStanding[];
  messages: number;
  lastAnswer: string;
  // The epic a typed /pr-kit:do-epic started a job on, until the next turn.
  mandate: Readonly<{ epic: string }> | null;
  pushed: [string, string][];
};

declare module 'claude-code' {
  interface PluginState {
    'review-cycle': {
      // Each null until its gate first keeps its record.
      gate: Shaped<KeptReview | null>;
      publish: Shaped<KeptPublish | null>;
    };
  }
}
