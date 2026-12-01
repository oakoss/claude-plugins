import { describe, expect, test } from 'claude-code/testing';

import {
  bash,
  denied,
  fakeWorld,
  github,
  pushing,
  ran,
  remoteSide,
  review,
  say,
  stops,
  type Run,
  type World,
} from '../fixtures';

const BASE = 'b'.repeat(40);
const TIP = 'e'.repeat(40);
const UPSTREAM = 'f'.repeat(40);
const OLD = 'a'.repeat(40);

// A branch that left the default branch at BASE and adds b.ts; the work is
// reviewed while uncommitted, then committed as TIP. `extra` answers first.
function branch(
  on: unknown,
  opts: {
    dry?: string;
    copies?: string[];
    old?: Record<string, string>;
    extra?: (a: string) => Partial<Run> | null;
    base?: Record<string, string>;
    settings?: string;
    files?: Record<string, string>;
  } = {},
): World {
  const remote = remoteSide(opts.dry === undefined ? {} : { 'origin fix/x': [opts.dry] });
  const git = (a: string): Partial<Run> | null => {
    const own = opts.extra?.(a);
    if (own) return own;
    if (a.startsWith('git merge-base ')) {
      return { stdout: `${a.endsWith(UPSTREAM) ? UPSTREAM : BASE}\n` };
    }
    if (a.startsWith('git for-each-ref --format=%(objectname) refs/remotes/*/main')) {
      return { stdout: (opts.copies ?? [BASE]).map((c) => `${c}\n`).join('') };
    }
    return remote(a);
  };
  return fakeWorld(
    on,
    pushing({
      settings: { local: stops(opts.settings ?? 'merge') },
      head: BASE,
      ...(opts.files ? { files: opts.files } : {}),
      commits: {
        [BASE]: opts.base ?? { 'a.ts': 'one' },
        [UPSTREAM]: { 'a.ts': 'one', 'u.ts': 'upstream' },
        ...(opts.old ? { [OLD]: opts.old } : {}),
      },
      work: { 'a.ts': 'one', 'b.ts': 'new' },
      git,
    }),
  );
}

function commit(w: World, files: Record<string, string> = w.work): void {
  w.commits[TIP] = { ...files };
  w.head = TIP;
  w.work = { ...files };
}

describe('a push publishes only what a reviewer saw', () => {
  test('a committed file no reviewer saw refuses the push, naming it', async ($, on) => {
    const w = branch(on);
    commit(w);
    await say($, 'push it');
    const r = await bash($, 'git push origin fix/x');
    expect(denied(r, 'it publishes content no reviewer saw (fix/x: never reviewed: b.ts)')).toBe(
      true,
    );
    expect(denied(r, 'Run `/review-cycle:review` on the branch')).toBe(true);
  });
  test('reviewed content pushes', async ($, on) => {
    const w = branch(on);
    await review($);
    commit(w);
    await say($, 'push it');
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
  });
  test('content edited after its review refuses', async ($, on) => {
    const w = branch(on);
    await review($);
    commit(w, { 'a.ts': 'one', 'b.ts': 'changed' });
    await say($, 'push it');
    expect(
      denied(await bash($, 'git push origin fix/x'), 'edited after the last review: b.ts'),
    ).toBe(true);
  });
  test('content the destination branch already holds needs no review', async ($, on) => {
    const w = branch(on, {
      dry: ` \trefs/heads/fix/x:refs/heads/fix/x\t${OLD.slice(0, 7)}..${TIP.slice(0, 7)}`,
      old: { 'a.ts': 'one', 'b.ts': 'new' },
    });
    commit(w);
    await say($, 'push it');
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
  });
  test("upstream's work a fork's own main lacks is not the branch's", async ($, on) => {
    const w = branch(on, { copies: [BASE, UPSTREAM] });
    await review($);
    commit(w, { 'a.ts': 'one', 'b.ts': 'new', 'u.ts': 'upstream' });
    await say($, 'push it');
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
  });
  test('a dry run that fails refuses: the gate cannot see what it publishes', async ($, on) => {
    fakeWorld(
      on,
      pushing({ settings: { local: stops('merge') }, git: remoteSide({ 'origin fix/x': 'fail' }) }),
    );
    await say($, 'push it');
    expect(denied(await bash($, 'git push origin fix/x'), 'cannot check that a reviewer saw')).toBe(
      true,
    );
  });
});

// An empty remote: ls-remote answers with no HEAD (measured on git 2.56.1).
const empty = (a: string): Partial<Run> | null => {
  if (a.startsWith('git ls-remote --symref')) return { stdout: '' };
  if (a.includes('push --dry-run')) {
    return { stdout: 'To /remote.git\n*\trefs/heads/fix/x:refs/heads/fix/x\t[new branch]\nDone' };
  }
  return null;
};

// A clone on `current`, tracking a gh-stack stack whose one layer is spike/two.
const onStack =
  (current: string) =>
  (a: string): Partial<Run> | null => {
    if (a === 'git symbolic-ref --quiet --short HEAD') return { stdout: `${current}\n` };
    if (a.startsWith('git config --get ')) return { exitCode: 1 };
    if (a === 'git remote') return { stdout: 'origin\n' };
    if (a.startsWith('git remote get-url ')) return { stdout: 'git@github.com:o/r.git\n' };
    if (a === 'git ls-remote --heads origin') return { stdout: '' };
    return github(current)(a);
  };

describe('what a push publishes when the default branch gives no base', () => {
  test('the first push to an empty remote runs when every file it holds was reviewed', async ($, on) => {
    const w = branch(on, { extra: empty, base: {} });
    await review($);
    commit(w);
    await say($, 'push it');
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
  });
  test('the first push to an empty remote refuses a file no reviewer saw', async ($, on) => {
    const w = branch(on, { extra: empty });
    await review($);
    commit(w);
    await say($, 'push it');
    expect(denied(await bash($, 'git push origin fix/x'), 'never reviewed: a.ts')).toBe(true);
  });
  test('with no history shared with the default branch, every file it holds counts', async ($, on) => {
    const w = branch(on, {
      extra: (a) => (a.startsWith('git merge-base ') ? { exitCode: 1, stdout: '' } : null),
    });
    await review($);
    commit(w);
    await say($, 'push it');
    expect(denied(await bash($, 'git push origin fix/x'), 'never reviewed: a.ts')).toBe(true);
  });
  test('a git failure is named as one, not as content to review', async ($, on) => {
    const w = branch(on, {
      extra: (a) =>
        a.startsWith('git merge-base ') ? { exitCode: 128, stderr: 'fatal: bad object x' } : null,
    });
    await review($);
    commit(w);
    await say($, 'push it');
    const r = await bash($, 'git push origin fix/x');
    expect(denied(r, 'git failed (fix/x: git merge-base: fatal: bad object x)')).toBe(true);
    expect(denied(r, 'Push again once git answers')).toBe(true);
    expect(denied(r, '/review-cycle:review')).toBe(false);
  });
  test('a reviewed tree git cannot compare is a git failure, not unreviewed content', async ($, on) => {
    const w = branch(on);
    await review($);
    commit(w);
    w.git = (
      (inner) => (a: string) =>
        a.startsWith('git --literal-pathspecs diff-tree')
          ? { exitCode: 128, stderr: 'fatal: bad tree' }
          : (inner?.(a) ?? null)
    )(w.git);
    await say($, 'push it');
    const r = await bash($, 'git push origin fix/x');
    expect(denied(r, 'could not compare 1 reviewed tree(s)')).toBe(true);
    expect(denied(r, '/review-cycle:review')).toBe(false);
  });
});

describe('a stack push publishes only what a reviewer saw', () => {
  const catalog = JSON.stringify({
    schemaVersion: 1,
    stacks: [{ number: 4, trunk: { branch: 'main' }, branches: [{ branch: 'spike/two' }] }],
  });
  const files = { '/repo/.git/gh-stack': catalog };
  test('a layer holding a file no reviewer saw refuses, naming it', async ($, hook) => {
    const w = branch(hook, { extra: onStack('spike/two'), files, settings: 'push' });
    commit(w);
    await say($, 'force push it');
    expect(
      denied(
        await bash($, 'gh stack push'),
        'it publishes content no reviewer saw (spike/two: never reviewed: b.ts)',
      ),
    ).toBe(true);
  });
  test('a reviewed stack pushes', async ($, hook) => {
    const w = branch(hook, { extra: onStack('spike/two'), files, settings: 'push' });
    await review($);
    commit(w);
    await say($, 'force push it');
    expect(ran(await bash($, 'gh stack push'))).toBe(true);
  });
  test('a branch in no stack publishes nothing for the check', async ($, hook) => {
    const w = branch(hook, { extra: onStack('other'), files, settings: 'push' });
    commit(w);
    await say($, 'force push it');
    const r = await bash($, 'gh stack push');
    expect(denied(r, 'no reviewer saw')).toBe(false);
    expect(denied(r, 'cannot check that a reviewer saw')).toBe(false);
  });
});

// `feat/a` pushes to `fork`, though the checkout's own branch, main, tracks
// `origin`, which already holds feat/a's tip. `local` says which names exist here.
const remotes =
  (local: (b: string) => boolean) =>
  (a: string): Partial<Run> | null => {
    const ref = /^git rev-parse --verify -q refs\/heads\/(\S+)\^\{commit\}$/.exec(a)?.[1];
    if (ref !== undefined && !local(ref)) return { exitCode: 1 };
    if (a === 'git config --get branch.feat/a.pushRemote') return { stdout: 'fork\n' };
    if (a === 'git config --get branch.main.remote') return { stdout: 'origin\n' };
    if (a.startsWith('git config --get ')) return { exitCode: 1 };
    if (a === 'git remote') return { stdout: 'origin\nfork\n' };
    if (a === 'git ls-remote --heads origin') return { stdout: `${TIP}\trefs/heads/feat/a\n` };
    if (a === 'git ls-remote --heads fork') return { stdout: '' };
    return github('main')(a);
  };

describe('gh stack link publishes only what a reviewer saw', () => {
  test('the remote is the one the first named branch pushes to', async ($, on) => {
    const w = branch(on, { extra: remotes(() => true), settings: 'never stop' });
    commit(w);
    await say($, 'push it');
    expect(denied(await bash($, 'gh stack link feat/a'), 'feat/a: never reviewed: b.ts')).toBe(
      true,
    );
  });
  test('a name with no local branch is linked by its pull request, not pushed', async ($, on) => {
    const w = branch(on, { extra: remotes((b) => b !== 'teammate/x'), settings: 'never stop' });
    commit(w);
    await say($, 'push it');
    const r = await bash($, 'gh stack link teammate/x');
    expect(denied(r, 'git failed')).toBe(false);
    expect(denied(r, 'no reviewer saw')).toBe(false);
  });
});
