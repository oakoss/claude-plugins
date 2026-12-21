import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { codexPreflight } from '../../codex-preflight';
import * as codex from '../../codex-review';
import {
  headOf,
  repoAt,
  reviewablePaths,
  snapshotOf,
  worktreeTree,
  type Git,
} from '../../hooks/base/git';
import { CONFIG_PATH, EMPTY_TREE } from '../../hooks/base/repo-config';
import {
  publicationGate,
  type PublicationHost,
  type Context,
  type Assignment,
} from '../../hooks/codex-publication';
import { coverageOf } from '../../hooks/review/coverage-git';
import { reviewPass } from '../../hooks/review/receipt';
import { liveReviewRequest } from '../../hooks/review/request';
import { approvalChannel } from '../../scripts/codex-approval.mjs';
import { finding } from './review-fixture';

// Real git in a scratch repository, so the trees and paths the gate compares
// are git's own. The user's config and global ignore file are kept out, and
// identity is set per call.
const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  XDG_CONFIG_HOME: '/dev/null',
  LC_ALL: 'C',
};
const IDENTITY = [
  '-c',
  'user.name=t',
  '-c',
  'user.email=t@t',
  '-c',
  'commit.gpgSign=false',
  '-c',
  'init.defaultBranch=main',
];

let dir = '';
let repo = '';

function g(...args: string[]): string {
  const r = spawnSync('git', [...IDENTITY, ...args], { cwd: repo, env: ENV, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

const git: Git = async (argv, opts = {}) => {
  const r = spawnSync(argv[0] ?? '', argv.slice(1), {
    cwd: opts.cwd,
    env: { ...ENV, ...opts.env },
    input: opts.stdin,
    encoding: 'utf8',
  });
  return { exitCode: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
};

function write(path: string, text: string): void {
  mkdirSync(join(repo, path, '..'), { recursive: true });
  writeFileSync(join(repo, path), text);
}

function commit(path: string, text: string): string {
  write(path, text);
  g('add', path);
  g('commit', '-q', '-m', path);
  return g('rev-parse', 'HEAD');
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rc-git-trees-'));
  repo = join(dir, 'repo');
  mkdirSync(repo);
  g('init', '-q');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test('rechecks the working tree, HEAD and named base on every summary', async () => {
  commit('a.ts', 'original');
  g('branch', 'base');
  const next = commit('a.ts', 'intermediate');
  commit('a.ts', 'changed');
  const baseRefName = 'refs/heads/base';
  const read = (baseRef = baseRefName) =>
    liveReviewRequest(git, repo, {
      cycleId: 'review',
      iteration: 1,
      baseRef,
      tier: 'full',
      pass: 'review',
      intent: 'Change a',
      checks: [],
      legs: [{ provider: 'codex', role: 'code-reviewer', required: true }],
    });
  const request = await read();
  expect(request.paths).toEqual(['a.ts']);
  const pass = reviewPass(request, 'coordinator');
  await pass.run('codex/code-reviewer', {
    provider: 'codex',
    model: 'fixture',
    run: (task) => ({
      outcome: 'completed',
      observedTrees: [task.tree, task.tree],
      report: { version: 1, passId: task.passId, legId: task.legId, checks: [], findings: [] },
    }),
  });
  expect(await pass.summary(read)).toMatchObject({ coverage: 'complete' });
  expect(await pass.summary(() => read('refs/heads/missing'))).toMatchObject({
    coverage: 'stale',
    stale: ['current snapshot unavailable'],
  });
  g('update-ref', baseRefName, next);
  expect(await pass.summary(read)).toMatchObject({ coverage: 'stale', stale: ['base'] });
  g('commit', '--allow-empty', '-qm', 'same tree');
  expect(await pass.summary(read)).toMatchObject({ coverage: 'stale', stale: ['base', 'head'] });
  write('new.ts', 'untracked');
  expect(await pass.summary(read)).toMatchObject({
    coverage: 'stale',
    stale: ['base', 'head', 'tree'],
  });
});

async function publicationFixture(tool: 'git' | 'gh' | 'mcp' = 'git') {
  const base = commit('a.ts', 'original');
  const remote = join(dir, 'destination.git');
  g('init', '--bare', '-q', remote);
  g('push', '-q', remote, 'HEAD:refs/heads/main');
  const head = commit('a.ts', 'changed');
  if (tool !== 'git') g('push', '-q', remote, 'HEAD:refs/heads/topic');
  const url = 'https://github.com/acme/project.git';
  g('remote', 'add', 'origin', url);
  const request = await liveReviewRequest(git, repo, {
    baseRef: base,
    cycleId: 'test',
    iteration: 1,
    tier: 'full',
    pass: 'review',
    intent: 'Change a',
    checks: ['git diff --check'],
    legs: [{ provider: 'codex', role: 'code-reviewer', required: true }],
  });
  const pass = reviewPass(request, 'coordinator');
  const check = g('diff', '--check', base, head);
  const receipt = await pass.run('codex/code-reviewer', {
    provider: 'codex',
    model: 'fixture',
    run: (task) => ({
      outcome: 'completed',
      observedTrees: [task.tree, task.tree],
      observations: [
        {
          command: 'git diff --check',
          status: 'passed',
          source: 'observed',
          evidence: check || 'exit 0',
        },
      ],
      report: { version: 1, passId: task.passId, legId: task.legId, checks: [], findings: [] },
    }),
  });
  if (receipt.outcome !== 'completed') throw new Error('fixture report failed');
  const operation =
    tool === 'git' ? { tool } : { tool, title: 'Change a', body: 'Details', draft: true };
  const context: Context = {
    ...operation,
    session: 'session',
    turn: 'turn',
    call: 'call',
    repository: 'github.com/acme/project',
    remote: 'origin',
    baseBranch: 'main',
    branch: 'topic',
    previous: tool === 'git' ? null : head,
    request,
    receipts: [receipt],
  };
  let offline = false;
  const refresh = vi.fn();
  const local: Git = async (argv, options) => {
    if (argv[1] !== 'ls-remote') return git(argv, options);
    refresh();
    if (offline || argv[3] !== url) throw new Error('destination unavailable');
    return git([...argv.slice(0, 3), remote, ...argv.slice(4)], options);
  };
  const events: string[] = [];
  const ledger = new Set<string>();
  const host: PublicationHost = {
    current: async () => context,
    root: repo,
    git: local,
    approval: { ...approvalChannel() },
    inspect: async (write, key) => {
      events.push('inspect');
      if (write.tool === 'git')
        return g('ls-remote', remote, 'refs/heads/topic').startsWith(write.head)
          ? 'applied'
          : 'absent';
      return ledger.has(key) ? 'applied' : 'absent';
    },
    commitIfUnchanged: async (write, key) => {
      events.push(write.tool);
      if (write.tool === 'git') g('push', '-q', remote, `${write.head}:refs/heads/${write.branch}`);
      else ledger.add(key);
    },
  };
  const gate = publicationGate(host);
  const approve = async () => {
    const prompt = await gate.prepare();
    if (!prompt) throw new Error('no prompt');
    return prompt.confirm();
  };
  return {
    gate,
    approve,
    host,
    context,
    events,
    refresh,
    receipt,
    remote,
    disconnect: () => {
      offline = true;
    },
  };
}

async function assignedFixture(tool: 'git' | 'gh' | 'mcp' = 'git') {
  const fixture = await publicationFixture(tool);
  const { context, host } = fixture;
  const review = vi.fn();
  const check = vi.fn(async () => {
    const result = await git(
      ['git', 'diff', '--check', context.request.base, context.request.head],
      { cwd: repo },
    );
    return result.exitCode;
  });
  const job: Assignment = {
    session: context.session,
    passId: context.request.passId,
    repository: context.repository,
    remote: context.remote,
    branch: context.branch,
    baseBranch: context.baseBranch,
    settings: async () => ({ user: 'merge', project: null, local: null }),
    reviewer: () => ({
      session: 'separate-reviewer',
      provider: 'codex',
      model: 'fixture',
      run(task) {
        return {
          outcome: 'completed',
          observedTrees: [task.tree, task.tree],
          observations: [],
          report: {
            version: 1,
            passId: task.passId,
            legId: task.legId,
            checks: [],
            findings: review(task) ?? [],
          },
        };
      },
    }),
    check,
  };
  return { ...fixture, job, review, check, assigned: () => publicationGate(host, job) };
}

async function local(tool: 'git' | 'gh' = 'git') {
  const { host, job, context, events, review } = await assignedFixture(tool);
  const reviewer = vi.spyOn(codex, 'codexReviewer').mockImplementation((_root, _signal, thread) => {
    thread?.('independent');
    return job.reviewer('codex/code-reviewer')!;
  });
  job.settings = async () => ({ user: 'push', project: null, local: null });
  const client = codexPreflight(host, job);
  const request = {
    method: 'item/commandExecution/requestApproval',
    id: 7,
    params: {
      threadId: context.session,
      turnId: context.turn,
      itemId: context.call,
      cwd: repo,
      kind: 'command',
      command:
        tool === 'git'
          ? `/bin/zsh -lc 'git push --dry-run origin ${context.request.head}:refs/heads/topic'`
          : 'gh pr create --dry-run --repo github.com/acme/project --head topic --base main --draft',
      availableDecisions: ['accept', 'cancel'],
    },
  };
  const present = vi.fn(async () => ({ decision: 'accept' }));
  return { client, request, present, job, reviewer, context, events, review };
}

describe('on-demand Codex preflight', () => {
  afterEach(() => vi.restoreAllMocks());

  test.each(['git', 'gh'] as const)(
    'a one-time native %s decision previews only and cancels the command',
    async (tool) => {
      const { client, request, present, reviewer, events } = await local(tool);
      expect(await client.preview()).toBe('approval-required');
      expect(await client.onApproval(request, present)).toEqual({
        decision: 'cancel',
        status: 'preview',
      });
      expect(present).toHaveBeenCalledWith(
        request,
        expect.objectContaining({ target: 'refs/heads/topic' }),
        expect.objectContaining({ tool, branch: 'topic' }),
      );
      expect(await client.onApproval(request, present)).toEqual({
        decision: 'cancel',
        status: 'unapproved',
      });
      expect(present).toHaveBeenCalledTimes(1);
      expect(reviewer).toHaveBeenCalledTimes(1);
      expect(await client.receipts()).toMatchObject([
        { checks: [{ command: 'git diff --check', source: 'observed', status: 'passed' }] },
      ]);
      expect(events).toEqual([]);
    },
  );

  test('rejects unrelated native commands, forged approvals and scope drift before spending a review', async () => {
    const { client, request, present, reviewer } = await local();
    let id = 0;
    for (const change of [
      { threadId: 'other' },
      { turnId: 'prior' },
      { itemId: 'queued' },
      { cwd: '/' },
      { kind: 'network' },
      { availableDecisions: ['cancel'] },
      { command: 'git push origin topic' },
    ]) {
      const reply = await client.onApproval(
        { ...request, id: ++id, params: { ...request.params, ...change } },
        present,
      );
      expect(reply).toEqual({ decision: 'cancel', status: 'unapproved' });
    }
    expect(
      await client.onApproval({ ...request, id: ++id, method: 'thread/queue/add' }, present),
    ).toMatchObject({ status: 'unapproved' });
    expect(present).not.toHaveBeenCalled();
    expect(reviewer).not.toHaveBeenCalled();
  });

  test('decline, session-wide approval, cancellation and changed code grant no preview', async () => {
    const { client, request, present, events } = await local();
    for (const decision of ['cancel', 'acceptForSession']) {
      present.mockResolvedValueOnce({ decision });
      expect(await client.onApproval({ ...request, id: decision }, present)).toMatchObject({
        status: 'unapproved',
      });
    }
    present.mockImplementationOnce(async () => {
      write('extra', 'changed');
      return { decision: 'accept' };
    });
    expect(await client.onApproval(request, present)).toEqual({
      decision: 'cancel',
      status: 'stale',
    });
    client.cancel();
    expect(await client.preview()).toBe('unapproved');
    expect(events).toEqual([]);
  }, 15_000);

  test('cancellation settles an unanswered native prompt and ignores a late click', async () => {
    const { client, request, events } = await local();
    const opened = Promise.withResolvers<void>();
    const choice = Promise.withResolvers<{ decision: string }>();
    const result = client.onApproval(request, () => {
      opened.resolve();
      return choice.promise;
    });
    await opened.promise;
    expect(await client.preview()).toBe('busy');
    client.cancel();
    expect(await result).toEqual({ decision: 'cancel', status: 'unapproved' });
    choice.resolve({ decision: 'accept' });
    expect(await client.preview()).toBe('unapproved');
    expect(events).toEqual([]);
  });

  test.each(['same', 'missing'])('no fallback for a %s reviewer identity', async (identity) => {
    const { client, context, reviewer, job, present, request } = await local();
    reviewer.mockImplementation((_root, _signal, thread) => {
      if (identity === 'same') thread?.(context.session);
      return job.reviewer('codex/code-reviewer')!;
    });
    expect(await client.onApproval(request, present)).toMatchObject({ status: 'incomplete' });
    expect(present).not.toHaveBeenCalled();
    expect(reviewer).toHaveBeenCalledTimes(1);
  });

  test('a critical finding prevents a prompt even with a prior clean receipt', async () => {
    const { client, review, request, present } = await local();
    review.mockReturnValueOnce([{ ...finding, severity: 'critical' }]);
    expect(await client.onApproval(request, present)).toEqual({
      decision: 'cancel',
      status: 'blocking',
    });
    expect(present).not.toHaveBeenCalled();
  });

  test('automatic assigned work has no access to the supplied host writer', async () => {
    const { client, job, events } = await local();
    job.settings = async () => ({ user: 'merge', project: null, local: null });
    expect(await client.preview()).toBe('preview');
    expect(events).toEqual([]);
  });
});

describe('Codex publication service', () => {
  test('an assigned push and PR share one independent review without a prompt', async () => {
    const { assigned, context, host, review, check, events } = await assignedFixture();
    const prompt = vi.spyOn(host.approval, 'request');
    const gate = assigned();
    context.receipts = [];
    expect(await gate.publish({ approved: true })).toBe('unapproved');
    expect(await gate.publishAssigned()).toBe('published');
    Object.assign(context, {
      tool: 'gh',
      title: 'Change a',
      body: 'Details',
      draft: true,
      previous: context.request.head,
      call: 'open',
    });
    expect(await gate.publishAssigned()).toBe('published');
    expect(review).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ mode: 'report-only', delegate: false }),
    );
    expect(check).toHaveBeenCalledTimes(1);
    expect(prompt).not.toHaveBeenCalled();
    expect(events.filter((e) => e !== 'inspect')).toEqual(['git', 'gh']);
    Object.assign(context, { tool: 'merge', approved: true, ci: 'passed' });
    expect(await gate.publishAssigned()).toBe('unavailable');
    expect(events).not.toContain('merge');
  });

  test('only a matching assignment and an opted-in ladder permit a PR', async () => {
    const { assigned, host, job, gate, review, events } = await assignedFixture('mcp');
    expect(await gate.publishAssigned()).toBe('unapproved');
    const settings = job.settings;
    for (const user of [null, 'push', 'open PR', 'release'] as const) {
      job.settings = async () => ({ user, project: null, local: null });
      expect(await assigned().publishAssigned()).toBe('unapproved');
    }
    job.settings = async () => ({ user: 'merge', project: 'push', local: null });
    expect(await assigned().publishAssigned()).toBe('unapproved');
    job.settings = settings;
    for (const key of [
      'branch',
      'baseBranch',
      'session',
      'repository',
      'remote',
      'passId',
    ] as const) {
      expect(await publicationGate(host, { ...job, [key]: 'other' }).publishAssigned()).toBe(
        'unapproved',
      );
    }
    expect(review).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    expect(await assigned().publishAssigned()).toBe('published');
  });

  test('open PR stops after a reviewed push and requires a one-use decision for the PR', async () => {
    const { assigned, job, context, review } = await assignedFixture();
    job.settings = async () => ({ user: 'merge', project: 'open PR', local: null });
    const gate = assigned();
    expect(await gate.publishAssigned()).toBe('published');
    Object.assign(context, {
      tool: 'gh',
      title: 'Change a',
      body: '',
      draft: true,
      previous: context.request.head,
    });
    expect(await gate.publishAssigned()).toBe('unapproved');
    const prompt = await gate.prepare();
    const proof = prompt?.confirm();
    expect(await gate.publish(proof)).toBe('published');
    expect(await gate.publish(proof)).toBe('unapproved');
    expect(review).toHaveBeenCalledTimes(1);
  });

  test('preexisting receipts cannot replace an independent reviewer or executed checks', async () => {
    const { job, assigned, context, review, check, events, receipt } = await assignedFixture();
    context.receipts = [{ ...receipt, findings: [{ ...finding, severity: 'critical' }] }];
    expect(await assigned().publishAssigned()).toBe('blocking');
    context.receipts = [receipt];
    const reviewer = job.reviewer;
    job.reviewer = vi.fn();
    expect(await assigned().publishAssigned()).toBe('incomplete');
    job.reviewer = (leg) => ({ ...reviewer(leg)!, session: context.session });
    expect(await assigned().publishAssigned()).toBe('incomplete');
    expect(review).not.toHaveBeenCalled();
    job.reviewer = reviewer;
    check.mockResolvedValueOnce(1);
    expect(await assigned().publishAssigned()).toBe('incomplete');
    review.mockReturnValueOnce([{ ...finding, severity: 'important' }]);
    const gate = assigned();
    expect(await gate.publishAssigned()).toBe('blocking');
    const reports = await gate.receipts();
    expect(reports).toMatchObject([{ findings: [{ severity: 'important' }] }]);
    reports.splice(0);
    expect(await gate.publishAssigned()).toBe('blocking');
    expect(review).toHaveBeenCalledTimes(2);
    expect(events).not.toContain('git');
  }, 15_000);

  test('cancelling during review revokes the assignment and prevents later dispatch', async () => {
    const { assigned, review, events } = await assignedFixture();
    const gate = assigned();
    review.mockImplementationOnce(() => gate.cancel());
    expect(await gate.publishAssigned()).toBe('unapproved');
    expect(await gate.publishAssigned()).toBe('unapproved');
    expect(events).toEqual(['inspect']);
  });

  test('a reviewed push cannot open a PR after feedback changes the snapshot', async () => {
    const { assigned, context, events } = await assignedFixture();
    const gate = assigned();
    expect(await gate.publishAssigned()).toBe('published');
    commit('a.ts', 'feedback fix');
    Object.assign(context, {
      tool: 'mcp',
      title: 'Fix',
      body: '',
      draft: false,
      previous: context.request.head,
    });
    expect(await gate.publishAssigned()).toBe('stale');
    expect(events).not.toContain('mcp');
  });

  test('rechecks settings, remote default and snapshot and never retries an uncertain write', async () => {
    const { job, assigned, host, remote, events, review } = await assignedFixture();
    const settings = job.settings;
    review.mockImplementationOnce(() => {
      job.settings = async () => ({ user: 'push', project: null, local: null });
    });
    expect(await assigned().publishAssigned()).toBe('unapproved');
    job.settings = settings;
    g('--git-dir', remote, 'symbolic-ref', 'HEAD', 'refs/heads/topic');
    expect(await assigned().publishAssigned()).toBe('stale');
    g('--git-dir', remote, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    review.mockImplementationOnce(() => {
      write('extra', 'changed');
    });
    expect(await assigned().publishAssigned()).toBe('stale');
    rmSync(join(repo, 'extra'));
    host.commitIfUnchanged = async () => {
      events.push('attempt');
      throw new Error('lost connection');
    };
    const gate = assigned();
    expect(await gate.publishAssigned()).toBe('unknown');
    expect(await gate.publishAssigned()).toBe('unapproved');
    expect(events.filter((e) => e !== 'inspect')).toEqual(['attempt']);
  }, 15_000);
  test.each(['git', 'gh', 'mcp'] as const)(
    '%s refuses a remote tip ahead of the reviewed head even when it matches previous',
    async (tool) => {
      const { gate, approve, context, events, remote } = await publicationFixture(tool);
      const tip = g('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'remote change');
      g('push', '-q', remote, `${tip}:refs/heads/topic`);
      context.previous = tip;
      expect(await gate.publish(await approve())).toBe('stale');
      expect(events).not.toContain(tool);
    },
  );

  for (const tool of ['git', 'gh', 'mcp'] as const) {
    test(`${tool} rejects a direct call, a copied decision, approval drift and replay`, async () => {
      const { gate, approve, context, events, refresh, host } = await publicationFixture(tool);
      expect(await gate.publish({ approved: true })).toBe('unapproved');
      const proof = await approve();
      expect(await gate.publish(structuredClone(proof))).toBe('unapproved');
      expect(await gate.publish(proof)).toBe('unapproved');
      const stale = await approve();
      context.branch = 'elsewhere';
      expect(await gate.publish(stale)).toBe('unapproved');
      context.branch = 'topic';
      if (context.tool !== 'git') {
        const old = await approve();
        context.body = 'different';
        expect(await gate.publish(old)).toBe('unapproved');
      }
      const consume = host.approval.consume;
      host.approval.consume = () => false;
      expect(await gate.publish(await approve())).toBe('unapproved');
      expect(events).toEqual(['inspect']);
      host.approval.consume = consume;
      const valid = await approve();
      expect(await gate.publish(valid)).toBe('published');
      expect(await gate.publish(valid)).toBe('unapproved');
      expect(events).toEqual(['inspect', 'inspect', tool, 'inspect']);
      expect(refresh).toHaveBeenCalledTimes(2);
    }, 15_000);
  }

  test('requires live coverage, observed successful checks and no blocking findings independently', async () => {
    const { gate, approve, context, receipt, events } = await publicationFixture();
    const attempt = async () => gate.publish(await approve());
    context.receipts = [];
    expect(await attempt()).toBe('incomplete');
    context.receipts = [
      { ...receipt, checks: receipt.checks.map((check) => ({ ...check, source: 'reported' })) },
    ];
    expect(await attempt()).toBe('incomplete');
    context.receipts = [{ ...receipt, checks: [] }];
    expect(await attempt()).toBe('incomplete');
    context.receipts = [
      { ...receipt, observedTrees: [receipt.observedTrees[0], context.request.base] },
    ];
    expect(await attempt()).toBe('stale');
    context.receipts = [{ ...receipt, findings: [{ ...finding, severity: 'important' }] }];
    expect(await attempt()).toBe('blocking');
    context.receipts = [receipt];
    context.request = { ...context.request, intent: 'another review' };
    expect(await attempt()).toBe('stale');
    expect(events).not.toContain('git');
  }, 15_000);

  test('failed refresh, changed push URL, remote base drift, untracked work and new HEAD all deny', async () => {
    const { gate, approve, events, remote, disconnect, context } = await publicationFixture();
    const attempt = async () => gate.publish(await approve());
    g('remote', 'set-url', '--push', 'origin', 'https://github.com/acme/other.git');
    expect(await attempt()).toBe('stale');
    g('remote', 'set-url', '--push', 'origin', 'https://github.com/acme/project.git');
    write('extra', 'untracked');
    expect(await attempt()).toBe('stale');
    rmSync(join(repo, 'extra'));
    g('commit', '--allow-empty', '-qm', 'same tree');
    expect(await attempt()).toBe('stale');
    g('switch', '--detach', context.request.head);
    g('push', '-q', remote, 'HEAD:refs/heads/main');
    expect(await attempt()).toBe('stale');
    disconnect();
    expect(await attempt()).toBe('stale');
    expect(events).not.toContain('git');
  }, 15_000);

  test('refuses a moved target and lost access to the approval service', async () => {
    const { gate, approve, host, events, remote, context } = await publicationFixture('mcp');
    const proof = await approve();
    g('push', '-q', remote, ':refs/heads/topic');
    expect(await gate.publish(proof)).toBe('stale');
    g('push', '-q', remote, `${context.request.head}:refs/heads/topic`);
    const approved = await approve();
    Reflect.deleteProperty(host, 'approval');
    expect(await gate.publish(approved)).toBe('unavailable');
    expect(await gate.prepare()).toBeNull();
    expect(events).not.toContain('mcp');
  }, 15_000);

  test('cancellation invalidates a pending dispatch and serializes overlapping calls', async () => {
    const { gate, approve, host, events } = await publicationFixture();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<'absent'>();
    host.inspect = async () => {
      entered.resolve();
      return release.promise;
    };
    const proof = await approve();
    const publishing = gate.publish(proof);
    await entered.promise;
    expect(await gate.publish(proof)).toBe('busy');
    expect(await gate.prepare()).toBeNull();
    gate.cancel();
    release.resolve('absent');
    expect(await publishing).toBe('stale');
    expect(await gate.publish(proof)).toBe('unapproved');
    expect(events).toEqual([]);
  });

  test('rechecks changed intent during inspection and withholds success without readback', async () => {
    const { gate, approve, host, context, events } = await publicationFixture('gh');
    host.inspect = async () => {
      context.turn = 'other';
      return 'absent';
    };
    expect(await gate.publish(await approve())).toBe('stale');
    expect(events).toEqual([]);
    host.inspect = async () => 'absent';
    expect(await gate.publish(await approve())).toBe('unknown');
    expect(events).toEqual(['gh']);
  });

  test('a replacement context during remote refresh invalidates the attempt', async () => {
    const { gate, approve, host, context, refresh, events } = await publicationFixture();
    refresh.mockImplementationOnce(() => {
      host.current = async () => ({ ...context, call: 'replacement' });
    });
    expect(await gate.publish(await approve())).toBe('stale');
    expect(events).toEqual(['inspect']);
  });

  test('an incomplete host cannot offer approval or dispatch a direct call', async () => {
    const { host, events } = await publicationFixture('mcp');
    const request = vi.spyOn(host.approval, 'request');
    for (const key of ['root', 'git', 'current', 'approval', 'inspect', 'commitIfUnchanged']) {
      const partial = { ...host };
      Reflect.deleteProperty(partial, key);
      const gate = publicationGate(partial);
      expect(await gate.prepare(), key).toBeNull();
      expect(await gate.publish({ approved: true }), key).toBe('unapproved');
    }
    expect(request).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  test('losing the workspace after approval cannot fall back to the process directory', async () => {
    const { gate, approve, host, events } = await publicationFixture();
    const proof = await approve();
    Reflect.deleteProperty(host, 'root');
    expect(await gate.publish(proof)).toBe('unavailable');
    expect(events).toEqual(['inspect']);
  });

  test('ambiguous destination state never dispatches', async () => {
    const { gate, approve, host, events } = await publicationFixture('mcp');
    host.inspect = async () => 'unknown';
    expect(await gate.publish(await approve())).toBe('unknown');
    host.inspect = async () => {
      throw new Error('offline');
    };
    expect(await gate.publish(await approve())).toBe('unavailable');
    expect(events).toEqual([]);
  });

  test('a retry reconciles interrupted writes across transports and service restarts', async () => {
    const { gate, approve, host, context, events } = await publicationFixture('mcp');
    const write = host.commitIfUnchanged;
    host.commitIfUnchanged = async (op, key) => {
      await write(op, key);
      gate.cancel();
      throw new Error('connection lost after dispatch');
    };
    expect(await gate.publish(await approve())).toBe('unknown');
    const restarted = publicationGate(host);
    if (context.tool === 'mcp') context.tool = 'gh';
    const retry = await restarted.prepare();
    expect(await restarted.publish(retry?.confirm())).toBe('already-applied');
    expect(events).toEqual(['inspect', 'mcp', 'inspect']);
  });

  test('a retry after no write needs fresh consent and refreshes again', async () => {
    const { gate, approve, host, events, refresh, disconnect } = await publicationFixture('gh');
    host.commitIfUnchanged = async () => {
      throw new Error('interrupted');
    };
    const proof = await approve();
    expect(await gate.publish(proof)).toBe('unknown');
    expect(await gate.publish(proof)).toBe('unapproved');
    disconnect();
    expect(await gate.publish(await approve())).toBe('stale');
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(events).toEqual(['inspect', 'inspect']);
  });
});

describe('the repository and its HEAD', () => {
  test('a repository names its top and common dir; outside one is none', async () => {
    const r = await repoAt(git, repo);
    expect(r).not.toBe('none');
    expect(r === 'none' ? '' : r.common).toMatch(/\.git$/);
    expect(await repoAt(git, dir)).toBe('none');
  });

  test('an unborn HEAD is the empty tree, and a commit its own id', async () => {
    expect(await headOf(git, repo)).toBe(EMPTY_TREE);
    const c = commit('a.ts', 'a');
    expect(await headOf(git, repo)).toBe(c);
  });
});

describe('the working tree as a tree', () => {
  test('includes untracked and modified files, and leaves the real index alone', async () => {
    commit('a.ts', 'a');
    write('a.ts', 'changed');
    write('new.ts', 'new');
    const tree = await worktreeTree(git, repo);
    const paths = g('ls-tree', '-r', '--name-only', tree).split('\n');
    expect(paths).toEqual(['a.ts', 'new.ts']);
    expect(g('show', `${tree}:a.ts`)).toBe('changed');
    expect(g('diff', '--cached', '--name-only')).toBe('');
  });
});

const stalled: Git = (argv, opts) =>
  argv[1] === 'show' ? Promise.reject(new Error('timed out')) : git(argv, opts);

describe('the paths a review must cover', () => {
  test('are the changed ones, without editor and task state', async () => {
    const base = commit('a.ts', 'a');
    write('a.ts', 'changed');
    write('.beads/issues.jsonl', 'x');
    write('.vscode/settings.json', '{}');
    const tree = await worktreeTree(git, repo);
    expect(await reviewablePaths(git, repo, g('rev-parse', `${base}^{tree}`), tree)).toEqual([
      'a.ts',
    ]);
  });

  test('leave out what the config in the judged tree ignores, never the config itself', async () => {
    const base = g('rev-parse', `${commit('a.ts', 'a')}^{tree}`);
    write('gen/out.js', 'x');
    write(CONFIG_PATH, JSON.stringify({ ignore: ['gen/**', '.claude/**'] }));
    const ignoring = await worktreeTree(git, repo);
    write(CONFIG_PATH, '{}');
    const plain = await worktreeTree(git, repo);
    // Each tree is judged by its own config, whatever the working tree holds now.
    write(CONFIG_PATH, JSON.stringify({ ignore: ['gen/**'] }));
    expect(await reviewablePaths(git, repo, base, ignoring)).toEqual([CONFIG_PATH]);
    const paths = await reviewablePaths(git, repo, base, plain);
    expect(paths.toSorted()).toEqual([CONFIG_PATH, 'gen/out.js'].toSorted());
  });

  test('a config read the runner gives up on names the listing', async () => {
    const tree = g('rev-parse', `${commit('a.ts', 'a')}^{tree}`);
    await expect(reviewablePaths(stalled, repo, EMPTY_TREE, tree)).rejects.toThrow(
      `listing what changed since ${EMPTY_TREE} failed: timed out`,
    );
  });

  test("a tree git cannot read throws, naming the base and git's error", async () => {
    commit('a.ts', 'a');
    await expect(reviewablePaths(git, repo, EMPTY_TREE, 'f'.repeat(40))).rejects.toThrow(
      new RegExp(`^listing what changed since ${EMPTY_TREE} failed: fatal: `),
    );
  });
});

describe('coverage of a commit by reviews', () => {
  test('a reviewed path is covered, one edited since is not, and an unread tree counts', async () => {
    const base = g('rev-parse', `${commit('a.ts', 'a')}^{tree}`);
    write('a.ts', 'reviewed');
    write('b.ts', 'b');
    const seen = await worktreeTree(git, repo);
    const reviews = [
      { type: 'code-reviewer', trees: [seen, seen] as const, reviewedPaths: ['a.ts', 'b.ts'] },
    ];
    write('b.ts', 'edited after');
    const now = await worktreeTree(git, repo);
    const c = await coverageOf(git, repo, base, now, reviews);
    expect(c.rows).toEqual([
      { path: 'a.ts', state: 'covered' },
      { path: 'b.ts', state: 'edited-after-review' },
    ]);
    expect(c.unread).toBe(0);
    const lost = reviews.map((r) => ({ ...r, trees: ['f'.repeat(40), 'f'.repeat(40)] as const }));
    const unread = await coverageOf(git, repo, base, now, lost);
    expect(unread.unread).toBe(1);
  });

  test('a path no review saw is never reviewed', async () => {
    const base = g('rev-parse', `${commit('a.ts', 'a')}^{tree}`);
    write('c.ts', 'c');
    const now = await worktreeTree(git, repo);
    const c = await coverageOf(git, repo, base, now, []);
    expect(c.rows).toEqual([{ path: 'c.ts', state: 'never-reviewed' }]);
  });
});

describe('the snapshot digest', () => {
  test('moves with reviewable content and HEAD, and not with excluded state', async () => {
    const head = commit('a.ts', 'a');
    write('a.ts', 'one');
    const one = await snapshotOf(git, repo, head, await worktreeTree(git, repo));
    expect(one).toMatch(/^[0-9a-f]{64}$/);
    write('.beads/issues.jsonl', 'x');
    expect(await snapshotOf(git, repo, head, await worktreeTree(git, repo))).toBe(one);
    write('a.ts', 'two');
    expect(await snapshotOf(git, repo, head, await worktreeTree(git, repo))).not.toBe(one);
    const moved = commit('b.ts', 'b');
    write('a.ts', 'one');
    expect(await snapshotOf(git, repo, moved, await worktreeTree(git, repo))).not.toBe(one);
  });
});
