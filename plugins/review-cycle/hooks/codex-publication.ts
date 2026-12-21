import { approvalChannel } from '../scripts/codex-approval.mjs';
import { must, sha, sha256, treeOf, type Git } from './base/git';
import { asks, effective, stopBeforeOf, type StopBefore } from './publish/ladder';
import { inputOf, isBranchName, isRemoteName } from './publish/offers';
import { combinedReview } from './review/combined';
import { reviewPass, type ExecutionReceipt, type Runner } from './review/receipt';
import { legId, liveReviewRequest, type ReviewRequest } from './review/request';

type Action = { tool: 'git' } | { tool: 'gh' | 'mcp'; title: string; body: string; draft: boolean };
type Destination = {
  previous: string | null;
  repository: string;
  remote: string;
  branch: string;
  baseBranch: string;
};
export type Publication = Readonly<Destination & Action & { head: string; base: string }>;
export type Context = Destination &
  Action & {
    session: string;
    turn: string;
    call: string;
    request: ReviewRequest;
    receipts: readonly ExecutionReceipt[];
  };

export type ReviewHost = {
  root: string;
  git: Git;
  current: () => Promise<Context>;
};

// Issued by the coordinator for one assigned pass, never parsed from chat or tool arguments.
export type Assignment = Omit<Destination, 'previous'> & {
  session: string;
  passId: string;
  settings: () => Promise<Record<'user' | 'project' | 'local', StopBefore | null>>;
  reviewer: (id: string) => (Runner & { session: string | (() => string | undefined) }) | undefined;
  check: (request: ReviewRequest, command: string) => Promise<number>;
};

async function permission(job: Assignment, c: Context, write: Publication) {
  if (
    job.session !== c.session ||
    job.passId !== c.request.passId ||
    job.repository !== write.repository ||
    job.remote !== write.remote ||
    job.branch !== write.branch ||
    job.baseBranch !== write.baseBranch
  )
    return 'refuse';
  const { user, project, local } = await job.settings();
  if (
    ![user, project, local].every(
      (value) => value === null || (typeof value === 'string' && stopBeforeOf(value) === value),
    )
  )
    return 'refuse';
  const ladder = effective(user, project, local);
  if (!asks(ladder, 'merge')) return 'refuse';
  return asks(ladder, write.tool === 'git' ? 'push' : 'pr') ? 'ask' : ladder.stopBefore;
}

async function independentReview(job: Assignment, request: ReviewRequest) {
  const pass = reviewPass(request, 'coordinator');
  const checks = async () => {
    const observed = [];
    for (const command of request.checks) {
      const exit = await job.check(request, command);
      observed.push({
        command,
        source: 'observed' as const,
        status: exit === 0 ? ('passed' as const) : ('failed' as const),
        evidence: `exit ${exit}`,
      });
    }
    return observed;
  };
  let observed: ReturnType<typeof checks> | undefined;
  for (const leg of request.legs) {
    const id = legId(leg);
    const runner = job.reviewer(id);
    if (!runner) continue;
    const session = runner.session;
    if (typeof session !== 'function' && (!session?.trim() || session === job.session)) continue;
    await pass.run(id, {
      ...runner,
      async run(task) {
        const result = await runner.run(task);
        if (result.outcome !== 'completed') return result;
        const thread = typeof session === 'function' ? session() : session;
        if (!thread?.trim() || thread === job.session)
          throw new Error('Unverified reviewer session');
        observed ??= checks();
        return { ...result, observations: [...(result.observations ?? []), ...(await observed)] };
      },
    });
  }
  return pass.receipts();
}

function publication(c: Context): Publication {
  const { previous, repository, remote, branch, baseBranch, tool } = c;
  if (
    ![repository, remote, branch, baseBranch, c.session, c.turn, c.call].every(
      (s) => typeof s === 'string' && s.trim() !== '',
    ) ||
    (previous !== null && (!previous || sha(previous) !== previous)) ||
    !/^github\.com\/[\w-]+\/[\w.-]+$/.test(repository) ||
    !isRemoteName(remote) ||
    !isBranchName(branch) ||
    !isBranchName(baseBranch) ||
    branch === baseBranch
  )
    throw new Error('Unsupported destination');
  const { head, base } = c.request;
  const destination = { previous, repository, remote, branch, baseBranch, head, base };
  if (tool === 'git') return Object.freeze({ ...destination, tool });
  if (
    (tool === 'gh' || tool === 'mcp') &&
    typeof c.title === 'string' &&
    c.title.trim() &&
    typeof c.body === 'string' &&
    typeof c.draft === 'boolean'
  )
    return Object.freeze({ ...destination, tool, title: c.title, body: c.body, draft: c.draft });
  throw new Error('Unsupported action');
}

async function scopeOf(c: Context, write: Publication) {
  const { session, turn, call, request } = c;
  const { repository, remote, branch, base, head, tool } = write;
  const action = inputOf(
    tool === 'git' ? { step: 'push', remote, branch } : { step: 'pr', does: ['open'] },
  );
  const target = `refs/heads/${branch}`;
  return {
    session,
    turn,
    call,
    path: tool === 'mcp' ? 'mcp' : 'shell',
    action,
    repository,
    target,
    base,
    head,
    tree: request.tree,
    passId: request.passId,
    payload: await sha256(JSON.stringify(write)),
  };
}

export function matchesDestination(repository: string, url: string) {
  const slug = repository.slice('github.com/'.length);
  return [
    `https://${repository}`,
    `https://${repository}.git`,
    `git@github.com:${slug}.git`,
  ].includes(url);
}

async function refresh(host: ReviewHost, write: Publication, request: ReviewRequest) {
  const { git, root } = host;
  const { repository, remote, branch, baseBranch, base, head, tool } = write;
  const run = async (...args: string[]) => {
    const result = await must(args[0] ?? 'git', git(['git', ...args], { cwd: root }));
    return result.stdout.trimEnd();
  };
  for (const ref of [branch, baseBranch]) await run('check-ref-format', `refs/heads/${ref}`);
  const url = await run('remote', 'get-url', '--push', '--all', remote);
  if (!matchesDestination(repository, url)) throw new Error('Push destination changed');
  const baseRef = `refs/heads/${baseBranch}`;
  const target = `refs/heads/${branch}`;
  const headRef = await run('ls-remote', '--symref', url, 'HEAD');
  const defaultBranch = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(headRef)?.[1];
  if (!defaultBranch || defaultBranch === branch) throw new Error('Expected a topic branch');
  const refs = await run('ls-remote', '--refs', url, baseRef, target);
  const tips = new Map<string, string>();
  for (const line of refs.split('\n')) {
    const [id, name, ...rest] = line.split('\t');
    if (
      !name ||
      !id ||
      sha(id) !== id ||
      rest.length > 0 ||
      tips.has(name) ||
      ![baseRef, target].includes(name)
    )
      throw new Error('Invalid remote snapshot');
    tips.set(name, id);
  }
  if (
    (tips.get(target) ?? null) !== write.previous ||
    tips.get(baseRef) !== base ||
    (tool !== 'git' && tips.get(target) !== head)
  )
    throw new Error('Remote branch changed');
  if (tool === 'git' && tips.has(target))
    await run('--no-replace-objects', 'merge-base', '--is-ancestor', tips.get(target) ?? '', head);
  if ((await treeOf(git, root, head)) !== request.tree) throw new Error('Uncommitted review');
  return liveReviewRequest(git, root, { ...request, baseRef: base });
}

function incompletePlan(request: ReviewRequest) {
  return (
    request.pass !== 'review' ||
    !('base' in request.scope) ||
    request.scope.base !== request.base ||
    request.checks.length === 0 ||
    request.checks.some((command) => !command.trim()) ||
    !request.legs.some((leg) => leg.required) ||
    request.legs.some(
      (leg) => typeof leg.required !== 'boolean' || !['claude', 'codex'].includes(leg.provider),
    )
  );
}

async function coverage(host: ReviewHost, c: Context, write: Publication) {
  const { request, receipts } = c;
  if (
    receipts.some(
      (item) =>
        item.outcome === 'completed' &&
        (!item.model?.trim() ||
          item.observedTrees.length !== 2 ||
          !['static-analysis-only', 'partial', 'executed'].includes(item.grade)),
    )
  )
    return 'incomplete';
  const summary = await combinedReview(request, receipts, () => refresh(host, write, request));
  if (summary.coverage !== 'complete') return summary.coverage;
  if (summary.findings.some((f) => f.severity !== 'minor' && f.severity !== 'suggestion'))
    return 'blocking';
  if (
    summary.reviewers.some((r) =>
      r.checks.some(
        (check) =>
          check.status === 'failed' ||
          check.status === 'uncertain' ||
          (check.source === 'observed' && check.status !== 'passed'),
      ),
    )
  )
    return 'incomplete';
  return 'complete';
}

function hasWorkspace(host: ReviewHost) {
  return typeof host.root === 'string' && host.root.trim() !== '' && typeof host.git === 'function';
}

export function publicationGate(host?: ReviewHost, assignment?: Assignment) {
  const { prepare, evaluate, cancel, receipts } = gateFor(host, assignment);
  return { prepare, preview: (proof?: unknown) => evaluate(false, proof), cancel, receipts };
}

export function assignedPublication(
  host: ReviewHost,
  assignment: Assignment,
  deliver: (write: Publication) => Promise<'pushed' | 'opened'>,
) {
  const { evaluate, cancel, receipts } = gateFor(host, assignment, deliver);
  return { publish: () => evaluate(true), cancel, receipts };
}

function gateFor(
  host?: ReviewHost,
  assignment?: Assignment,
  deliver?: (write: Publication) => Promise<'pushed' | 'opened'>,
) {
  const attempted = new Set<'push' | 'pr'>();
  const approval = approvalChannel();
  const job = assignment && Object.freeze({ ...assignment, settings: () => assignment.settings() });
  let reviewed: ReturnType<typeof independentReview> | undefined;
  let busy = false;
  let revoked = false;

  async function prepare() {
    if (!host || !job || busy || revoked || !hasWorkspace(host)) return null;
    approval.cancel();
    busy = true;
    try {
      const c = await host.current();
      const write = publication(c);
      const scope = await scopeOf(c, write);
      if ((await permission(job, c, write)) !== 'ask' || revoked) return null;
      const prompt = approval.request(scope);
      return prompt && { ...prompt, write };
    } catch {
      return null;
    } finally {
      busy = false;
    }
  }

  async function evaluate(publish: boolean, proof?: unknown) {
    if (!host || !job || !hasWorkspace(host)) return 'unavailable';
    if (busy) return 'busy';
    if (revoked) return 'unapproved';
    busy = true;
    try {
      const c = await host.current();
      const evidence = JSON.stringify(c);
      const write = publication(c);
      const policy = await permission(job, c, write);
      if (policy === 'refuse' || revoked) return 'unapproved';
      const step = write.tool === 'git' ? 'push' : 'pr';
      if (
        publish &&
        (policy !== 'merge' ||
          !deliver ||
          write.tool === 'mcp' ||
          attempted.has(step) ||
          attempted.has('pr'))
      )
        return 'unapproved';
      if (
        proof !== undefined &&
        (policy !== 'ask' || !approval.consume(await scopeOf(c, write), proof))
      )
        return 'unapproved';
      if (incompletePlan(c.request)) return 'incomplete';
      if (
        c.receipts.some(
          (r) =>
            r.passId === job.passId &&
            r.outcome === 'completed' &&
            r.findings.some((f) => f.severity === 'critical' || f.severity === 'important'),
        )
      )
        return 'blocking';
      if (!reviewed) {
        const current = await refresh(host, write, c.request).catch(() => null);
        if (current?.passId !== job.passId) return 'stale';
        if (revoked) return 'unapproved';
        reviewed = independentReview(job, current);
      }
      const result = await coverage(host, { ...c, receipts: await reviewed }, write);
      if (result !== 'complete') return result;
      if ((await permission(job, c, write)) !== policy) return 'unapproved';
      if (JSON.stringify(c) !== evidence || JSON.stringify(await host.current()) !== evidence)
        return 'stale';
      if (revoked) return 'unapproved';
      if (publish && deliver) {
        attempted.add(step);
        try {
          return await deliver(write);
        } catch {
          revoked = true;
          return 'unknown';
        }
      }
      return policy === 'ask' && proof === undefined ? 'approval-required' : 'preview';
    } catch {
      return 'unavailable';
    } finally {
      busy = false;
      approval.cancel();
    }
  }

  return {
    prepare,
    evaluate,
    cancel: () => {
      revoked = true;
      approval.cancel();
    },
    receipts: async () => structuredClone((await reviewed) ?? []),
  };
}
