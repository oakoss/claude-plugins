import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { sweep, type Run } from '../../hooks/review/sweep';

const run: Run = (argv) => {
  const r = spawnSync(argv[0] ?? '', argv.slice(1), { encoding: 'utf8' });
  if (r.error) return Promise.reject(new Error(r.error.message));
  return Promise.resolve({
    exitCode: r.status ?? 1,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
  });
};
const noSleep = () => Promise.resolve();
// find's "no such file" under a German locale.
const german: Run = (argv) =>
  argv[0] === 'find'
    ? Promise.resolve({
        exitCode: 1,
        stdout: '',
        stderr: `find: ${argv[2]}: Datei oder Verzeichnis nicht gefunden`,
      })
    : run(argv);
const noRealpath: Run = (argv) =>
  argv[0] === 'realpath' ? Promise.reject(new Error('spawn realpath ENOENT')) : run(argv);

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) spawnSync('rm', ['-rf', '--', dir]);
});

// A scratch directory with one copy in it, beside a mise state directory.
function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sweep-trust-')));
  made.push(root);
  const scratch = join(root, 'review-cycle.abc');
  const copy = join(scratch, 'leg.1', 'tree');
  mkdirSync(copy, { recursive: true });
  writeFileSync(join(copy, 'mise.toml'), '[tools]\n');
  const trust = join(root, 'state', 'trusted-configs');
  mkdirSync(trust, { recursive: true });
  return { root, scratch, copy, trust };
}

describe('sweep removes the mise trust of what it removes', () => {
  test('a link into the swept directory goes, existing or not; one elsewhere stays', async () => {
    const { root, scratch, copy, trust } = setup();
    symlinkSync(copy, join(trust, 'copy'));
    symlinkSync(join(scratch, 'leg.2', 'gone'), join(trust, 'deleted-copy'));
    symlinkSync(join(root, 'users-deleted-project'), join(trust, 'theirs'));
    symlinkSync(`${scratch}-old/x`, join(trust, 'sibling'));
    const r = await sweep(run, noSleep, scratch, 0, { trustDir: trust });
    expect(r.errors).toEqual([]);
    expect(r.removed).toBe(true);
    expect(readdirSync(trust).toSorted()).toEqual(['sibling', 'theirs']);
  });

  test('a trust directory reached through a link is searched', async () => {
    const { root, scratch, copy, trust } = setup();
    symlinkSync(copy, join(trust, 'copy'));
    symlinkSync(join(root, 'users-deleted-project'), join(trust, 'theirs'));
    const linked = join(root, 'linked-trust');
    symlinkSync(trust, linked);
    const r = await sweep(run, noSleep, scratch, 0, { trustDir: linked });
    expect(r.errors).toEqual([]);
    expect(readdirSync(trust)).toEqual(['theirs']);
  });

  test('no realpath to start still removes the trust under the path as given', async () => {
    const { scratch, copy, trust } = setup();
    symlinkSync(copy, join(trust, 'copy'));
    const r = await sweep(noRealpath, noSleep, scratch, 0, { trustDir: trust });
    expect(r.errors).toEqual([]);
    expect(readdirSync(trust)).toEqual([]);
  });

  test('a missing trust directory is no error under any locale', async () => {
    const { root, scratch } = setup();
    const r = await sweep(german, noSleep, scratch, 0, {
      trustDir: join(root, 'none', 'trusted-configs'),
    });
    expect(r.errors).toEqual([]);
  });

  test('no trust directory is no error', async () => {
    const { root, scratch } = setup();
    const r = await sweep(run, noSleep, scratch, 0, {
      trustDir: join(root, 'none', 'trusted-configs'),
    });
    expect(r.errors).toEqual([]);
    expect(r.removed).toBe(true);
  });
});

// mise's own format, where mise runs: a trusted copy leaves no trust behind.
const mise = spawnSync('mise', ['--version'], { encoding: 'utf8' }).status === 0;
describe.skipIf(!mise)('sweep against mise trust (skipped without mise)', () => {
  test('a sweep over a trusted copy leaves mise no trust pointing into it', async () => {
    const { root, scratch, copy, trust } = setup();
    const env = { ...process.env, MISE_STATE_DIR: join(root, 'state') };
    spawnSync('mise', ['trust', '--yes', '--quiet', join(copy, 'mise.toml')], { env });
    const before = readdirSync(trust);
    expect(before.length).toBe(1);
    const r = await sweep(run, noSleep, scratch, 0, { trustDir: trust });
    expect(r.errors).toEqual([]);
    expect(existsSync(scratch)).toBe(false);
    expect(readdirSync(trust)).toEqual([]);
  });
});
