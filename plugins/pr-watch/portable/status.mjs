import { spawnSync } from 'node:child_process';

import { parsePull, parseQuota, PASSED, statusArgs, viewArgs } from './hooks/github.ts';
import {
  isDraftPassed,
  isNetworkError,
  isRateLimited,
  lineOf,
  pauseOf,
  pullAt,
  verdictOf,
  viewedPull,
} from './hooks/watch.ts';

function unavailable(reason) {
  throw new Error(reason);
}

function gh([command, ...args], host) {
  const { status, stdout, stderr, error } = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 16_000_000,
    env: { ...process.env, GH_PROMPT_DISABLED: '1', ...(host ? { GH_HOST: host } : {}) },
  });
  if (isRateLimited(stdout ?? '', stderr ?? '')) {
    const quota = parseQuota(stdout);
    const { until } = pauseOf(quota ?? undefined, undefined, Date.now());
    throw Object.assign(new Error('rate-limited'), { retryAfter: new Date(until).toISOString() });
  }
  if (error?.code === 'ENOENT') unavailable('gh not installed');
  if (error?.code === 'ETIMEDOUT' || isNetworkError(stderr ?? ''))
    unavailable('GitHub unreachable');
  if (status !== 0) unavailable('GitHub read failed');
  return stdout;
}

function complete(connection, next, ids = new Set()) {
  const total = connection?.totalCount;
  if (!Number.isSafeInteger(total) || total < 0) unavailable('Missing check count');
  const nodes = [];
  const cursors = new Set();
  let page = connection;
  for (;;) {
    if (page?.totalCount !== total || !Array.isArray(page.nodes) || page.nodes.length > 100)
      unavailable('Incomplete check page');
    const { hasNextPage, endCursor } = page.pageInfo ?? {};
    for (const node of page.nodes) {
      if (typeof node?.id !== 'string' || !node.id || ids.has(node.id))
        unavailable('Missing or duplicate check');
      ids.add(node.id);
      nodes.push(node);
    }
    if (hasNextPage === false) {
      if (nodes.length !== total) unavailable('Incomplete check count');
      connection.nodes = nodes;
      connection.pageInfo = page.pageInfo;
      return;
    }
    if (
      hasNextPage !== true ||
      nodes.length >= total ||
      page.nodes.length === 0 ||
      typeof endCursor !== 'string' ||
      !endCursor ||
      cursors.has(endCursor)
    )
      unavailable('Incomplete check cursor');
    cursors.add(endCursor);
    page = next(endCursor);
  }
}

class Stale extends Error {
  constructor(url, head, observedHead) {
    super('PR changed during read');
    this.result = { kind: 'stale', url, head, observedHead };
  }
}

function collect(target, state, head) {
  const { host, repo, number, url } = target;
  const merged = state === 'MERGED';
  let identity;
  let quota;
  function read(page) {
    const stdout = gh(statusArgs(host, repo, number, merged, page), host);
    const body = JSON.parse(stdout);
    const pr = body.data?.repository?.pullRequest;
    if (
      body.errors?.length ||
      pr?.number !== number ||
      pr.url !== url ||
      !/^[a-f0-9]{40}$/.test(pr.headRefOid) ||
      !/^[a-f0-9]{40}$/.test(pr.baseRefOid) ||
      !pr.state
    )
      unavailable('Incomplete PR data');
    if (pr.state !== state || pr.headRefOid !== head) throw new Stale(url, head, pr.headRefOid);
    const commit = merged ? pr.mergeCommit : pr.commits?.nodes?.[0]?.commit;
    if (!/^[a-f0-9]{40}$/.test(commit?.oid)) unavailable('Missing commit');
    if (!merged && commit.oid !== head) throw new Stale(url, head, commit.oid);
    if (
      typeof pr.isDraft !== 'boolean' ||
      !pr.baseRefName ||
      !pr.mergeStateStatus ||
      ![null, 'APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED'].includes(pr.reviewDecision) ||
      (merged && !pr.mergedAt)
    )
      unavailable('Incomplete merge data');
    const current = JSON.stringify([
      commit.oid,
      pr.baseRefOid,
      pr.baseRefName,
      pr.mergeStateStatus,
      pr.reviewDecision,
      pr.isDraft,
      pr.mergedAt,
    ]);
    if (identity !== undefined && identity !== current) throw new Stale(url, head, pr.headRefOid);
    identity = current;
    quota = parseQuota(stdout);
    return { body, commit };
  }
  const first = read();
  const { commit } = first;
  function more(page) {
    const result = read(page);
    if (
      result.commit.checkSuites?.totalCount !== commit.checkSuites.totalCount ||
      (!merged &&
        result.commit.statusCheckRollup?.contexts?.totalCount !==
          commit.statusCheckRollup?.contexts?.totalCount)
    )
      unavailable('Check counts changed during read');
    return result;
  }
  complete(commit.checkSuites, (after) => more({ kind: 'suites', after }).commit.checkSuites);
  const ids = new Set();
  for (const suite of commit.checkSuites.nodes) {
    complete(
      suite.checkRuns,
      (after) => {
        const { node } = more({ kind: 'runs', suite: suite.id, after }).body.data;
        if (
          node?.id !== suite.id ||
          node.commit?.oid !== commit.oid ||
          !suite.updatedAt ||
          node.updatedAt !== suite.updatedAt
        )
          unavailable('Check suite changed during read');
        return node.checkRuns;
      },
      ids,
    );
  }
  if (!merged && commit.statusCheckRollup !== null)
    complete(
      commit.statusCheckRollup?.contexts,
      (after) => more({ kind: 'contexts', after }).commit.statusCheckRollup?.contexts,
    );
  return { ...first, quota };
}

function requiredOf(commit) {
  const rollup = commit.statusCheckRollup;
  if (rollup === null && commit.checkSuites.nodes.length === 0) return [];
  return rollup.contexts.nodes.flatMap((check) => {
    if (typeof check?.isRequired !== 'boolean') unavailable('Missing check requirements');
    if (!check.isRequired) return [];
    const legacy = typeof check.context === 'string';
    const name = legacy ? check.context : check.name;
    const result = legacy
      ? check.state
      : check.status === 'COMPLETED'
        ? check.conclusion
        : check.status;
    if (!name || !result) unavailable('Incomplete required check');
    return [{ name, result, legacy }];
  });
}

function snapshot([input, repo, ...extra]) {
  if (
    extra.length > 0 ||
    input?.startsWith('-') ||
    input?.match(/[\r\n]/) ||
    (repo && !/^[\w.-]+\/[\w.-]+$/.test(repo))
  )
    unavailable('Expected a PR URL or a number or branch and optional owner/repo');
  const pull = input?.replace(/^#(?=\d+$)/, '');
  const url = pull?.includes('://') ? pullAt(pull) : null;
  if (pull?.includes('://') && (!url || repo)) unavailable('Invalid PR URL');
  const view = gh(viewArgs(pull ?? null, repo ?? null, true), url?.host);
  const resolved = viewedPull(view);
  if (!resolved) unavailable('PR unavailable');
  const { target, state } = resolved;
  const { host, number } = target;
  const head = JSON.parse(view).headRefOid;
  if (!/^[a-f0-9]{40}$/.test(head) || !['OPEN', 'CLOSED', 'MERGED'].includes(state))
    unavailable('Missing head or state');
  if (
    (url && target.url.toLowerCase() !== url.url.toLowerCase()) ||
    (repo && target.repo.toLowerCase() !== repo.toLowerCase()) ||
    (/^\d+$/.test(pull) && Number(pull) !== number)
  )
    unavailable('Wrong pull request');
  const merged = state === 'MERGED';
  const { body, commit, quota } = collect(target, state, head);
  const parsed = parsePull(JSON.stringify(body));
  if (merged && !parsed.mergedAt) unavailable('Missing merge time');
  const required = merged ? null : requiredOf(commit);
  const contexts = new Map(
    merged ? [] : commit.statusCheckRollup?.contexts.nodes.map((check) => [check.id, check]),
  );
  const names = new Set(required?.filter((check) => !check.legacy).map((check) => check.name));
  for (const suite of commit.checkSuites.nodes) {
    if (!suite?.status || (suite.status === 'COMPLETED' && !suite.conclusion))
      unavailable('Missing suite status');
    for (const run of suite.checkRuns.nodes) {
      const context = contexts.get(run.id);
      if (
        context &&
        ['name', 'status', 'conclusion', 'isRequired'].some((key) => context[key] !== run[key])
      )
        unavailable('Check run disagrees with rollup');
      if (
        !run?.name ||
        !run.status ||
        (!merged &&
          (typeof run.isRequired !== 'boolean' || (run.isRequired && !names.has(run.name)))) ||
        (run.status === 'COMPLETED' && !run.conclusion)
      )
        unavailable('Incomplete check run');
    }
  }
  for (const check of required ?? []) {
    parsed.isGated = true;
    if (check.legacy && ['ERROR', 'FAILURE'].includes(check.result))
      parsed.failedApps.push({ name: check.name, url: '' });
    if (
      ['PENDING', 'EXPECTED', 'QUEUED', 'IN_PROGRESS', 'WAITING', 'REQUESTED'].includes(
        check.result,
      )
    )
      parsed.isRequiredPending = true;
  }
  const now = Date.now();
  const verdict = verdictOf(parsed, {}, host, now);
  if (
    (verdict.kind === 'ready' || isDraftPassed(parsed, verdict)) &&
    (parsed.isRequiredPending ||
      (!parsed.isDraft && parsed.review === 'REVIEW_REQUIRED') ||
      required.some((check) => !PASSED.has(check.result)))
  )
    unavailable('Inconsistent merge and check data');
  const summary = lineOf({ ...target, pull: parsed, checkedAt: now }, now, {}, 100)
    .map((part) => part.text)
    .join('');
  return {
    kind: 'status',
    url: target.url,
    state,
    head,
    checkedCommit: commit.oid,
    checkedAt: new Date(now).toISOString(),
    draft: parsed.isDraft,
    merge: parsed.merge,
    reviewDecision: parsed.review,
    required,
    verdict: verdict.kind,
    summary,
    quota,
  };
}

try {
  const result = snapshot(process.argv.slice(2));
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (result.kind !== 'status') process.exitCode = 1;
} catch (error) {
  const kind = error.retryAfter ? 'rate-limited' : 'unavailable';
  const reason = error.constructor === Error ? error.message : 'Invalid GitHub response';
  process.stdout.write(
    `${JSON.stringify(error instanceof Stale ? error.result : { kind, reason, retryAfter: error.retryAfter })}\n`,
  );
  process.exitCode = 1;
}
