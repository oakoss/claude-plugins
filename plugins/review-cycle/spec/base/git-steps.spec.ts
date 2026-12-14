import { describe, expect, test } from 'vitest';

import {
  basesWith,
  currentBranchOf,
  defaultBases,
  headOf,
  heldTrees,
  pushedRefs,
  remoteRefs,
  repoAt,
  reviewBaseRead,
  treeOf,
  type Git,
  type Run,
} from '../../hooks/base/git';
import { pushedUnreviewed, unreviewedPublished } from '../../hooks/review/push-coverage';

const SHA = 'a'.repeat(40);
const TIMED_OUT = new Error('timed out');

// A git that answers each command from `answers`, by the first match, and
// rejects the one `rejects` matches as a runner that gave up on it would.
const gitOf =
  (answers: [RegExp, Partial<Run>][], rejects?: RegExp): Git =>
  (argv) => {
    const a = argv.join(' ');
    if (rejects?.test(a)) return Promise.reject(TIMED_OUT);
    const hit = answers.find(([re]) => re.test(a))?.[1];
    return Promise.resolve({ exitCode: 0, stdout: '', stderr: '', ...hit });
  };

const HEAD_IS: [RegExp, Partial<Run>] = [/HEAD\^\{commit\}/, { stdout: `${SHA}\n` }];
const DETACHED: [RegExp, Partial<Run>] = [/symbolic-ref -q HEAD$/, { exitCode: 1 }];
const MAIN_COPY: [RegExp, Partial<Run>] = [/refs\/remotes\/\*\/main$/, { stdout: `${SHA}\n` }];
const MERGE_BASE: [RegExp, Partial<Run>] = [/merge-base/, { stdout: `${SHA}\n` }];

describe('a git step the runner gives up on is named', () => {
  const cases: [string, () => Promise<unknown>, string][] = [
    ['repoAt', () => repoAt(gitOf([], /--show-toplevel/), null), 'git rev-parse'],
    [
      'currentBranchOf',
      () => currentBranchOf(gitOf([], /symbolic-ref --quiet/), '/r'),
      'git symbolic-ref HEAD',
    ],
    ['headOf', () => headOf(gitOf([], /HEAD\^\{commit\}/), '/r'), 'git rev-parse HEAD'],
    ['treeOf', () => treeOf(gitOf([], /abc\^\{tree\}/), '/r', 'abc'), 'git rev-parse abc^{tree}'],
    ['heldTrees', () => heldTrees(gitOf([], /cat-file/), '/r', ['x']), 'git cat-file'],
    [
      'defaultBases',
      () => defaultBases(gitOf([], /refs\/remotes\/\*\/main/), '/r', SHA, 'main'),
      'git for-each-ref',
    ],
    ['basesWith', () => basesWith(gitOf([], /merge-base/), '/r', SHA, [SHA]), 'git merge-base'],
    [
      "reviewBaseRead's branch",
      () => reviewBaseRead(gitOf([HEAD_IS], /symbolic-ref -q HEAD$/), '/r'),
      'git symbolic-ref',
    ],
    [
      "reviewBaseRead's push remote",
      () =>
        reviewBaseRead(
          gitOf([HEAD_IS, [/symbolic-ref -q HEAD$/, { stdout: 'refs/heads/x\n' }]], /push:remote/),
          '/r',
        ),
      'git for-each-ref',
    ],
    [
      "reviewBaseRead's remote HEADs",
      () => reviewBaseRead(gitOf([HEAD_IS, DETACHED], /refs\/remotes\/\*\/HEAD/), '/r'),
      'git for-each-ref',
    ],
    [
      "reviewBaseRead's count",
      () => reviewBaseRead(gitOf([HEAD_IS, DETACHED, MAIN_COPY, MERGE_BASE], /rev-list/), '/r'),
      'git rev-list --count',
    ],
    ['remoteRefs', () => remoteRefs(gitOf([], /refs\/remotes$/), '/r'), 'git for-each-ref'],
    [
      'pushedRefs',
      () => pushedRefs(gitOf([], /log -g/), '/r', new Map(), new Map([['refs/remotes/o/x', SHA]])),
      'git log -g refs/remotes/o/x',
    ],
    [
      "pushedRefs' remotes",
      () =>
        pushedRefs(
          gitOf([[/log -g/, { stdout: `${SHA} update by push\n` }]], /^git remote$/),
          '/r',
          new Map(),
          new Map([['refs/remotes/o/x', SHA]]),
        ),
      'git remote',
    ],
    [
      "pushedUnreviewed's copy of the default branch",
      () =>
        pushedUnreviewed(
          gitOf(
            [
              [/^git remote$/, { stdout: 'o\n' }],
              [/symbolic-ref/, { stdout: 'refs/remotes/o/main\n' }],
            ],
            /refs\/remotes\/o\/main\^\{commit\}/,
          ),
          '/r',
          [{ name: 'o/x', id: SHA, old: null }],
          [],
        ),
      'git rev-parse refs/remotes/o/main',
    ],
    [
      "pushedUnreviewed's remotes",
      () => pushedUnreviewed(gitOf([], /^git remote$/), '/r', [], []),
      'git remote',
    ],
    [
      "pushedUnreviewed's default branch",
      () =>
        pushedUnreviewed(
          gitOf([[/^git remote$/, { stdout: 'o\n' }]], /symbolic-ref -q refs\/remotes\/o\/HEAD/),
          '/r',
          [{ name: 'o/x', id: SHA, old: null }],
          [],
        ),
      'git symbolic-ref',
    ],
    [
      "pushedUnreviewed's copies",
      () =>
        pushedUnreviewed(
          gitOf(
            [
              [/^git remote$/, { stdout: 'o\n' }],
              [/symbolic-ref/, { stdout: 'refs/remotes/o/main\n' }],
              [/\^\{commit\}/, { stdout: `${SHA}\n` }],
            ],
            /%\(objectname\)%09%\(refname\)/,
          ),
          '/r',
          [{ name: 'o/main', id: SHA, old: null }],
          [],
        ),
      'git for-each-ref',
    ],
  ];
  for (const [what, call, step] of cases) {
    test(what, async () => {
      await expect(call()).rejects.toThrow(`${step} failed: timed out`);
    });
  }

  test('a push whose log the runner gives up on is refused, naming it', async () => {
    const git = gitOf([[/\^\{commit\}/, { stdout: `${SHA}\n` }]], /^git log --format=%s/);
    const f = await unreviewedPublished(
      git,
      '/r',
      [{ from: SHA, to: 'refs/heads/x', old: null, defaultBranch: null }],
      [],
    );
    expect(f.failed).toEqual(['x: git log failed: timed out']);
  });

  test('a push whose tip the runner gives up on resolving is refused, naming it', async () => {
    const f = await unreviewedPublished(
      gitOf([], /\^\{commit\}/),
      '/r',
      [{ from: 'HEAD', to: 'refs/heads/x', old: null, defaultBranch: null }],
      [],
    );
    expect(f.failed).toEqual(['x: git rev-parse HEAD failed: timed out']);
  });

  test('a push whose old tip the runner gives up on is refused, not read as unreviewed', async () => {
    const OLD = 'b'.repeat(40);
    const git = gitOf(
      [
        [/\^\{commit\}/, { stdout: `${SHA}\n` }],
        [/diff-tree/, { stdout: 'p.ts\0' }],
      ],
      new RegExp(`${OLD}\\^\\{commit\\}`),
    );
    const f = await unreviewedPublished(
      git,
      '/r',
      [{ from: SHA, to: 'refs/heads/x', old: OLD, defaultBranch: null }],
      [],
    );
    expect(f.failed).toEqual([`x: git rev-parse ${OLD} failed: timed out`]);
    expect(f.unseen).toEqual([]);
  });
});

describe('output git printed cleanly but the gate cannot read', () => {
  test('a merge base that is no commit is named, not read as an exit', async () => {
    const git = gitOf([[/merge-base/, { stdout: 'garbage\n' }]]);
    await expect(basesWith(git, '/r', SHA, [SHA])).rejects.toThrow(
      'git merge-base printed "garbage", which the gate cannot read',
    );
  });
  test('a count that is no number is named, not read as an exit', async () => {
    const git = gitOf([HEAD_IS, DETACHED, MAIN_COPY, MERGE_BASE, [/rev-list/, { stdout: 'x\n' }]]);
    await expect(reviewBaseRead(git, '/r')).rejects.toThrow(
      'git rev-list --count printed "x", which the gate cannot read',
    );
  });
});
