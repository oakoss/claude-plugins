// The gh calls pr-watch makes and what it reads from their output. Pure:
// register.tsx runs the commands.
import type {
  Activity,
  AppRun,
  Commit,
  Job,
  Pull,
  Runs,
  RunStatus,
  Stack,
  Workflow,
} from '../types';

// Whether a check is required is asked only of the head commit: the base
// branch's runs after a merge gate nothing.
const suites = (required: string, first = 100) => `checkSuites(first: ${first}) {
      pageInfo { hasNextPage }
      nodes {
        status conclusion app { databaseId }
        workflowRun { databaseId runAttempt createdAt url workflow { databaseId name } }
        checkRuns(first: 100) { nodes { name status conclusion detailsUrl startedAt completedAt ${required} } }
      }
    }`;

// The quota every query reports, shared with every other gh call the user makes.
const RATE = 'rateLimit { cost remaining limit resetAt }';

// An open pull request reads its head commit's runs, a merged one its merge
// commit's: each costs 1 point, both together 2. The latest comments and
// reviews, and who reads them: someone else's are news.
const pullQuery = (isMerged: boolean) => `query($o: String!, $r: String!, $n: Int!) {
  ${RATE}
  viewer { login }
  repository(owner: $o, name: $r) { pullRequest(number: $n) {
    number title url state isDraft mergeStateStatus reviewDecision baseRefName mergedAt
    headRefName headRepository { nameWithOwner }
    ${
      isMerged
        ? `mergeCommit { oid ${suites('')} }`
        : `commits(last: 1) { nodes { commit { oid ${suites('isRequired(pullRequestNumber: $n)')} } } }`
    }
    comments(last: 10) { nodes { author { login __typename } createdAt url body } }
    reviews(last: 10) { nodes { author { login __typename } submittedAt state url body } }
  } }
}`;

const PUSH_QUERY = `query($o: String!, $r: String!, $b: String!) {
  ${RATE}
  repository(owner: $o, name: $r) { nameWithOwner parent { nameWithOwner } ref(qualifiedName: $b) {
    target { ... on Commit { ${suites('')} } }
    associatedPullRequests(states: OPEN, first: 100) {
      nodes { number url repository { nameWithOwner } headRepository { nameWithOwner } }
    }
  } }
}`;

// 2 points, where 25 commits cost 5 (measured). A commit's committed time can
// precede its pull request's merge by a second, so the merge commit is found by
// oid, not `since`.
const TRUNK_QUERY = `query($o: String!, $r: String!, $b: String!) {
  ${RATE}
  repository(owner: $o, name: $r) { ref(qualifiedName: $b) {
    target { ... on Commit { history(first: 10) { nodes {
      oid parents(first: 2) { nodes { oid } } ${suites('', 20)}
    } } } }
  } }
}`;

function onHost(host: string): string[] {
  return host === 'github.com' ? [] : ['--hostname', host];
}

export function pullArgs(host: string, repo: string, number: number, isMerged = false): string[] {
  const [owner = '', name = ''] = repo.split('/');
  return [
    'gh',
    'api',
    'graphql',
    ...onHost(host),
    '-f',
    `query=${pullQuery(isMerged)}`,
    '-f',
    `o=${owner}`,
    '-f',
    `r=${name}`,
    '-F',
    `n=${number}`,
  ];
}

// A pull request's URL, state and merge time, as gh resolves a number, URL or
// branch.
export function viewArgs(pull: string, repo: string | null): string[] {
  return [
    'gh',
    'pr',
    'view',
    pull,
    ...(repo === null ? [] : ['--repo', repo]),
    '--json',
    'url,state,mergedAt',
  ];
}

function branchArgs(query: string, host: string, repo: string, branch: string): string[] {
  const [owner = '', name = ''] = repo.split('/');
  return [
    'gh',
    'api',
    'graphql',
    ...onHost(host),
    '-f',
    `query=${query}`,
    '-f',
    `o=${owner}`,
    '-f',
    `r=${name}`,
    '-f',
    `b=refs/heads/${branch}`,
  ];
}

export function pushArgs(host: string, repo: string, branch: string): string[] {
  return branchArgs(PUSH_QUERY, host, repo, branch);
}

export function trunkArgs(host: string, repo: string, branch: string): string[] {
  return branchArgs(TRUNK_QUERY, host, repo, branch);
}

// The github/gh-stack stacks a pull request belongs to.
export function stackArgs(host: string, repo: string, number: number): string[] {
  return [
    'gh',
    'api',
    ...onHost(host),
    '-X',
    'GET',
    `repos/${repo}/stacks`,
    '-f',
    `pull_request=${number}`,
  ];
}

// The first stack a pull request is a layer of; `pull_requests` lists the
// layers bottom first. Null for one in no stack. An error body, or a stack
// missing its number or a layer's, throws rather than read as no stack or
// shift every layer's place.
export function parseStack(stdout: string): Stack | null {
  const stacks = parse(stdout);
  if (!Array.isArray(stacks)) throw new TypeError('gh printed no list of stacks');
  if (stacks.length === 0) return null;
  const number = id(stacks[0]?.number);
  const trunk = str(stacks[0]?.base?.ref);
  const pulls = list(stacks[0]?.pull_requests);
  const layers = pulls.map((p) => id(p?.number));
  if (number === null || trunk === null || layers.includes(null)) {
    throw new Error('gh printed a stack without its number, trunk or layers');
  }
  const numbers = layers as number[];
  const merged = numbers.filter((_, i) => str(pulls[i]?.merged_at) !== null);
  return { number, trunk, layers: numbers, merged };
}

// Over three repositories' history, 10 runs predicted the next run as well as
// 20 or better; a median of 20 lagged a CI slowdown by about 10 runs.
const ESTIMATE_RUNS = 10;

export function estimateArgs(host: string, repo: string, workflowId: number): string[] {
  return [
    'gh',
    'api',
    ...onHost(host),
    `repos/${repo}/actions/workflows/${workflowId}/runs?status=success&per_page=${ESTIMATE_RUNS}`,
  ];
}

// GraphQL has no start time for a re-run: its run keeps the first attempt's.
export function attemptArgs(host: string, repo: string, runId: number, attempt: number): string[] {
  return ['gh', 'api', ...onHost(host), `repos/${repo}/actions/runs/${runId}/attempts/${attempt}`];
}

// When the attempt started, in ms; null when the answer has no such time.
export function parseAttemptStart(stdout: string): number | null {
  const start = (parse(stdout) as { run_started_at?: unknown } | null)?.run_started_at;
  return isTime(start) ? Date.parse(start) : null;
}

function statusOf(status: unknown): RunStatus {
  if (status === 'COMPLETED') return 'done';
  if (status === 'IN_PROGRESS') return 'running';
  return 'queued';
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function id(value: unknown): number | null {
  return Number.isSafeInteger(value) && (value as number) > 0 ? (value as number) : null;
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

// Date.parse alone accepts almost any string, "1" included.
function isTime(value: unknown): value is string {
  return typeof value === 'string' && ISO_TIME.test(value) && Number.isFinite(Date.parse(value));
}

function list(value: unknown): any[] {
  return Array.isArray(value) ? value : [];
}

function parse(stdout: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch {
    throw new Error('gh printed something other than JSON');
  }
}

function jobOf(j: any): Job | null {
  const name = str(j?.name);
  if (name === null) return null;
  return {
    name,
    status: statusOf(j.status),
    conclusion: str(j.conclusion),
    url: str(j.detailsUrl) ?? '',
    isRequired: j.isRequired === true,
  };
}

function workflowOf(s: any): Workflow | null {
  const run = s?.workflowRun;
  const workflowId = id(run?.workflow?.databaseId);
  const name = str(run?.workflow?.name);
  if (workflowId === null || name === null || !isTime(run.createdAt)) return null;
  const runId = id(run.databaseId);
  const jobs: Job[] = [];
  for (const node of list(s.checkRuns?.nodes)) {
    const j = jobOf(node);
    if (j) jobs.push(j);
  }
  return {
    id: workflowId,
    name,
    status: statusOf(s.status),
    conclusion: str(s.conclusion),
    startedAt: run.createdAt,
    // A re-run keeps the first attempt's creation time, so its clock is asked of REST.
    isRerun: typeof run.runAttempt === 'number' && run.runAttempt > 1,
    attempt: typeof run.runAttempt === 'number' ? run.runAttempt : 1,
    ...(runId === null ? {} : { runId }),
    url: str(run.url) ?? '',
    jobs,
  };
}

export type Checks = Pick<
  Pull,
  'workflows' | 'isGated' | 'isRequiredPending' | 'failedApps' | 'isTruncated'
> & { appRuns: AppRun[] };

export const PASSED = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
// STALE is a run GitHub gave up on, unfinished: it needs a re-run as a failure does.
const FAILED = new Set([
  'FAILURE',
  'TIMED_OUT',
  'CANCELLED',
  'STALE',
  'STARTUP_FAILURE',
  'ACTION_REQUIRED',
]);
export const failed = (conclusion: string | null) => FAILED.has(conclusion ?? '');

// A check run that started before another; one not yet started is the newest.
const isOlder = (a: any, b: any) =>
  isTime(a.startedAt) &&
  (!isTime(b.startedAt) || Date.parse(a.startedAt) < Date.parse(b.startedAt));

// A concurrency group can cancel a duplicate run started the same second, so
// a run not cancelled stands over a cancelled one whatever their order.
export function standsOver(run: Workflow, seen: Workflow): boolean {
  const cancelled = run.conclusion === 'CANCELLED';
  if (cancelled !== (seen.conclusion === 'CANCELLED')) return !cancelled;
  return Date.parse(run.startedAt) >= Date.parse(seen.startedAt);
}

// A commit's check suites. Those with no workflow run come from GitHub Apps,
// not Actions, and can sit queued forever; they count only as required checks.
function checksOf(suites: any): Checks {
  // A commit keeps a suite for every run of a workflow; the newest stands for it.
  const newest = new Map<number, Workflow>();
  let isGated = false;
  let isRequiredPending = false;
  // An App check run again keeps its earlier runs; the newest stands for it.
  // Two Apps may name a check alike, so each App's stand apart.
  const apps = new Map<string, { app: number | null; name: string; run: any }>();
  // Those not required, once started: a run with no start time may be queued
  // forever and would hide every later one, so a queued re-run leaves the run
  // it replaces showing until it starts.
  const optional = new Map<string, { app: number | null; name: string; run: any }>();
  for (const s of list(suites?.nodes)) {
    const required = list(s?.checkRuns?.nodes).filter((j) => j?.isRequired === true);
    // A required check from a GitHub App gates the merge too.
    if (required.length > 0) isGated = true;
    const w = workflowOf(s);
    if (!w) {
      for (const j of list(s?.checkRuns?.nodes)) {
        const name = str(j?.name);
        if (j?.isRequired === true || name === null) continue;
        if (j.status !== 'IN_PROGRESS' && j.status !== 'COMPLETED') continue;
        const app = id(s?.app?.databaseId);
        const key = JSON.stringify([app, name]);
        const seen = optional.get(key);
        if (!seen || !isOlder(j, seen.run)) optional.set(key, { app, name, run: j });
      }
      for (const j of required) {
        const name = str(j.name);
        const app = id(s?.app?.databaseId);
        if (name === null) {
          if (j.status !== 'COMPLETED') isRequiredPending = true;
          continue;
        }
        const key = JSON.stringify([app, name]);
        const seen = apps.get(key);
        if (!seen || !isOlder(j, seen.run)) apps.set(key, { app, name, run: j });
      }
      continue;
    }
    const seen = newest.get(w.id);
    if (!seen || standsOver(w, seen)) newest.set(w.id, w);
  }
  if ([...apps.values()].some(({ run }) => run.status !== 'COMPLETED')) isRequiredPending = true;
  const failedApps = [...apps.values()].flatMap(({ app, name, run }) =>
    run.status === 'COMPLETED' && !PASSED.has(str(run.conclusion) ?? '')
      ? [
          {
            app,
            name,
            url: str(run.detailsUrl) ?? '',
            ...(run.conclusion === 'STALE' && { stale: true as const }),
          },
        ]
      : [],
  );
  const appRuns = [...optional.values()].flatMap(({ app, name, run }): AppRun[] => {
    const url = str(run.detailsUrl) ?? '';
    if (run.status === 'IN_PROGRESS') return [{ app, name, url, status: 'running' }];
    if (run.status !== 'COMPLETED') return [];
    const took =
      isTime(run.startedAt) && isTime(run.completedAt)
        ? Date.parse(run.completedAt) - Date.parse(run.startedAt)
        : null;
    const conclusion = str(run.conclusion);
    return [
      {
        app,
        name,
        url,
        status: 'done',
        conclusion,
        took: took !== null && took >= 0 ? took : null,
      },
    ];
  });
  return {
    workflows: [...newest.values()],
    isGated,
    isRequiredPending,
    failedApps,
    appRuns,
    isTruncated: suites?.pageInfo?.hasNextPage === true,
  };
}

// Nothing on the base branch is required, so a merge keeps only its runs.
function runsOf({ workflows, isTruncated }: Checks): Runs {
  return { workflows, isTruncated };
}

const isBot = (author: any) => author?.__typename === 'Bot';

// How a release tool's plan comment opens: oakum's marker, and changeset-bot's
// heading when it found a changeset. Its "No Changeset found" asks for one, so
// it stays news.
const PLAN = /^(?:<!-- oakum:pr-plan -->|###\s+🦋\s+Changeset detected)/;

// Pullfrog's comment as it starts a review, deleted once the review is posted.
const STARTING = /^[^\n]{0,80}Leaping into action\.{3}\s*(?:<!-- PULLFROG_DIVIDER[\s\S]*)?$/;

// A count of 0 inline comments is no test: Pullfrog posts findings in the body alone.
const CLEAN = /^>\s*✅\s+No new issues found/;

// A review's first line of text, its quote marker off, cut to one short line.
// Measured on 49 Pullfrog reviews: "✅ No new issues found" opened all those
// without findings, and every other opening came with findings.
export function openingOf(body: string): string {
  const line = body
    .replaceAll(/<!--[\s\S]*?(?:-->|$)/g, '')
    .split('\n')
    .map((l) => l.replace(/^>\s*/, '').trim())
    .find((l) => l !== '');
  if (line === undefined) return '';
  // By grapheme, so an emoji is never cut in half.
  const chars = Array.from(new Intl.Segmenter().segment(line), (s) => s.segment);
  return chars.length > 120 ? `${chars.slice(0, 117).join('')}...` : line;
}

const REVIEWED: Record<string, string> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'requested changes on',
  COMMENTED: 'reviewed',
  DISMISSED: 'reviewed',
};

// Null without the viewer, whose own are not news, or without either list,
// which a reply carrying errors may leave out.
function activityOf(pr: any, viewer: string | null): Activity[] | null {
  if (viewer === null || !Array.isArray(pr.comments?.nodes) || !Array.isArray(pr.reviews?.nodes)) {
    return null;
  }
  const found: Activity[] = [];
  for (const c of list(pr.comments?.nodes)) {
    const author = str(c?.author?.login);
    if (author === null || author === viewer || !isTime(c.createdAt)) continue;
    const url = str(c.url) ?? '';
    const bot = isBot(c.author);
    const text = str(c.body) ?? '';
    const isNotice = bot && (PLAN.test(text) || STARTING.test(text));
    found.push({
      author,
      at: c.createdAt,
      url,
      did: 'commented on',
      isBot: bot,
      isReview: false,
      isNotice,
      isClean: false,
    });
  }
  for (const r of list(pr.reviews?.nodes)) {
    const author = str(r?.author?.login);
    const did = REVIEWED[str(r?.state) ?? ''];
    if (author === null || author === viewer || !did || !isTime(r.submittedAt)) continue;
    const url = str(r.url) ?? '';
    const bot = isBot(r.author);
    const body = str(r.body) ?? '';
    const isClean = bot && (r.state === 'COMMENTED' || r.state === 'APPROVED') && CLEAN.test(body);
    const notes = isClean ? '' : openingOf(body);
    found.push({
      author,
      at: r.submittedAt,
      url,
      did,
      isBot: bot,
      isReview: true,
      isNotice: false,
      isClean,
      ...(notes !== '' && { notes }),
    });
  }
  return found.toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

// The newest comment or review in the window, the viewer's included: an older
// one can only come into view when a newer one is deleted.
function windowNewest(pr: any): string | null {
  let newest: string | null = null;
  const times = [
    ...list(pr.comments?.nodes).map((c) => c?.createdAt),
    ...list(pr.reviews?.nodes).map((r) => r?.submittedAt),
  ];
  for (const t of times) {
    if (isTime(t) && (newest === null || Date.parse(t) > Date.parse(newest))) newest = t;
  }
  return newest;
}

export function parsePull(stdout: string): Pull {
  const body: any = parse(stdout);
  const pr = body?.data?.repository?.pullRequest;
  if (!pr) {
    const problem = str(body?.errors?.[0]?.message);
    throw new Error(problem ?? 'pull request not found');
  }
  const number = id(pr.number);
  if (number === null) throw new Error('pull request has no number');
  const headBranch = str(pr.headRefName);
  const headRepo = str(pr.headRepository?.nameWithOwner);
  const mergeOid = str(pr.mergeCommit?.oid);
  const headOid = str(pr.commits?.nodes?.[0]?.commit?.oid);
  return {
    number,
    ...(headBranch === null || headRepo === null
      ? {}
      : { head: { branch: headBranch, repo: headRepo } }),
    title: str(pr.title) ?? '',
    url: str(pr.url) ?? '',
    state: pr.state === 'MERGED' || pr.state === 'CLOSED' ? pr.state : 'OPEN',
    isDraft: pr.isDraft === true,
    merge: str(pr.mergeStateStatus) ?? 'UNKNOWN',
    review: str(pr.reviewDecision),
    base: str(pr.baseRefName) ?? 'base',
    mergedAt: isTime(pr.mergedAt) ? pr.mergedAt : null,
    ...checksOf(pr.commits?.nodes?.[0]?.commit?.checkSuites),
    mergeRuns: pr.mergeCommit ? runsOf(checksOf(pr.mergeCommit.checkSuites)) : null,
    ...(mergeOid === null ? {} : { mergeOid }),
    ...(headOid === null ? {} : { headOid }),
    activity: activityOf(pr, str(body?.data?.viewer?.login)),
    activityAt: windowNewest(pr),
  };
}

export type Quota = { remaining: number; limit: number; resetAt: string };

// The GraphQL quota a query reported; null when its answer does not say.
export function parseQuota(stdout: string): Quota | null {
  let body: any;
  try {
    body = JSON.parse(stdout);
  } catch {
    return null;
  }
  const rate = body?.data?.rateLimit;
  const { remaining, limit, resetAt } = rate ?? {};
  // The reset time tells one window from the next, so an answer without one is no use.
  if (typeof remaining !== 'number' || typeof limit !== 'number' || limit <= 0) return null;
  return isTime(resetAt) ? { remaining, limit, resetAt } : null;
}

export type Pushed =
  | { kind: 'runs'; runs: Pull['mergeRuns'] }
  // The PR's own repository: a fork's branch heads a PR upstream.
  | { kind: 'pr'; repo: string; number: number; url: string | null }
  // No such branch: deleted since, or a forced tag read as one.
  | { kind: 'gone' };

// A pushed branch's tip runs, or the open pull request it heads.
export function parsePush(stdout: string): Pushed {
  const body: any = parse(stdout);
  const problem = str(body?.errors?.[0]?.message);
  if (problem) throw new Error(problem);
  const repository = body?.data?.repository;
  if (!repository) throw new Error('repository not found');
  const ref = repository.ref;
  if (!ref) return { kind: 'gone' };
  // Strangers' forks open PRs from a popular branch too; only one from this
  // repository into itself or its parent is this push's.
  const self = str(repository.nameWithOwner)?.toLowerCase();
  const parent = str(repository.parent?.nameWithOwner)?.toLowerCase();
  const open = list(ref.associatedPullRequests?.nodes).find((n) => {
    const base = str(n?.repository?.nameWithOwner)?.toLowerCase();
    const head = str(n?.headRepository?.nameWithOwner)?.toLowerCase();
    return self !== undefined && head === self && (base === self || base === parent);
  });
  const number = id(open?.number);
  const repo = str(open?.repository?.nameWithOwner);
  if (number !== null && repo !== null) return { kind: 'pr', repo, number, url: str(open.url) };
  return { kind: 'runs', runs: runsOf(checksOf(ref.target?.checkSuites)) };
}

// Newest first; none when the branch is gone.
export function parseTrunk(stdout: string): Commit[] {
  const body: any = parse(stdout);
  const problem = str(body?.errors?.[0]?.message);
  if (problem) throw new Error(problem);
  const repository = body?.data?.repository;
  if (!repository) throw new Error('repository not found');
  const commits: Commit[] = [];
  for (const node of list(repository.ref?.target?.history?.nodes)) {
    const oid = str(node?.oid);
    if (oid === null) continue;
    const parents = list(node.parents?.nodes).flatMap((p) => str(p?.oid) ?? []);
    commits.push({ oid, parents, runs: runsOf(checksOf(node.checkSuites)) });
  }
  return commits;
}

// The median length of the recent successful first attempts: one run off a
// release branch or a cached re-run (7 s, measured) does not set it. 0 when the
// workflow has none, null when gh's answer does not say.
export function parseEstimate(stdout: string): number | null {
  let body: any;
  try {
    body = JSON.parse(stdout);
  } catch {
    return null;
  }
  const runs = body?.workflow_runs;
  if (!Array.isArray(runs)) return null;
  const firsts = runs.filter((run) => run && (run.run_attempt ?? 1) === 1);
  if (firsts.length === 0) return 0;
  const lengths = firsts
    .filter((run) => isTime(run.run_started_at) && isTime(run.updated_at))
    .map((run) => Date.parse(run.updated_at) - Date.parse(run.run_started_at))
    .filter((ms) => ms > 0)
    .toSorted((a, b) => a - b);
  if (lengths.length === 0) return null;
  const mid = Math.floor(lengths.length / 2);
  return lengths.length % 2 === 1 ? lengths[mid]! : (lengths[mid - 1]! + lengths[mid]!) / 2;
}
