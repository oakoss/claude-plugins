import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { pushedRefs, remoteRefs, type Git } from '../../hooks/base/git';

// Real git in scratch repositories, so the reflog messages the gate reads are
// git's own rather than a fake's. The user's config is kept out, and identity
// and signing are set per call.
const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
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

function g(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', [...IDENTITY, ...args], { cwd, env: ENV, encoding: 'utf8' });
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

function commit(cwd: string, file: string, text: string, message = file): string {
  writeFileSync(join(cwd, file), text);
  g(cwd, 'add', file);
  g(cwd, 'commit', '-q', '-m', message);
  return g(cwd, 'rev-parse', 'HEAD');
}

// A bare remote and two clones of it, `a` with one commit pushed.
function setup(): { a: string; b: string } {
  dir = mkdtempSync(join(tmpdir(), 'rc-pushed-'));
  g(dir, 'init', '-q', '--bare', 'remote.git');
  g(dir, 'clone', '-q', 'remote.git', 'a');
  g(dir, 'clone', '-q', 'remote.git', 'b');
  const a = join(dir, 'a');
  const b = join(dir, 'b');
  commit(a, 'f', '1');
  g(a, 'push', '-q', '-u', 'origin', 'HEAD:main');
  g(b, 'pull', '-q', 'origin', 'main');
  return { a, b };
}

async function pushedWith(repo: string, act: () => void) {
  const before = await remoteRefs(git, repo);
  act();
  return pushedRefs(git, repo, before, await remoteRefs(git, repo));
}

async function pushed(repo: string, act: () => void): Promise<string[]> {
  const seen = await pushedWith(repo, act);
  return seen.map((p) => p.name);
}

let a = '';
let b = '';
beforeEach(() => {
  ({ a, b } = setup());
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('pushes, from remote-tracking reflogs', () => {
  test('a push is seen, a fetch is not', async () => {
    expect(
      await pushed(a, () => {
        commit(a, 'x', 'x');
        g(a, 'push', '-q');
      }),
    ).toEqual(['origin/main']);
    commit(b, 'y', 'y');
    g(b, 'pull', '-q', '--no-rebase', '--no-edit');
    g(b, 'push', '-q');
    expect(await pushed(a, () => g(a, 'fetch', '-q'))).toEqual([]);
  });
  test('a push keeps the commit it set, though a fetch after it moves the ref on', async () => {
    let mine = '';
    const seen = await pushedWith(a, () => {
      commit(a, 'x', 'x');
      g(a, 'push', '-q');
      mine = g(a, 'rev-parse', 'HEAD').trim();
      commit(b, 'y', 'y');
      g(b, 'pull', '-q', '--no-rebase', '--no-edit');
      g(b, 'push', '-q');
      g(a, 'fetch', '-q');
    });
    expect(seen).toEqual([{ name: 'origin/main', id: mine, branch: 'main' }]);
    expect(g(a, 'rev-parse', 'origin/main').trim()).not.toBe(mine);
  });
  test('a push to a remote whose name holds a slash names the branch after it', async () => {
    g(a, 'remote', 'add', 'team/origin', join(dir, 'remote.git'));
    const seen = await pushedWith(a, () => {
      g(a, 'push', '-q', 'team/origin', 'HEAD:refs/heads/fix/x');
    });
    expect(seen.map((p) => [p.name, p.branch])).toEqual([['team/origin/fix/x', 'fix/x']]);
  });
  test('a push that creates a branch is seen', async () => {
    expect(
      await pushed(a, () => {
        g(a, 'checkout', '-q', '-b', 'nb');
        commit(a, 'n', 'n');
        g(a, 'push', '-q', '-u', 'origin', 'nb');
      }),
    ).toEqual(['origin/nb']);
  });
  test('a push from a fresh clone, whose tracking ref has no reflog yet, is seen', async () => {
    g(dir, 'clone', '-q', 'remote.git', 'c');
    const c = join(dir, 'c');
    expect(
      await pushed(c, () => {
        commit(c, 'x', 'x');
        g(c, 'push', '-q');
      }),
    ).toEqual(['origin/main']);
  });
  test('a push with a pinned committer date is seen', async () => {
    const pinned = { ...ENV, GIT_COMMITTER_DATE: '2001-01-01T00:00:00' };
    expect(
      await pushed(a, () => {
        commit(a, 'x', 'x');
        spawnSync('git', ['push', '-q'], { cwd: a, env: pinned });
      }),
    ).toEqual(['origin/main']);
  });
  test('a renamed remote is not a push', async () => {
    commit(a, 'x', 'x');
    g(a, 'push', '-q');
    expect(await pushed(a, () => g(a, 'remote', 'rename', 'origin', 'upstream'))).toEqual([]);
  });
});
