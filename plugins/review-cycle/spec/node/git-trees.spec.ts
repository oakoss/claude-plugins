import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import {
  headOf,
  repoAt,
  reviewablePaths,
  snapshotOf,
  worktreeTree,
  type Git,
} from '../../hooks/base/git';
import { CONFIG_PATH, EMPTY_TREE } from '../../hooks/base/repo-config';
import { coverageOf } from '../../hooks/review/coverage-git';
import { reviewPass } from '../../hooks/review/receipt';
import { liveReviewRequest } from '../../hooks/review/request';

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
