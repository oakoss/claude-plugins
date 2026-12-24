import { describe, expect, test } from 'claude-code/testing';

import { EMPTY_TREE } from '../base/repo-config';
import {
  ASK,
  asked,
  bash,
  contextOf,
  denied,
  fakeStore,
  fakeWorld,
  github,
  has,
  pushing,
  ran,
  remoteSide,
  review,
  stops,
  treeId,
  type Run,
  type World,
} from '../fixtures';
import { hashOf } from './ledger/ledger';
import { LARGE_PUSH } from './push-coverage';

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
  test('a push right after a move rests on the reviews kept for that worktree', async ($, on) => {
    const w = branch(on);
    const store = fakeStore(on);
    commit(w);
    const tree = treeId(w, w.work);
    store.set(`reviews:${hashOf('/wt')}@1-old`, {
      type: 'review-cycle:code-reviewer',
      trees: [tree, tree],
      reviewedPaths: ['b.ts'],
    });
    await asked($, ASK.push);
    w.root = '/wt';
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
  });
  test('a committed file no reviewer saw refuses the push, naming it', async ($, on) => {
    const w = branch(on);
    commit(w);
    await asked($, ASK.push);
    const r = await bash($, 'git push origin fix/x');
    expect(denied(r, 'it publishes content no reviewer saw (fix/x: never reviewed: b.ts)')).toBe(
      true,
    );
    expect(denied(r, 'Run `/review-cycle:review` on the branch')).toBe(true);
  });
  test("a push whose changes git cannot list refuses, naming git's error", async ($, on) => {
    let broken = false;
    const w = branch(on, {
      extra: (a) =>
        broken && a.startsWith(`git diff-tree -r -z --no-renames --name-only ${BASE} `)
          ? { exitCode: 128, stderr: 'fatal: bad' }
          : null,
    });
    await review($);
    commit(w);
    await asked($, ASK.push);
    broken = true;
    const r = await bash($, 'git push origin fix/x');
    expect(denied(r, `fix/x: listing what changed since ${BASE} failed: fatal: bad`)).toBe(true);
  });
  test('a push whose changes git lists only in part is refused, not read as covered', async ($, on) => {
    const cut = { exitCode: 0, stdout: '', isStdoutTruncated: true };
    const w = branch(on, {
      extra: (a) =>
        a.startsWith(`git diff-tree -r -z --no-renames --name-only ${BASE} `) ? cut : null,
    });
    commit(w);
    await asked($, ASK.push);
    const r = await bash($, 'git push origin fix/x');
    expect(ran(r)).toBe(false);
    expect(denied(r, 'it printed more than 4 MiB')).toBe(true);
  });
  test('a push whose reviewed trees the runner gives up comparing is refused', async ($, on) => {
    const w = branch(on);
    await review($);
    commit(w);
    await asked($, ASK.push);
    w.reject = (a) => a.startsWith('git --literal-pathspecs diff-tree');
    const r = await bash($, 'git push origin fix/x');
    expect(
      denied(r, 'the gate failed while checking this command (Error: git diff-tree failed:'),
    ).toBe(true);
  });
  test('reviewed content pushes', async ($, on) => {
    const w = branch(on);
    await review($);
    commit(w);
    await asked($, ASK.push);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
  });
  test('content edited after its review refuses', async ($, on) => {
    const w = branch(on);
    await review($);
    commit(w, { 'a.ts': 'one', 'b.ts': 'changed' });
    await asked($, ASK.push);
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
    await asked($, ASK.push);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
  });
  test('a destination git cannot compare with leaves every path to check', async ($, on) => {
    const w = branch(on, {
      dry: ` \trefs/heads/fix/x:refs/heads/fix/x\t${OLD.slice(0, 7)}..${TIP.slice(0, 7)}`,
      old: { 'a.ts': 'one', 'b.ts': 'new' },
      extra: (a) =>
        a.startsWith(`git diff-tree -r -z --no-renames --name-only ${OLD} `)
          ? { exitCode: 128, stderr: 'fatal: bad' }
          : null,
    });
    commit(w);
    await asked($, ASK.push);
    expect(denied(await bash($, 'git push origin fix/x'), 'never reviewed: b.ts')).toBe(true);
  });
  test('with no default branch, a push whose files git cannot list refuses', async ($, on) => {
    let broken = false;
    const w = branch(on, {
      extra: (a) =>
        broken && a.startsWith(`git diff-tree -r -z --no-renames --name-only ${EMPTY_TREE} `)
          ? { exitCode: 128, stderr: 'fatal: bad' }
          : answers({})(a),
    });
    await review($);
    commit(w);
    await asked($, ASK.push);
    broken = true;
    const r = await bash($, 'git push origin fix/x');
    expect(denied(r, `fix/x: listing what changed since ${EMPTY_TREE} failed: fatal: bad`)).toBe(
      true,
    );
  });
  test("upstream's work a fork's own main lacks is not the branch's", async ($, on) => {
    const w = branch(on, { copies: [BASE, UPSTREAM] });
    await review($);
    commit(w, { 'a.ts': 'one', 'b.ts': 'new', 'u.ts': 'upstream' });
    await asked($, ASK.push);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
  });
  test('a dry run that fails refuses: the gate cannot see what it publishes', async ($, on) => {
    fakeWorld(
      on,
      pushing({ settings: { local: stops('merge') }, git: remoteSide({ 'origin fix/x': 'fail' }) }),
    );
    await asked($, ASK.push);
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

describe('commit first, then review the branch', () => {
  test('work committed with no review is refused at push, and a review of the clean tree clears it', async ($, on) => {
    const w = branch(on);
    commit(w);
    await asked($, ASK.push);
    expect(denied(await bash($, 'git push origin fix/x'), 'never reviewed: b.ts')).toBe(true);
    await review($);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
  });
});

const subjects = (log: string) => (a: string) =>
  a.startsWith('git log --format=%s ') ? { stdout: log } : null;

const HEADS = 'git for-each-ref --format=%(refname)%09%(symref) refs/remotes/*/HEAD';
const copiesOf = (name: string) => `git for-each-ref --format=%(objectname) refs/remotes/*/${name}`;

// Answers the listed commands, and lists no copy of any other branch name.
const answers =
  (table: Record<string, string>) =>
  (a: string): Partial<Run> | null => {
    if (a in table) return { stdout: table[a] };
    if (a.startsWith('git for-each-ref --format=%(objectname) refs/remotes/*/')) {
      return { stdout: '' };
    }
    return null;
  };

async function baseOf($: any): Promise<{ reviewBase: string; reviewBaseNote?: string }> {
  const r = (await $.tool.call({ tool: 'mcp__review-cycle__status' })) as { result: string };
  return JSON.parse(r.result);
}

async function baseIs($: any, want: string): Promise<void> {
  const { reviewBase } = await baseOf($);
  expect(reviewBase).toBe(want);
}

describe('where a review shows the branch from', () => {
  test('the default branch a remote HEAD names comes before main', async ($, on) => {
    branch(on, {
      extra: answers({
        [HEADS]: 'refs/remotes/origin/HEAD\trefs/remotes/origin/develop\n',
        [copiesOf('develop')]: `${UPSTREAM}\n`,
        [copiesOf('main')]: `${BASE}\n`,
      }),
    });
    await baseIs($, UPSTREAM);
  });
  test('a remote HEAD naming a branch with no copy falls through to main', async ($, on) => {
    branch(on, {
      extra: answers({
        [HEADS]: 'refs/remotes/origin/HEAD\trefs/remotes/origin/gone\n',
        [copiesOf('main')]: `${BASE}\n`,
      }),
    });
    await baseIs($, BASE);
  });
  test('with no main, master gives the base', async ($, on) => {
    branch(on, { extra: answers({ [copiesOf('master')]: `${UPSTREAM}\n` }) });
    await baseIs($, UPSTREAM);
  });
  test('the base is where the branch left the copy, not the copy', async ($, on) => {
    branch(on, { extra: answers({ [copiesOf('main')]: `${OLD}\n` }) });
    await baseIs($, BASE);
  });
  test("of a fork's copies, the newest merge base is the base", async ($, on) => {
    branch(on, {
      extra: (a) =>
        answers({ [copiesOf('main')]: `${OLD}\n${UPSTREAM}\n` })(a) ??
        (a.startsWith(`git rev-list --count ${BASE}..`)
          ? { stdout: '3\n' }
          : a.startsWith(`git rev-list --count ${UPSTREAM}..`)
            ? { stdout: '1\n' }
            : null),
    });
    await baseIs($, UPSTREAM);
  });
  test('a review records what it was shown from the base it started with', async ($, on) => {
    const FETCHED = '9'.repeat(40);
    let fetched = false;
    const w = branch(on, {
      extra: (a) =>
        fetched && a.startsWith('git merge-base ') ? { stdout: `${FETCHED}\n` } : null,
    });
    w.commits[FETCHED] = { 'a.ts': 'one', 'b.ts': 'new' };
    await review($, { during: () => (fetched = true) });
    fetched = false;
    commit(w);
    await asked($, ASK.push);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
  });
  test('a review whose base git could not read as it started does not count', async ($, on) => {
    let broken = true;
    branch(on, {
      extra: (a) =>
        broken && a === 'git symbolic-ref -q HEAD' ? { exitCode: 128, stderr: 'fatal: bad' } : null,
    });
    await review($, { during: () => (broken = false) });
    const s = (await baseOf($)) as unknown as { reviews: number; droppedReviews: string[] };
    expect(s.reviews).toBe(0);
    expect(s.droppedReviews.some((d) => d.includes('git symbolic-ref failed: fatal: bad'))).toBe(
      true,
    );
  });
  test('a base git cannot read is named, and the rest of the status still answers', async ($, on) => {
    branch(on, {
      extra: (a) =>
        a === 'git symbolic-ref -q HEAD' ? { exitCode: 128, stderr: 'fatal: bad' } : null,
    });
    const s = (await baseOf($)) as unknown as Record<string, unknown>;
    expect(s.reviewBaseError).toBe('git symbolic-ref failed: fatal: bad');
    expect(typeof s.worktreeTree).toBe('string');
    expect(s.uncovered).toBeNull();
    expect(s.changed).toBeNull();
    expect(s.unreadReviews).toBeNull();
    expect(s.error).toBe('could not diff the working tree');
  });
  test('a git run with no name of its own is named by the runner when it gives up', async ($, on) => {
    const w = branch(on);
    w.reject = (a) => a.startsWith('git diff-tree -r --no-renames --raw');
    const s = (await baseOf($)) as unknown as Record<string, unknown>;
    expect(s.snapshotError).toMatch(/^git diff-tree failed: .*timed out/);
  });
  test('a git step that fails without a word is named by its exit code', async ($, on) => {
    branch(on, { extra: (a) => (a === 'git symbolic-ref -q HEAD' ? { exitCode: 128 } : null) });
    const s = (await baseOf($)) as unknown as Record<string, unknown>;
    expect(s.reviewBaseError).toBe('git symbolic-ref failed: exit 128');
  });
  test('a coverage git cannot diff from a readable base is an error, not clean', async ($, on) => {
    branch(on, {
      extra: (a) =>
        a.startsWith(`git diff-tree -r -z --no-renames --name-only ${BASE} `)
          ? { exitCode: 128, stderr: 'fatal: bad' }
          : null,
    });
    const s = (await baseOf($)) as unknown as Record<string, unknown>;
    expect(s.reviewBase).toBe(BASE);
    expect(s.reviewBaseError).toBeUndefined();
    expect(s.uncovered).toBeNull();
    expect(s.changed).toBeNull();
    expect(s.unreadReviews).toBeNull();
    expect(s.error).toBe(
      `could not diff the working tree (listing what changed since ${BASE} failed: fatal: bad)`,
    );
  });
  test('a coverage diff the runner gave up on is a diff error, not a base error', async ($, on) => {
    const w = branch(on);
    w.reject = (a) => a.startsWith(`git diff-tree -r -z --no-renames --name-only ${BASE} `);
    const s = (await baseOf($)) as unknown as Record<string, unknown>;
    expect(s.reviewBase).toBe(BASE);
    expect(s.reviewBaseError).toBeUndefined();
    expect(s.uncovered).toBeNull();
    expect(s.error).toMatch(
      new RegExp(
        `^could not diff the working tree \\(listing what changed since ${BASE} failed: [^(]*timed out\\)$`,
      ),
    );
    expect(s.error).not.toMatch(/git diff-tree failed/);
  });
  test('with no copy of a default branch, everything shows, and the status says why', async ($, on) => {
    branch(on, { extra: answers({}) });
    const s = await baseOf($);
    expect(s.reviewBase).toBe(EMPTY_TREE);
    expect(s.reviewBaseNote).toContain('git remote set-head origin --auto');
  });
  test('a base read with a note keeps it when the diff from it fails', async ($, on) => {
    branch(on, {
      extra: (a) =>
        a.startsWith(`git diff-tree -r -z --no-renames --name-only ${EMPTY_TREE} `)
          ? { exitCode: 128, stderr: 'fatal: bad' }
          : answers({})(a),
    });
    const s = await baseOf($);
    expect(s.reviewBaseNote).toContain('git remote set-head origin --auto');
    expect((s as unknown as Record<string, unknown>).error).toMatch(
      /^could not diff the working tree \(/,
    );
  });
});

describe('what a push carries besides content', () => {
  test('fixup commits not yet folded in refuse the push, naming autosquash', async ($, on) => {
    const w = branch(on, { extra: subjects('fixup! feat: add b\nfeat: add b\n') });
    await review($);
    commit(w);
    await asked($, ASK.push);
    const r = await bash($, 'git push origin fix/x');
    expect(denied(r, 'fixup commits not yet folded in (fix/x: 1 (fixup! feat: add b))')).toBe(true);
    expect(denied(r, 'GIT_SEQUENCE_EDITOR=true git rebase -i --autosquash <base>')).toBe(true);
  });
  test('the fold the refusal names runs', async ($, on) => {
    fakeWorld(on);
    expect(
      ran(await bash($, `GIT_SEQUENCE_EDITOR=true git rebase -i --autosquash ${BASE} </dev/null`)),
    ).toBe(true);
  });
  for (const subject of ['squash! feat: add b', 'amend! feat: add b']) {
    test(`a ${subject.split(' ')[0]} commit refuses the push too`, async ($, on) => {
      const w = branch(on, { extra: subjects(`${subject}\nfeat: add b\n`) });
      await review($);
      commit(w);
      await asked($, ASK.push);
      expect(denied(await bash($, 'git push origin fix/x'), 'fixup commits not yet folded')).toBe(
        true,
      );
    });
  }
  test('a subject that only mentions fixup! pushes', async ($, on) => {
    const w = branch(on, { extra: subjects('docs: explain fixup! commits\n') });
    await review($);
    commit(w);
    await asked($, ASK.push);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
  });
  test('a git log that fails refuses as a git failure', async ($, on) => {
    const w = branch(on, {
      extra: (a) =>
        a.startsWith('git log --format=%s ') ? { exitCode: 128, stderr: 'fatal: bad' } : null,
    });
    await review($);
    commit(w);
    await asked($, ASK.push);
    expect(denied(await bash($, 'git push origin fix/x'), 'git log failed: fatal: bad')).toBe(true);
  });
  test(`a push of exactly ${LARGE_PUSH} files has no split note`, async ($, on) => {
    const w = branch(on, { base: {} });
    w.work = Object.fromEntries(Array.from({ length: LARGE_PUSH }, (_, i) => [`f${i}.ts`, 'new']));
    await review($);
    commit(w);
    await asked($, ASK.push);
    const r = await bash($, 'git push origin fix/x');
    expect(ran(r)).toBe(true);
    expect(has(contextOf(r), 'changed files')).toBe(false);
  });
  test('a reviewed push of many files runs, with a note suggesting a split', async ($, on) => {
    const many = Object.fromEntries(
      Array.from({ length: LARGE_PUSH + 1 }, (_, i) => [`f${i}.ts`, 'new']),
    );
    const w = branch(on, { base: {} });
    w.work = many;
    await review($);
    commit(w);
    await asked($, ASK.push);
    const r = await bash($, 'git push origin fix/x');
    expect(ran(r)).toBe(true);
    expect(has(contextOf(r), `publishes ${LARGE_PUSH + 1} changed files`)).toBe(true);
  });
  test('a reviewed push of a few files has no split note', async ($, on) => {
    const w = branch(on);
    await review($);
    commit(w);
    await asked($, ASK.push);
    const r = await bash($, 'git push origin fix/x');
    expect(ran(r)).toBe(true);
    expect(has(contextOf(r), 'changed files')).toBe(false);
  });
});

describe('what a push publishes when the default branch gives no base', () => {
  test('the first push to an empty remote runs when every file it holds was reviewed', async ($, on) => {
    const w = branch(on, { extra: empty, base: {} });
    await review($);
    commit(w);
    await asked($, ASK.push);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
  });
  test('the first push to an empty remote refuses a file no reviewer saw', async ($, on) => {
    const w = branch(on, { extra: empty });
    await review($);
    commit(w);
    await asked($, ASK.push);
    expect(denied(await bash($, 'git push origin fix/x'), 'never reviewed: a.ts')).toBe(true);
  });
  test('with no history shared with the default branch, every file it holds counts', async ($, on) => {
    const w = branch(on, {
      extra: (a) => (a.startsWith('git merge-base ') ? { exitCode: 1, stdout: '' } : null),
    });
    commit(w);
    await asked($, ASK.push);
    expect(denied(await bash($, 'git push origin fix/x'), 'never reviewed: a.ts, b.ts')).toBe(true);
    // A review there shows everything the tip holds too, so it covers the push.
    await review($);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
  });
  test('a git failure is named as one, not as content to review', async ($, on) => {
    const w = branch(on, {
      extra: (a) =>
        a.startsWith('git merge-base ') ? { exitCode: 128, stderr: 'fatal: bad object x' } : null,
    });
    await review($);
    commit(w);
    await asked($, ASK.push);
    const r = await bash($, 'git push origin fix/x');
    expect(denied(r, 'git failed (fix/x: git merge-base failed: fatal: bad object x)')).toBe(true);
    expect(denied(r, 'Push again once git answers')).toBe(true);
    expect(denied(r, '/review-cycle:review')).toBe(false);
  });
  test('a merge base the runner gives up on is named as a git failure', async ($, on) => {
    const w = branch(on);
    await review($);
    commit(w);
    await asked($, ASK.push);
    w.reject = (a) => a.startsWith('git merge-base ');
    const r = await bash($, 'git push origin fix/x');
    expect(denied(r, 'git failed (fix/x: git merge-base failed: ')).toBe(true);
    expect(denied(r, 'Push again once git answers')).toBe(true);
  });
  test('a copy lookup the runner gives up on is named as a git failure', async ($, on) => {
    const w = branch(on);
    await review($);
    commit(w);
    await asked($, ASK.push);
    w.reject = (a) => a === copiesOf('main');
    const r = await bash($, 'git push origin fix/x');
    expect(denied(r, 'git failed (fix/x: git for-each-ref failed: ')).toBe(true);
  });
  test('a copy of the default branch git cannot list is named, not read as none', async ($, on) => {
    let broken = false;
    const w = branch(on, {
      extra: (a) =>
        broken && a === copiesOf('main') ? { exitCode: 128, stderr: 'fatal: bad ref' } : null,
    });
    await review($);
    commit(w);
    await asked($, ASK.push);
    broken = true;
    const r = await bash($, 'git push origin fix/x');
    expect(denied(r, 'git failed (fix/x: git for-each-ref failed: fatal: bad ref)')).toBe(true);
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
    await asked($, ASK.push);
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
    await asked($, ASK.stackLease);
    expect(
      denied(
        await bash($, 'gh stack push'),
        'it publishes content no reviewer saw (spike/two: never reviewed: b.ts)',
      ),
    ).toBe(true);
  });
  test('a reviewed stack pushes, and the push ends its review rounds', async ($, hook) => {
    const w = branch(hook, { extra: onStack('spike/two'), files, settings: 'push' });
    await review($);
    commit(w);
    w.shell = function (this: World) {
      this.refs = { 'refs/remotes/origin/spike/two': TIP };
      this.reflogs = { 'refs/remotes/origin/spike/two': [`${TIP} update by push`] };
    };
    await asked($, ASK.stackLease);
    expect(ran(await bash($, 'gh stack push'))).toBe(true);
    const s = (await $.tool.call({ tool: 'mcp__review-cycle__status' })) as { result: string };
    expect(JSON.parse(s.result).roundsSinceCommit).toBe(0);
  });
  test(
    'with the Review gate off, an unreviewed layer pushes',
    { options: { enabled: false, publish: 'on' } },
    async ($, hook) => {
      const w = branch(hook, { extra: onStack('spike/two'), files, settings: 'push' });
      commit(w);
      await asked($, ASK.stackLease);
      expect(ran(await bash($, 'gh stack push'))).toBe(true);
    },
  );
  test('a branch in no stack publishes nothing for the check', async ($, hook) => {
    const w = branch(hook, { extra: onStack('other'), files, settings: 'push' });
    commit(w);
    await asked($, ASK.stackLease);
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
    await asked($, ASK.push);
    expect(denied(await bash($, 'gh stack link feat/a'), 'feat/a: never reviewed: b.ts')).toBe(
      true,
    );
  });
  test(
    'with the Review gate off, an unreviewed branch links',
    { options: { enabled: false, publish: 'on' } },
    async ($, on) => {
      const w = branch(on, { extra: remotes(() => true), settings: 'never stop' });
      commit(w);
      await asked($, ASK.push);
      expect(denied(await bash($, 'gh stack link feat/a'), 'no reviewer saw')).toBe(false);
    },
  );
  test('a branch git failed to read is refused, not taken for one that is not here', async ($, on) => {
    const w = branch(on, {
      extra: (a) =>
        a.startsWith('git rev-parse --verify -q refs/heads/feat/a')
          ? { exitCode: 128, stderr: 'fatal: bad object' }
          : remotes(() => true)(a),
      settings: 'never stop',
    });
    commit(w);
    await asked($, ASK.push);
    const r = await bash($, 'gh stack link feat/a');
    expect(ran(r)).toBe(false);
    expect(denied(r, 'bad object')).toBe(true);
  });
  test('a name with no local branch is linked by its pull request, not pushed', async ($, on) => {
    const w = branch(on, { extra: remotes((b) => b !== 'teammate/x'), settings: 'never stop' });
    commit(w);
    await asked($, ASK.push);
    const r = await bash($, 'gh stack link teammate/x');
    expect(denied(r, 'git failed')).toBe(false);
    expect(denied(r, 'no reviewer saw')).toBe(false);
  });
});
