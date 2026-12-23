export type RunStatus = 'queued' | 'running' | 'done';

export type AppRun = { app: number | null; name: string; url: string } & (
  | { status: 'running' }
  | { status: 'done'; conclusion: string | null; took: number | null }
);

export type Job = {
  name: string;
  status: RunStatus;
  conclusion: string | null;
  url: string;
  isRequired: boolean;
};

export type Workflow = {
  id: number;
  name: string;
  status: RunStatus;
  conclusion: string | null;
  // The run's creation, which a re-run keeps from its first attempt.
  startedAt: string;
  isRerun: boolean;
  // The run's attempt, 1 for the first: a re-run keeps the run's URL.
  attempt: number;
  // The run's id, which asks GitHub when a re-run's attempt started.
  runId?: number;
  url: string;
  jobs: Job[];
};

export type Runs = { workflows: Workflow[]; isTruncated: boolean };

export type Commit = { oid: string; parents: string[]; runs: Runs };

// A github/gh-stack stack: its number, the branch its bottom layer merges
// into, and its layers' pull request numbers, bottom first.
// `merged` lists the layers the stacks API reports merged; it keeps them in `layers`.
export type Stack = { number: number; trunk: string; layers: number[]; merged?: number[] };

// A comment or review on a pull request by someone other than the viewer.
export type Activity = {
  author: string;
  at: string;
  url: string;
  did: string;
  isBot: boolean;
  isReview: boolean;
  // A bot's comment that asks nothing of anyone: a release tool's plan, or a
  // reviewer saying it has started.
  isNotice: boolean;
  // A bot's review that opens by saying it found nothing.
  isClean: boolean;
  // A review's opening line, when it has a body and is not clean: Pullfrog
  // approves with findings under it, so an approval alone says nothing.
  notes?: string;
  // The commit a review was given on.
  commit?: string;
};

export type Pull = {
  number: number;
  title: string;
  url: string;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  isDraft: boolean;
  merge: string;
  review: string | null;
  workflows: Workflow[];
  // Some check on the head commit is required, from a workflow or an App.
  isGated: boolean;
  // A required check from a GitHub App has not finished.
  isRequiredPending: boolean;
  // The required checks from GitHub Apps that finished without passing, and the
  // required commit statuses that failed. `app` is the App's id, which tells
  // apart two Apps naming a check alike; null for a commit status.
  failedApps: { app: number | null; name: string; url: string; stale?: true }[];
  // The checks from GitHub Apps the merge does not wait on, such as an AI
  // reviewer's, once started; `took` is how long a finished one ran, in ms.
  // Unset in a pull saved before it was read.
  appRuns?: AppRun[];
  // The head commit has more check suites than one read returns.
  isTruncated: boolean;
  // The branch merged into, and once merged, when and the merge commit's runs.
  base: string;
  // The branch and repository it merges from, which a push line of it matches.
  head?: { branch: string; repo: string };
  mergedAt: string | null;
  mergeRuns: Runs | null;
  mergeOid?: string;
  // The head commit an open pull request's `workflows` ran on.
  headOid?: string;
  // Set when `mergeRuns` holds later trunk commits' runs: one later commit's
  // in place of none (`isLater`), newer passing runs of `since`, the runs of
  // `replaced` a later commit's run cancelled, or more than one of these.
  followed?: { isLater: boolean; since: string[]; replaced?: string[] };
  // The stack it is a layer of, null in none, unset until GitHub's stacks API
  // answers; `stackAt` is when it was asked, so a `gh stack` command since
  // has it asked again.
  stack?: Stack | null;
  stackAt?: number;
  // `stack` was answered on a read that found it merged.
  stackMerged?: boolean;
  // The nearest open layer below that is not ready, by place in the stack;
  // a stack merge of this layer would merge it too.
  below?: { at: number; of: number };
  // The latest comments and reviews by others, oldest first; null when the
  // reply lacks the viewer or either list.
  activity: Activity[] | null;
  // The newest comment or review in the window, the viewer's included.
  activityAt: string | null;
};

// A pull request the band follows, as the last poll left it. A push Claude
// made to a branch with no open pull request has `push` and number 0, and its
// `pull` reads as a merge into that branch at the push.
export type Watch = {
  host: string;
  repo: string;
  number: number;
  url: string;
  push?: { branch: string; pushedAt: number };
  pull?: Pull;
  error?: string;
  checkedAt: number;
  // What the line last said, so a toast fires once per change.
  shown?: string;
  // When `shown` last changed, so a line long the same is read less often.
  shownAt?: number;
  // Reads in a row that failed, a rate limit and an unreachable GitHub aside.
  failures?: number;
  // A read since the last good one was refused by GitHub, so a later failure of
  // another kind does not let an unread push leave quietly. Cleared with `failures`.
  refused?: boolean;
  // Reads in a row on its host that could not reach GitHub.
  offline?: number;
  // When the rate limit pausing its host ends, until a read of its own.
  limitedUntil?: number;
  // The conditions Claude has been told of, so each is told once while it lasts.
  told?: string[];
  // The comments and reviews heard, and the newest time at the first read,
  // which hears without telling: older ones are history.
  // `streak` counts the reads in a row whose only news was comments and reviews.
  heard?: { since: string | null; keys: string[]; streak?: number };
};

// News that a later read can show has ended while a turn held it.
export type NewsKind = 'conflicts' | 'behind';

export type Held = {
  id: string;
  label: string;
  url: string;
  news: string[];
  // The kind of each line in `news` that has one, by its text; a line saved
  // without one is delivered as it stands.
  kinds?: Record<string, NewsKind>;
  ready: string | null;
  // `ready` tells Claude to ask about the merge, so it wakes Claude rather than waiting.
  isAsk?: boolean;
  // News of nothing wrong, which no asked wake covers and no resume tells again.
  clean?: string[];
  // A release tool's version pull request, whose merge is the release.
  isRelease?: boolean;
};

declare module 'claude-code' {
  interface PluginState {
    'pr-watch': {
      watches: Watch[];
      // The last successful run's length in ms, by `<host>/<workflow id>`; 0
      // when the workflow has none. Also a re-run attempt's start in ms, by
      // `<host>/run/<run id>/<attempt>`.
      estimates: Record<string, number>;
      now: number;
      // On the host, so a reload mid-turn keeps held news already saved as told.
      turn: { isTurning: boolean; held: Held[] };
      // Watch ids, kept apart from the watch so a read in flight cannot drop one.
      ownMerges: string[];
      // Ids of the pull requests Claude opened in this session; kept apart for
      // the same reason.
      ownPulls: string[];
      // Watch ids whose ready line and passed checks wake Claude, as the watch
      // tool was asked; kept apart for the same reason.
      wakeAsked: string[];
      // News kept from Claude until the person's next prompt carries it.
      quiet: Held[];
      // The session id whose saved watches were restored.
      restored: string | null;
    };
  }
}
