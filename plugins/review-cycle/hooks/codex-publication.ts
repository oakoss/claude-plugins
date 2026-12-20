import { must, sha, sha256, treeOf, type Git } from './base/git';
import { inputOf, isBranchName, isRemoteName } from './publish/offers';
import { combinedReview } from './review/combined';
import type { ExecutionReceipt } from './review/receipt';
import { liveReviewRequest, type ReviewRequest } from './review/request';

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
export type PublicationHost = {
  root: string;
  git: Git;
  current: () => Promise<Context>;
  approval: Channel;
  inspect: (write: Publication, key: string) => Promise<'absent' | 'applied' | 'unknown'>;
  // Atomically check the expected refs and reserve the operation key before writing.
  commitIfUnchanged: (write: Publication, key: string) => Promise<void>;
};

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

async function refresh(host: PublicationHost, write: Publication, request: ReviewRequest) {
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

async function coverage(host: PublicationHost, c: Context, write: Publication) {
  const { request, receipts } = c;
  if (
    !('base' in request.scope) ||
    request.scope.base !== request.base ||
    request.checks.length === 0 ||
    request.checks.some((command) => !command.trim()) ||
    !request.legs.some((leg) => leg.required) ||
    request.legs.some(
      (leg) => typeof leg.required !== 'boolean' || !['claude', 'codex'].includes(leg.provider),
    ) ||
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

function hasWorkspace(host: PublicationHost) {
  return typeof host.root === 'string' && host.root.trim() !== '' && typeof host.git === 'function';
}

export function publicationGate(host?: PublicationHost) {
  let busy = false;
  let generation = 0;
  let pending: object | null = null;
  let binding = '';
  function cancel() {
    generation++;
    pending = null;
    binding = '';
    host?.approval?.cancel?.();
  }

  async function prepare() {
    if (!host || busy) return null;
    busy = true;
    try {
      cancel();
      const at = generation;
      const c = await host.current();
      const write = publication(c);
      const scope = await scopeOf(c, write);
      if (
        at !== generation ||
        !hasWorkspace(host) ||
        typeof host.inspect !== 'function' ||
        typeof host.commitIfUnchanged !== 'function' ||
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

  async function publish(response: unknown) {
    if (!host) return 'unavailable';
    if (busy) return 'busy';
    busy = true;
    const at = generation;
    const proof = pending;
    pending = null;
    let started = false;
    try {
      if (!proof || typeof proof !== 'object' || proof !== response) return 'unapproved';
      const c = await host.current();
      const write = publication(c);
      const scope = await scopeOf(c, write);
      if (JSON.stringify(scope) !== binding) return 'unapproved';
      const evidence = JSON.stringify(c);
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
      const prior = await host.inspect(write, key);
      if (prior === 'applied') return 'already-applied';
      if (prior !== 'absent') return 'unknown';
      if (at !== generation || JSON.stringify(c) !== evidence) return 'stale';
      if (!hasWorkspace(host)) return 'unavailable';
      const result = await coverage(host, c, write);
      if (result !== 'complete') return result;
      if (JSON.stringify(c) !== evidence || JSON.stringify(await host.current()) !== evidence)
        return 'stale';
      if (at !== generation || !Object.is(host.approval.consume(scope, proof), true))
        return 'unapproved';
      started = true;
      await host.commitIfUnchanged(write, key);
      if (at !== generation) return 'unknown';
      const observed = await host.inspect(write, key);
      return observed === 'applied' && at === generation ? 'published' : 'unknown';
    } catch {
      return started ? 'unknown' : 'unavailable';
    } finally {
      busy = false;
      cancel();
    }
  }
  return { prepare, publish, cancel };
}
