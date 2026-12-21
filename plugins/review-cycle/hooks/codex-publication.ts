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

type Channel = {
  request: (scope: object) => { display: object; confirm: () => object | null } | null;
  consume: (scope: object, proof: unknown) => boolean;
  cancel: () => void;
};

// Only the trusted coordinator supplies these bindings. An RPC caller never supplies
// a command, review, channel, destination resolver or write implementation.
export type ReviewHost = {
  root: string;
  git: Git;
  current: () => Promise<Context>;
  approval: Channel;
};

export type PublicationHost = ReviewHost & {
  inspect: (write: Publication, key: string) => Promise<'absent' | 'applied' | 'unknown'>;
  // Atomically check the expected refs and reserve the operation key before writing.
  commitIfUnchanged: (write: Publication, key: string) => Promise<void>;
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
  return asks(ladder, write.tool === 'git' ? 'push' : 'pr') ? 'ask' : 'automatic';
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

async function refresh(
  host: ReviewHost,
  write: Publication,
  request: ReviewRequest,
  assigned: boolean,
) {
  const { git, root } = host;
  const { repository, remote, branch, baseBranch, base, head, tool } = write;
  const run = async (...args: string[]) => {
    const result = await must(args[0] ?? 'git', git(['git', ...args], { cwd: root }));
    return result.stdout.trimEnd();
  };
  for (const ref of [branch, baseBranch]) await run('check-ref-format', `refs/heads/${ref}`);
  const url = await run('remote', 'get-url', '--push', '--all', remote);
  const slug = repository.slice('github.com/'.length);
  if (
    ![`https://${repository}`, `https://${repository}.git`, `git@github.com:${slug}.git`].includes(
      url,
    )
  )
    throw new Error('Push destination changed');
  const baseRef = `refs/heads/${baseBranch}`;
  const target = `refs/heads/${branch}`;
  if (assigned) {
    const headRef = await run('ls-remote', '--symref', url, 'HEAD');
    const defaultBranch = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(headRef)?.[1];
    if (!defaultBranch || defaultBranch === branch) throw new Error('Expected a topic branch');
  }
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
    await run('merge-base', '--is-ancestor', tips.get(target) ?? '', head);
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

async function coverage(host: ReviewHost, c: Context, write: Publication, assigned: boolean) {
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
  const summary = await combinedReview(request, receipts, () =>
    refresh(host, write, request, assigned),
  );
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

export function publicationGate(host?: PublicationHost, assignment?: Assignment) {
  return gateFor(host, assignment, host);
}

export function previewGate(host: ReviewHost, assignment: Assignment) {
  return gateFor(host, assignment);
}

function gateFor(host?: ReviewHost, assignment?: Assignment, writer?: PublicationHost) {
  const job = assignment && Object.freeze({ ...assignment, settings: () => assignment.settings() });
  let reviewed: ReturnType<typeof independentReview> | undefined;
  const attempted = new Set<string>();
  let busy = false;
  let generation = 0;
  let pending: object | null = null;
  let binding = '';
  let revoked = false;
  function clearDecision() {
    generation++;
    pending = null;
    binding = '';
    host?.approval?.cancel?.();
  }

  async function prepare() {
    if (!host || busy) return null;
    busy = true;
    try {
      clearDecision();
      const at = generation;
      const c = await host.current();
      const write = publication(c);
      const scope = await scopeOf(c, write);
      if (
        at !== generation ||
        !hasWorkspace(host) ||
        (writer &&
          (typeof writer.inspect !== 'function' ||
            typeof writer.commitIfUnchanged !== 'function')) ||
        typeof host.approval?.cancel !== 'function' ||
        typeof host.approval?.consume !== 'function'
      )
        return null;
      const prompt = host.approval.request(scope);
      if (!prompt) return null;
      return {
        display: prompt.display,
        write,
        confirm() {
          if (at !== generation || busy || pending) return;
          binding = JSON.stringify(scope);
          pending = prompt.confirm();
          return pending;
        },
      };
    } catch {
      return null;
    } finally {
      busy = false;
    }
  }

  async function dispatch(response: unknown, assigned: boolean) {
    if (!host) return 'unavailable';
    if (busy) return 'busy';
    busy = true;
    const at = generation;
    const proof = pending;
    pending = null;
    let started = false;
    try {
      if (!assigned && (!proof || typeof proof !== 'object' || proof !== response))
        return 'unapproved';
      const c = await host.current();
      const evidence = JSON.stringify(c);
      const write = publication(c);
      const scope = await scopeOf(c, write);
      if (!assigned && JSON.stringify(scope) !== binding) return 'unapproved';
      const policy = job && (assigned || !writer) ? await permission(job, c, write) : 'refuse';
      if ((assigned || !writer) && (revoked || policy === 'refuse')) return 'unapproved';
      if (writer && assigned && policy !== 'automatic') return 'unapproved';
      // A retry over a different transport must reconcile the same logical write.
      const key = await sha256(
        JSON.stringify([
          write.repository.toLowerCase(),
          write.branch,
          write.baseBranch,
          write.head,
          write.tool === 'git' ? 'push' : 'open',
        ]),
      );
      if (writer) {
        const prior = await writer.inspect(write, key);
        if (prior === 'applied') return 'already-applied';
        if (prior !== 'absent') return 'unknown';
      }
      if (assigned && attempted.has(key)) return 'unapproved';
      if (at !== generation || JSON.stringify(c) !== evidence) return 'stale';
      if (!hasWorkspace(host)) return 'unavailable';
      if (incompletePlan(c.request)) return 'incomplete';
      if (
        job &&
        c.receipts.some(
          (r) =>
            r.passId === job.passId &&
            r.outcome === 'completed' &&
            r.findings.some((f) => f.severity === 'critical' || f.severity === 'important'),
        )
      )
        return 'blocking';
      if (job && !reviewed) {
        const current = await refresh(host, write, c.request, true).catch(() => null);
        if (current?.passId !== job.passId || at !== generation) return 'stale';
        reviewed = independentReview(job, current);
      }
      const result = await coverage(
        host,
        reviewed ? { ...c, receipts: await reviewed } : c,
        write,
        job !== undefined,
      );
      if (result !== 'complete') return result;
      if (job && (assigned || !writer) && (await permission(job, c, write)) !== policy)
        return 'unapproved';
      if (JSON.stringify(c) !== evidence || JSON.stringify(await host.current()) !== evidence)
        return 'stale';
      if (at !== generation || (!assigned && !Object.is(host.approval.consume(scope, proof), true)))
        return 'unapproved';
      if (!writer) return assigned && policy === 'ask' ? 'approval-required' : 'preview';
      attempted.add(key);
      started = true;
      await writer.commitIfUnchanged(write, key);
      if (at !== generation) return 'unknown';
      const observed = await writer.inspect(write, key);
      return observed === 'applied' && at === generation ? 'published' : 'unknown';
    } catch {
      return started ? 'unknown' : 'unavailable';
    } finally {
      busy = false;
      clearDecision();
    }
  }
  return {
    prepare,
    cancel() {
      revoked = true;
      clearDecision();
    },
    publish: (response: unknown) => dispatch(response, false),
    publishAssigned: () => dispatch(undefined, true),
    receipts: async () => structuredClone((await reviewed) ?? []),
  };
}
