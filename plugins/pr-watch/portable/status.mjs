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

function page(connection) {
  if (connection?.pageInfo?.hasNextPage !== false || !Array.isArray(connection.nodes))
    unavailable('Incomplete checks');
  return connection.nodes;
}

function requiredOf(commit) {
  const rollup = commit.statusCheckRollup;
  if (rollup === null && commit.checkSuites.nodes.length === 0) return [];
  return page(rollup?.contexts).flatMap((check) => {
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
  const stdout = gh(statusArgs(host, target.repo, number, merged), host);
  const body = JSON.parse(stdout);
  const pr = body.data?.repository?.pullRequest;
  if (
    body.errors?.length ||
    !pr ||
    pr.number !== number ||
    pr.url !== target.url ||
    !pr.headRefOid ||
    !pr.state
  )
    unavailable('Incomplete PR data');
  if (pr.state !== state || pr.headRefOid !== head)
    return { kind: 'stale', url: target.url, head, observedHead: pr.headRefOid };
  const parsed = parsePull(stdout);
  const commit = merged ? pr.mergeCommit : pr.commits?.nodes?.[0]?.commit;
  if (!/^[a-f0-9]{40}$/.test(commit?.oid)) unavailable('Missing commit');
  if (!merged && commit.oid !== head)
    return { kind: 'stale', url: target.url, head, observedHead: commit.oid };
  if (
    typeof pr.isDraft !== 'boolean' ||
    !pr.baseRefName ||
    !pr.mergeStateStatus ||
    ![null, 'APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED'].includes(pr.reviewDecision) ||
    (merged && !parsed.mergedAt)
  )
    unavailable('Incomplete merge data');
  const required = merged ? null : requiredOf(commit);
  const names = new Set(required?.filter((check) => !check.legacy).map((check) => check.name));
  for (const suite of page(commit.checkSuites)) {
    if (!suite?.status || (suite.status === 'COMPLETED' && !suite.conclusion))
      unavailable('Missing suite status');
    for (const run of page(suite.checkRuns)) {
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
    quota: parseQuota(stdout),
  };
}

try {
  const result = snapshot(process.argv.slice(2));
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (result.kind !== 'status') process.exitCode = 1;
} catch (error) {
  const kind = error.retryAfter ? 'rate-limited' : 'unavailable';
  const reason = error.constructor === Error ? error.message : 'Invalid GitHub response';
  process.stdout.write(`${JSON.stringify({ kind, reason, retryAfter: error.retryAfter })}\n`);
  process.exitCode = 1;
}
