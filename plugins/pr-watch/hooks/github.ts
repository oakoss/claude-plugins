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
import { at, id, isTime, list, str } from './read';

// Whether a check is required is asked only of the head commit: the base
// branch's runs after a merge gate nothing.
const pageFields = 'totalCount pageInfo { hasNextPage endCursor }';
const runs = (required: string, paged: boolean, after = '') =>
  `checkRuns(first: 100${after}) { ${paged ? `${pageFields} ` : ''}nodes { ${paged ? 'id ' : ''}name status conclusion detailsUrl startedAt completedAt ${required} } }`;
const suites = (
  required: string,
  first = 100,
  paged = false,
  after = '',
) => `checkSuites(first: ${first}${after}) {
      ${paged ? pageFields : 'pageInfo { hasNextPage }'}
      nodes {
        ${paged ? 'id updatedAt ' : ''}status conclusion app { databaseId }
        workflowRun { databaseId runAttempt createdAt url workflow { databaseId name } }
        ${runs(required, paged)}
      }
    }`;

// The quota every query reports, shared with every other gh call the user makes.
const RATE = 'rateLimit { cost remaining limit resetAt }';

const pullFields =
  'number title url state isDraft mergeStateStatus reviewDecision baseRefName mergedAt';

// An open pull request reads its head commit's runs, a merged one its merge
// commit's: each costs 1 point, both together 2. The latest comments and
// reviews, and who reads them: someone else's are news.
const pullQuery = (isMerged: boolean) => `query($o: String!, $r: String!, $n: Int!) {
  ${RATE}
  viewer { login }
  repository(owner: $o, name: $r) { pullRequest(number: $n) {
    ${pullFields}
    headRefName headRepository { nameWithOwner }
    ${
      isMerged
        ? `mergeCommit { oid ${suites('')} }`
        : `commits(last: 1) { nodes { commit { oid ${suites('isRequired(pullRequestNumber: $n)')}
          status { contexts { context state targetUrl isRequired(pullRequestNumber: $n) } }
        } } }`
    }
    comments(last: 10) { nodes { author { login __typename } createdAt url body } }
    reviews(last: 10) { nodes { author { login __typename } submittedAt state url body commit { oid } } }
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
  return queryArgs(host, repo, number, pullQuery(isMerged));
}

type Continuation = { after: string } & (
  | { kind: 'suites' | 'contexts' }
  | { kind: 'runs'; suite: string }
);

// Every page re-reads the PR identity and connection sizes alongside the requested slice.
export function statusArgs(
  host: string,
  repo: string,
  number: number,
  isMerged: boolean,
  page?: Continuation,
): string[] {
  const required = isMerged ? '' : 'isRequired(pullRequestNumber: $n)';
  const after = page ? ', after: $after' : '';
  const checks =
    !page || page.kind === 'suites'
      ? suites(required, 100, true, after)
      : 'checkSuites(first: 1) { totalCount }';
  const contexts =
    !page || page.kind === 'contexts'
      ? `contexts(first: 100${after}) { ${pageFields} nodes {
      ... on CheckRun { id name status conclusion ${required} }
      ... on StatusContext { id context state ${required} }
    } }`
      : 'contexts(first: 1) { totalCount }';
  const commit = isMerged
    ? `mergeCommit { oid ${checks} }`
    : `commits(last: 1) { nodes { commit {
    oid ${checks} statusCheckRollup { ${contexts} }
  } } }`;
  const nested = page?.kind === 'runs';
  const query = `query($o: String!, $r: String!, $n: Int!${page ? ', $after: String!' : ''}${nested ? ', $suite: ID!' : ''}) {
    ${RATE}
    repository(owner: $o, name: $r) { pullRequest(number: $n) {
      ${pullFields} headRefOid baseRefOid ${commit}
    } }
    ${nested ? `node(id: $suite) { ... on CheckSuite { id updatedAt commit { oid } ${runs(required, true, after)} } }` : ''}
  }`;
  const args = queryArgs(host, repo, number, query);
  if (page) args.push('-f', `after=${page.after}`);
  if (nested) args.push('-f', `suite=${page.suite}`);
  return args;
}

function queryArgs(host: string, repo: string, number: number, query: string): string[] {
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
    '-F',
    `n=${number}`,
  ];
}

// A pull request's URL, state and merge time, as gh resolves a number, URL or
// branch.
export function viewArgs(pull: string | null, repo: string | null, withHead = false): string[] {
  return [
    'gh',
    'pr',
    'view',
    ...(pull === null ? [] : [pull]),
    ...(repo === null ? [] : ['--repo', repo]),
    '--json',
    withHead ? 'url,state,mergedAt,headRefOid' : 'url,state,mergedAt',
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
// layers bottom first, and a stack without it has none. Null for one in no
// stack. An error body, or a stack missing its number or a layer's, or whose
// layers are not a list, throws rather than read as no stack or shift every
// layer's place.
export function parseStack(stdout: string): Stack | null {
  const stacks = parse(stdout);
  if (!Array.isArray(stacks)) throw new TypeError('gh printed no list of stacks');
  if (stacks.length === 0) return null;
  const number = id(at(stacks, 0, 'number'));
  const trunk = str(at(stacks, 0, 'base', 'ref'));
  const given = at(stacks, 0, 'pull_requests');
  const pulls = list(given);
  const layers = pulls.map((p) => id(at(p, 'number')));
  const numbers = layers.filter((n) => n !== null);
  const isList = given === undefined || given === null || Array.isArray(given);
  if (number === null || trunk === null || !isList || numbers.length !== layers.length) {
    throw new Error('gh printed a stack without its number, trunk or layers');
  }
  const merged = numbers.filter((_, i) => str(at(pulls[i], 'merged_at')) !== null);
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
  const start = at(parse(stdout), 'run_started_at');
  return isTime(start) ? Date.parse(start) : null;
}

function statusOf(status: unknown): RunStatus {
  if (status === 'COMPLETED') return 'done';
  if (status === 'IN_PROGRESS') return 'running';
  return 'queued';
}

function parse(stdout: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch {
    throw new Error('gh printed something other than JSON');
  }
}

// A check run as GraphQL answers it, each field read once; a time that is not
// one is null.
type CheckRun = Readonly<{
  name: string | null;
  status: string | null;
  conclusion: string | null;
  url: string;
  isRequired: boolean;
  startedAt: string | null;
  completedAt: string | null;
}>;

function checkRunOf(node: unknown): CheckRun {
  const startedAt = at(node, 'startedAt');
  const completedAt = at(node, 'completedAt');
  return {
    name: str(at(node, 'name')),
    status: str(at(node, 'status')),
    conclusion: str(at(node, 'conclusion')),
    url: str(at(node, 'detailsUrl')) ?? '',
    isRequired: at(node, 'isRequired') === true,
    startedAt: isTime(startedAt) ? startedAt : null,
    completedAt: isTime(completedAt) ? completedAt : null,
  };
}

// A commit status read as a check run. PENDING and EXPECTED are unfinished.
function statusRunOf(node: unknown): CheckRun {
  const state = str(at(node, 'state'));
  const isDone = state === 'SUCCESS' || state === 'FAILURE' || state === 'ERROR';
  return {
    name: str(at(node, 'context')),
    status: isDone ? 'COMPLETED' : 'IN_PROGRESS',
    conclusion: isDone ? state : null,
    url: str(at(node, 'targetUrl')) ?? '',
    isRequired: at(node, 'isRequired') === true,
    startedAt: null,
    completedAt: null,
  };
}

function jobOf({ name, status, conclusion, url, isRequired }: CheckRun): Job | null {
  return name === null ? null : { name, status: statusOf(status), conclusion, url, isRequired };
}

function workflowOf(s: unknown, runs: readonly CheckRun[]): Workflow | null {
  const run = at(s, 'workflowRun');
  const workflowId = id(at(run, 'workflow', 'databaseId'));
  const name = str(at(run, 'workflow', 'name'));
  const createdAt = at(run, 'createdAt');
  if (workflowId === null || name === null || !isTime(createdAt)) return null;
  const runId = id(at(run, 'databaseId'));
  const attempt = at(run, 'runAttempt');
  const jobs = runs.flatMap((r) => jobOf(r) ?? []);
  return {
    id: workflowId,
    name,
    status: statusOf(at(s, 'status')),
    conclusion: str(at(s, 'conclusion')),
    startedAt: createdAt,
    // A re-run keeps the first attempt's creation time, so its clock is asked of REST.
    isRerun: typeof attempt === 'number' && attempt > 1,
    attempt: typeof attempt === 'number' ? attempt : 1,
    ...(runId === null ? {} : { runId }),
    url: str(at(run, 'url')) ?? '',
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
function isOlder(a: CheckRun, b: CheckRun): boolean {
  return (
    a.startedAt !== null &&
    (b.startedAt === null || Date.parse(a.startedAt) < Date.parse(b.startedAt))
  );
}

type Kept = Readonly<{ app: number | null; name: string; run: CheckRun }>;

// An App check run again keeps its earlier runs; the newest stands for it.
// Two Apps may name a check alike, so each App's stand apart.
function keepNewest(kept: Map<string, Kept>, app: number | null, name: string, run: CheckRun) {
  const key = JSON.stringify([app, name]);
  const seen = kept.get(key);
  if (!seen || !isOlder(run, seen.run)) kept.set(key, { app, name, run });
}

// A concurrency group can cancel a duplicate run started the same second, so
// a run not cancelled stands over a cancelled one whatever their order.
export function standsOver(run: Workflow, seen: Workflow): boolean {
  const cancelled = run.conclusion === 'CANCELLED';
  if (cancelled !== (seen.conclusion === 'CANCELLED')) return !cancelled;
  return Date.parse(run.startedAt) >= Date.parse(seen.startedAt);
}

// A commit's check suites. Those with no workflow run come from GitHub Apps,
// not Actions, and can sit queued forever; they count only as required checks.
// `status` holds the commit's statuses, the older kind of check, in no suite: a
// required one counts as a required App check does.
function checksOf(suites: unknown, status?: unknown): Checks {
  // A commit keeps a suite for every run of a workflow; the newest stands for it.
  const newest = new Map<number, Workflow>();
  let isGated = false;
  let isRequiredPending = false;
  const apps = new Map<string, Kept>();
  // Those not required, once started: a run with no start time may be queued
  // forever and would hide every later one, so a queued re-run leaves the run
  // it replaces showing until it starts.
  const optional = new Map<string, Kept>();
  for (const s of list(at(suites, 'nodes'))) {
    const runs = list(at(s, 'checkRuns', 'nodes')).map((node) => checkRunOf(node));
    const required = runs.filter((r) => r.isRequired);
    // A required check from a GitHub App gates the merge too.
    if (required.length > 0) isGated = true;
    const w = workflowOf(s, runs);
    if (!w) {
      const app = id(at(s, 'app', 'databaseId'));
      for (const r of runs) {
        if (r.isRequired || r.name === null) continue;
        if (r.status !== 'IN_PROGRESS' && r.status !== 'COMPLETED') continue;
        keepNewest(optional, app, r.name, r);
      }
      for (const r of required) {
        if (r.name === null) {
          if (r.status !== 'COMPLETED') isRequiredPending = true;
          continue;
        }
        keepNewest(apps, app, r.name, r);
      }
      continue;
    }
    const seen = newest.get(w.id);
    if (!seen || standsOver(w, seen)) newest.set(w.id, w);
  }
  for (const context of list(at(status, 'contexts'))) {
    const run = statusRunOf(context);
    if (!run.isRequired || run.name === null) continue;
    isGated = true;
    apps.set(JSON.stringify(['status', run.name]), { app: null, name: run.name, run });
  }
  if ([...apps.values()].some(({ run }) => run.status !== 'COMPLETED')) isRequiredPending = true;
  const failedApps = [...apps.values()].flatMap(({ app, name, run }) =>
    run.status === 'COMPLETED' && !PASSED.has(run.conclusion ?? '')
      ? [{ app, name, url: run.url, ...(run.conclusion === 'STALE' && { stale: true as const }) }]
      : [],
  );
  const appRuns = [...optional.values()].flatMap(({ app, name, run }): AppRun[] => {
    const { url, status, startedAt, completedAt, conclusion } = run;
    if (status === 'IN_PROGRESS') return [{ app, name, url, status: 'running' }];
    if (status !== 'COMPLETED') return [];
    const took =
      startedAt !== null && completedAt !== null
        ? Date.parse(completedAt) - Date.parse(startedAt)
        : null;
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
    isTruncated: at(suites, 'pageInfo', 'hasNextPage') === true,
  };
}

// Nothing on the base branch is required, so a merge keeps only its runs.
function runsOf({ workflows, isTruncated }: Checks): Runs {
  return { workflows, isTruncated };
}

const isBot = (author: unknown) => at(author, '__typename') === 'Bot';

// How a release tool's plan comment opens: oakum's marker, and changeset-bot's
// heading when it found a changeset. Its "No Changeset found" asks for one, so
// it stays news.
const PLAN = /^(?:<!-- oakum:pr-plan -->|###\s+🦋\s+Changeset detected)/;

// Pullfrog's comment as it starts a review, deleted once the review is posted.
const STARTING = /^[^\n]{0,80}Leaping into action\.{3}\s*(?:<!-- PULLFROG_DIVIDER[\s\S]*)?$/;

// A count of 0 inline comments is no test: Pullfrog posts findings in the body alone.
// Measured on 257 Pullfrog reviews: 160 opened so, the full stop included, and
// one of them (#400) had a minor note below. "found, 3 threads open" is not clean.
const CLEAN = /^>[^\S\n]*✅[^\S\n]+No new issues found\./;

// A picture badge as its alt text, its link off, so a review that opens on one reads as its words.
const unbadged = (body: string) =>
  body
    .replaceAll(/<a href="[^"\n]*">(?=<picture>)|(?<=<\/picture>)<\/a>/g, '')
    .replaceAll(/<picture>[\s\S]*?<\/picture>/g, (p) => /\salt="([^"]*)"/.exec(p)?.[1] ?? '');

// A review's first line of text, its quote marker off, cut to one short line.
export function openingOf(body: string): string {
  const line = unbadged(body)
    .replaceAll(/<!--[\s\S]*?(?:-->|$)/g, '')
    .split('\n')
    .map((l) => l.replace(/^>\s*/, '').trim())
    .find((l) => l !== '');
  if (line === undefined) return '';
  // By grapheme, so an emoji is never cut in half.
  const chars = Array.from(new Intl.Segmenter().segment(line), (s) => s.segment);
  return chars.length > 120 ? `${chars.slice(0, 117).join('')}...` : line;
}

// A Map, so a state named like an inherited key (toString) finds nothing.
const REVIEWED: ReadonlyMap<string, string> = new Map([
  ['APPROVED', 'approved'],
  ['CHANGES_REQUESTED', 'requested changes on'],
  ['COMMENTED', 'reviewed'],
  ['DISMISSED', 'reviewed'],
]);

// Null without the viewer, whose own are not news, or without either list,
// which a reply carrying errors may leave out.
function activityOf(pr: unknown, viewer: string | null): Activity[] | null {
  const comments = at(pr, 'comments', 'nodes');
  const reviews = at(pr, 'reviews', 'nodes');
  if (viewer === null || !Array.isArray(comments) || !Array.isArray(reviews)) return null;
  const found: Activity[] = [];
  for (const c of list(comments)) {
    const author = str(at(c, 'author', 'login'));
    const createdAt = at(c, 'createdAt');
    if (author === null || author === viewer || !isTime(createdAt)) continue;
    const url = str(at(c, 'url')) ?? '';
    const bot = isBot(at(c, 'author'));
    const text = str(at(c, 'body')) ?? '';
    const isNotice = bot && (PLAN.test(text) || STARTING.test(text));
    found.push({
      author,
      at: createdAt,
      url,
      did: 'commented on',
      isBot: bot,
      isReview: false,
      isNotice,
      isClean: false,
    });
  }
  for (const r of list(reviews)) {
    const author = str(at(r, 'author', 'login'));
    const state = at(r, 'state');
    const did = REVIEWED.get(str(state) ?? '');
    const submittedAt = at(r, 'submittedAt');
    if (author === null || author === viewer || !did || !isTime(submittedAt)) continue;
    const url = str(at(r, 'url')) ?? '';
    const bot = isBot(at(r, 'author'));
    const body = str(at(r, 'body')) ?? '';
    const isClean =
      bot &&
      (state === 'COMMENTED' || state === 'APPROVED' || state === 'DISMISSED') &&
      CLEAN.test(unbadged(body));
    const notes = isClean ? '' : openingOf(body);
    const commit = str(at(r, 'commit', 'oid'));
    found.push({
      author,
      at: submittedAt,
      url,
      did,
      isBot: bot,
      isReview: true,
      isNotice: false,
      isClean,
      ...(notes !== '' && { notes }),
      ...(commit !== null && { commit }),
    });
  }
  return found.toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

// The newest comment or review in the window, the viewer's included: an older
// one can only come into view when a newer one is deleted.
function windowNewest(pr: unknown): string | null {
  let newest: string | null = null;
  const times = [
    ...list(at(pr, 'comments', 'nodes')).map((c) => at(c, 'createdAt')),
    ...list(at(pr, 'reviews', 'nodes')).map((r) => at(r, 'submittedAt')),
  ];
  for (const t of times) {
    if (isTime(t) && (newest === null || Date.parse(t) > Date.parse(newest))) newest = t;
  }
  return newest;
}

export function parsePull(stdout: string): Pull {
  const body = parse(stdout);
  const pr = at(body, 'data', 'repository', 'pullRequest');
  if (!pr) {
    const problem = str(at(body, 'errors', 0, 'message'));
    throw new Error(problem ?? 'pull request not found');
  }
  const number = id(at(pr, 'number'));
  if (number === null) throw new Error('pull request has no number');
  const headBranch = str(at(pr, 'headRefName'));
  const headRepo = str(at(pr, 'headRepository', 'nameWithOwner'));
  const mergeCommit = at(pr, 'mergeCommit');
  const mergeOid = str(at(mergeCommit, 'oid'));
  const head = at(pr, 'commits', 'nodes', 0, 'commit');
  const headOid = str(at(head, 'oid'));
  const state = at(pr, 'state');
  const mergedAt = at(pr, 'mergedAt');
  return {
    number,
    ...(headBranch === null || headRepo === null
      ? {}
      : { head: { branch: headBranch, repo: headRepo } }),
    title: str(at(pr, 'title')) ?? '',
    url: str(at(pr, 'url')) ?? '',
    state: state === 'MERGED' || state === 'CLOSED' ? state : 'OPEN',
    isDraft: at(pr, 'isDraft') === true,
    merge: str(at(pr, 'mergeStateStatus')) ?? 'UNKNOWN',
    review: str(at(pr, 'reviewDecision')),
    base: str(at(pr, 'baseRefName')) ?? 'base',
    mergedAt: isTime(mergedAt) ? mergedAt : null,
    ...checksOf(at(head, 'checkSuites'), at(head, 'status')),
    mergeRuns: mergeCommit ? runsOf(checksOf(at(mergeCommit, 'checkSuites'))) : null,
    ...(mergeOid === null ? {} : { mergeOid }),
    ...(headOid === null ? {} : { headOid }),
    activity: activityOf(pr, str(at(body, 'data', 'viewer', 'login'))),
    activityAt: windowNewest(pr),
  };
}

export type Quota = { remaining: number; limit: number; resetAt: string };

// The GraphQL quota a query reported; null when its answer does not say.
export function parseQuota(stdout: string): Quota | null {
  let body: unknown;
  try {
    body = JSON.parse(stdout);
  } catch {
    return null;
  }
  const rate = at(body, 'data', 'rateLimit');
  const remaining = at(rate, 'remaining');
  const limit = id(at(rate, 'limit'));
  const resetAt = at(rate, 'resetAt');
  const isCount =
    typeof remaining === 'number' && Number.isSafeInteger(remaining) && remaining >= 0;
  // The reset time tells one window from the next, so an answer without one is no use.
  return isCount && limit !== null && isTime(resetAt) ? { remaining, limit, resetAt } : null;
}

export type Pushed =
  | { kind: 'runs'; runs: Pull['mergeRuns'] }
  // The PR's own repository: a fork's branch heads a PR upstream.
  | { kind: 'pr'; repo: string; number: number; url: string | null }
  // No such branch: deleted since, or a forced tag read as one.
  | { kind: 'gone' };

// A pushed branch's tip runs, or the open pull request it heads.
export function parsePush(stdout: string): Pushed {
  const body = parse(stdout);
  const problem = str(at(body, 'errors', 0, 'message'));
  if (problem) throw new Error(problem);
  const repository = at(body, 'data', 'repository');
  if (!repository) throw new Error('repository not found');
  const ref = at(repository, 'ref');
  if (!ref) return { kind: 'gone' };
  // Strangers' forks open PRs from a popular branch too; only one from this
  // repository into itself or its parent is this push's.
  const self = str(at(repository, 'nameWithOwner'))?.toLowerCase();
  const parent = str(at(repository, 'parent', 'nameWithOwner'))?.toLowerCase();
  const open = list(at(ref, 'associatedPullRequests', 'nodes')).find((n) => {
    const base = str(at(n, 'repository', 'nameWithOwner'))?.toLowerCase();
    const head = str(at(n, 'headRepository', 'nameWithOwner'))?.toLowerCase();
    return self !== undefined && head === self && (base === self || base === parent);
  });
  const number = id(at(open, 'number'));
  const repo = str(at(open, 'repository', 'nameWithOwner'));
  if (number !== null && repo !== null) {
    return { kind: 'pr', repo, number, url: str(at(open, 'url')) };
  }
  return { kind: 'runs', runs: runsOf(checksOf(at(ref, 'target', 'checkSuites'))) };
}

// Newest first; none when the branch is gone.
export function parseTrunk(stdout: string): Commit[] {
  const body = parse(stdout);
  const problem = str(at(body, 'errors', 0, 'message'));
  if (problem) throw new Error(problem);
  const repository = at(body, 'data', 'repository');
  if (!repository) throw new Error('repository not found');
  const commits: Commit[] = [];
  for (const node of list(at(repository, 'ref', 'target', 'history', 'nodes'))) {
    const oid = str(at(node, 'oid'));
    if (oid === null) continue;
    const parents = list(at(node, 'parents', 'nodes')).flatMap((p) => str(at(p, 'oid')) ?? []);
    commits.push({ oid, parents, runs: runsOf(checksOf(at(node, 'checkSuites'))) });
  }
  return commits;
}

// The median length of the recent successful first attempts: one run off a
// release branch or a cached re-run (7 s, measured) does not set it. 0 when the
// workflow has none, null when gh's answer does not say.
export function parseEstimate(stdout: string): number | null {
  let body: unknown;
  try {
    body = JSON.parse(stdout);
  } catch {
    return null;
  }
  const runs = at(body, 'workflow_runs');
  if (!Array.isArray(runs)) return null;
  const firsts = list(runs).filter((run) => run && (at(run, 'run_attempt') ?? 1) === 1);
  if (firsts.length === 0) return 0;
  const lengths = firsts
    .flatMap((run) => {
      const started = at(run, 'run_started_at');
      const updated = at(run, 'updated_at');
      return isTime(started) && isTime(updated) ? [Date.parse(updated) - Date.parse(started)] : [];
    })
    .filter((ms) => ms > 0)
    .toSorted((a, b) => a - b);
  if (lengths.length === 0) return null;
  const mid = Math.floor(lengths.length / 2);
  return lengths.length % 2 === 1 ? lengths[mid]! : (lengths[mid - 1]! + lengths[mid]!) / 2;
}
