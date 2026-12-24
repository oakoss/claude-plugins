import { describe, expect, test } from 'vitest';

import { flow, job, pull, watched } from '../hooks/fixtures';
import {
  barOf,
  belowOf,
  changesStacks,
  clockText,
  layeredOf,
  layerOf,
  needsStack,
  orderedOf,
  createdPull,
  delayOf,
  errorLine,
  followTrunk,
  GIVE_UP_AFTER,
  needsTrunk,
  isCleared,
  askOf,
  notedReview,
  clearedConflicts,
  heldNewsOf,
  isRefused,
  isUnreadable,
  isQuotaLow,
  isReleasePull,
  isNetworkError,
  isTimedOut,
  isRateLimited,
  offlineDelayOf,
  pauseOf,
  retryDelayOf,
  untilText,
  isSettled,
  lineOf,
  rerunKey,
  takeOverPush,
  type Segment,
  mergedPullOf,
  mergingPull,
  movesPulls,
  pushedBranches,
  pushedPull,
  shownOf,
  submittedPulls,
  stillRunning,
  toastOf,
  verdictOf,
  QUIET_CAP,
  settingsOf,
  tellsOf,
  toldAfter,
  wakeOf,
  WAKE_RULES,
  heldWith,
  noticeOf,
  contextOf,
  suggestionOf,
  savedOf,
  savedFrom,
  entryOf,
  prunedOf,
  SESSIONS_KEPT,
  type BotSetting,
  type Memory,
  type WakeSetting,
} from '../hooks/watch';
import type { Activity, AppRun, Job, Pull, Watch, Workflow } from '../types';

const AT = Date.parse('2026-10-03T22:01:10Z');

function verdictAt(p: Pull, estimates: Record<string, number> = {}, host = 'github.com', now = AT) {
  return verdictOf(p, estimates, host, now);
}

const ci = (jobs: Job[]) => flow(1, 'CI', jobs);
const codeql = (conclusion: string | null) => flow(2, 'CodeQL', [job('Analyze', conclusion)]);
const green = () => ci([job('CI Summary', 'SUCCESS', true)]);
const reviewer = (
  status: 'running' | 'done',
  conclusion: string | null = null,
  took: number | null = null,
): AppRun => {
  const at = { app: 7, name: 'pullfrog', url: 'https://pullfrog.com/run/1' };
  return status === 'running' ? { ...at, status } : { ...at, status, conclusion, took };
};
const VERCEL = { app: 1, name: 'Vercel', url: 'https://x/vercel' };
// A pull request whose head commit is known, its checks passed unless given.
const headed = (over: Partial<Pull> = {}, workflows: Workflow[] = [green()]) =>
  pull(workflows, { headOid: 'a1', ...over });
const draftOn = (workflows: Workflow[], over: Partial<Pull> = {}) =>
  pull(workflows, { isDraft: true, headOid: 'a1', ...over });

describe('createdPull', () => {
  test('reads the URL gh pr create prints on its last line', () => {
    const out = 'Creating pull request\nhttps://github.com/oakoss/claude-plugins/pull/128\n';
    expect(createdPull('gh pr create --title x --body-file b.md', out)).toEqual({
      host: 'github.com',
      repo: 'oakoss/claude-plugins',
      number: 128,
      url: 'https://github.com/oakoss/claude-plugins/pull/128',
    });
  });

  test('takes the last URL on a line of its own', () => {
    const out = 'see https://github.com/x/y/pull/1 for context\nhttps://github.com/o/r/pull/42\n';
    expect(createdPull('cd repo && gh pr create', out)?.number).toBe(42);
  });

  test('reads gh pr create after any shell separator, a newline included', () => {
    const url = 'https://github.com/o/r/pull/5';
    for (const command of ['cd r\ngh pr create', 'cat b | gh pr create -F -', '(gh pr create)']) {
      expect(createdPull(command, url)?.number).toBe(5);
    }
  });

  test('takes gh’s repository flag before the command, and no other', () => {
    const url = 'https://github.com/o/r/pull/5';
    for (const flag of ['-R o/r', '-Ro/r', '--repo o/r', '--repo=o/r']) {
      expect(createdPull(`gh ${flag} pr create --fill`, url)?.number).toBe(5);
      for (const moves of ['pr merge 5', 'pr review 5 -a', 'run rerun 9', 'workflow run ci.yml'])
        expect(movesPulls(`gh ${flag} ${moves}`)).toBe(true);
      expect(createdPull(`gh ${flag} pr view 5`, url)).toBeNull();
    }
    expect(createdPull('gh search code pr create', url)).toBeNull();
  });

  test('keeps the host in lower case, so one PR is one watch', () => {
    expect(createdPull('gh pr create', 'https://GitHub.com/o/r/pull/5')?.host).toBe('github.com');
  });

  test('ignores a PR URL another command printed', () => {
    expect(createdPull('gh pr view 128', 'https://github.com/o/r/pull/128')).toBeNull();
    expect(createdPull('echo gh pr create', 'https://github.com/o/r/pull/128')).toBeNull();
  });

  test('ignores a URL that is not a pull request’s', () => {
    for (const url of [
      'a pull request already exists',
      'https://github.com/../../pull/7',
      'https://github.com/o/r/pull/0',
      'https://./o/r/pull/1',
      'https://-/o/r/pull/1',
      'https://a_b/o/r/pull/1',
      '  https://github.com/o/r/pull/1',
      'https://github.com/o/r/pull/1 and more',
    ]) {
      expect(createdPull('gh pr create', url)).toBeNull();
    }
  });
});

describe('submittedPulls', () => {
  // As gh stack submit printed it for stack #236, verbatim.
  const out = [
    'Checking stack state...',
    'Pushing to origin...',
    '✓ Created PR #234 (https://github.com/oakoss/claude-plugins/pull/234) for docs/review-cycle-stack-merge-setting',
    '✓ Created PR #235 (https://github.com/oakoss/claude-plugins/pull/235) for docs/review-cycle-stack-create-label',
    '✓ Stack created on GitHub with 2 PRs (stack #236)',
    '✓ Pushed and synced 2 branches',
  ].join('\n');

  test('reads every pull request gh stack submit created, in order', () => {
    expect(submittedPulls('gh stack submit --auto --open', out)).toEqual([
      {
        host: 'github.com',
        repo: 'oakoss/claude-plugins',
        number: 234,
        url: 'https://github.com/oakoss/claude-plugins/pull/234',
      },
      {
        host: 'github.com',
        repo: 'oakoss/claude-plugins',
        number: 235,
        url: 'https://github.com/oakoss/claude-plugins/pull/235',
      },
    ]);
    expect(submittedPulls('cd repo && gh stack submit', out)).toHaveLength(2);
  });

  test('a layer it could not create, or another command, adds none', () => {
    expect(submittedPulls('gh stack submit', '⚠ failed to create PR for feat/b\n')).toEqual([]);
    expect(submittedPulls('gh stack push', out)).toEqual([]);
    expect(submittedPulls('echo gh stack submit', out)).toEqual([]);
    expect(
      submittedPulls('gh stack submit', '  Created PR #1 (https://github.com/o/r/pull/1) for a\n'),
    ).toEqual([]);
    expect(
      submittedPulls('gh stack submit', 'Created PR #1 (https://github.com/o/r/pull/0) for a\n'),
    ).toEqual([]);
  });
});

describe('mergingPull', () => {
  test('names the pull request a merge names, and none for a bare merge', () => {
    expect(mergingPull('gh pr merge 144 --squash --delete-branch')).toEqual({
      pull: '144',
      repo: null,
    });
    expect(mergingPull('gh pr merge https://github.com/o/r/pull/7')).toEqual({
      pull: 'https://github.com/o/r/pull/7',
      repo: null,
    });
    expect(mergingPull('gh pr merge --squash --delete-branch')).toBeNull();
    expect(mergingPull('git push && GH_PAGER= gh pr merge feat/a --auto')).toEqual({
      pull: 'feat/a',
      repo: null,
    });
  });

  test('skips option values, the repository among them', () => {
    const cases: [string, string, string | null][] = [
      ['gh pr merge -t "Ship 12" -b \'a b\' -R o/r 9', '9', 'o/r'],
      ['gh pr merge --repo=o/r --subject=x --squash 4', '4', 'o/r'],
      ['gh pr merge --repo=o/r 9', '9', 'o/r'],
      ['gh pr merge --subject "Ship it" 9', '9', null],
      ['gh pr merge --body-file m.txt -A a@b.c 9', '9', null],
      ['gh pr merge --match-head-commit abc123 5', '5', null],
      // Short options group, and a valued one takes the rest of its word.
      ['gh pr merge 5 -Ro/r', '5', 'o/r'],
      ['gh pr merge 5 -R=o/r', '5', 'o/r'],
      ['gh pr merge -dR o/r 5', '5', 'o/r'],
      ['gh pr merge -sb "body" 5', '5', null],
      ['GH_REPO=o/r gh pr merge 12', '12', 'o/r'],
      ['gh -R o/r pr merge 5', '5', 'o/r'],
      ['gh -Ro/r pr merge 5', '5', 'o/r'],
      ['gh -R=o/r pr merge 5', '5', 'o/r'],
      ['gh --repo=o/r pr merge 5', '5', 'o/r'],
      ['gh --repo my-Repo/r pr merge 5', '5', 'my-Repo/r'],
      ['GH_REPO=a/b gh --repo "o/r" pr merge 5 -s', '5', 'o/r'],
      ['gh -R a/b pr merge 5 -R o/r', '5', 'o/r'],
    ];
    for (const [command, pull, repo] of cases) {
      expect(mergingPull(command)).toEqual({ pull, repo });
    }
  });

  test('reads only its own command: quotes, redirections, comments and continued lines', () => {
    expect(mergingPull('gh pr merge 3 && gh pr view 4')?.pull).toBe('3');
    expect(mergingPull('gh pr merge -t "a; b" 3')?.pull).toBe('3');
    expect(mergingPull('gh pr merge --squash && gh pr checks -R x/y 4')).toBeNull();
    expect(mergingPull('gh pr merge --squash\ngh pr view 4')).toBeNull();
    expect(mergingPull('gh pr merge --squash # 4 is the current one')).toBeNull();
    expect(mergingPull('gh pr merge --squash >/tmp/merge.log 2>&1')).toBeNull();
    expect(mergingPull('gh pr merge > log 7')?.pull).toBe('7');
    expect(mergingPull('gh pr merge \\\n  --squash 8')?.pull).toBe('8');
  });

  test('merges nothing for help, turning auto-merge off, or another command', () => {
    for (const command of [
      'gh pr merge --help',
      'gh pr merge 5 -h',
      'gh pr merge 5 --disable-auto',
      'gh pr view 5',
      'echo gh pr merge 5',
      'git merge main',
    ]) {
      expect(mergingPull(command)).toBeNull();
    }
  });

  test('follows no merge run from another directory or host', () => {
    for (const command of [
      'cd ../other && gh pr merge 12',
      'pushd x; gh pr merge 12',
      '(cd x && gh pr merge 12)',
      'GH_HOST=ghe.example.com gh pr merge 12',
    ]) {
      expect(mergingPull(command)).toBeNull();
    }
    expect(mergingPull("GH_REPO='o/r' gh pr merge 12")?.repo).toBe('o/r');
  });

  test('follows a named merge after a checkout: gh resolves it the same way', () => {
    for (const command of [
      'git push && gh pr merge 12',
      'git switch main && gh pr merge 12',
      'git -p checkout other && gh pr merge 12',
      'gh pr checkout 12 && gh pr merge 12',
      'echo cd; gh pr merge 12',
    ]) {
      expect(mergingPull(command)?.pull).toBe('12');
    }
  });
});

describe('mergedPullOf', () => {
  const url = 'https://github.com/o/r/pull/7';
  const at = Date.parse('2026-10-08T16:00:00Z');
  const view = (state: string, mergedAt: string | null) => JSON.stringify({ url, state, mergedAt });

  test('is the pull request when open, or merged after the command started', () => {
    const target = { host: 'github.com', repo: 'o/r', number: 7, url };
    expect(mergedPullOf(view('OPEN', null), at)).toEqual(target);
    // However long the command ran after its merge.
    expect(mergedPullOf(view('MERGED', '2026-10-08T16:25:00Z'), at)).toEqual(target);
    // GitHub's clock up to two minutes behind.
    expect(mergedPullOf(view('MERGED', '2026-10-08T15:58:00Z'), at)).toEqual(target);
  });

  test('is stale when merged before or closed: a mention, not Claude’s merge', () => {
    expect(mergedPullOf(view('MERGED', '2026-10-08T15:57:59Z'), at)).toBe('stale');
    expect(mergedPullOf(view('MERGED', null), at)).toBe('stale');
    expect(mergedPullOf(view('CLOSED', null), at)).toBe('stale');
  });

  test('is null when the answer names no pull request', () => {
    expect(mergedPullOf('not json', at)).toBeNull();
    expect(mergedPullOf(JSON.stringify({ url: 'https://example.com' }), at)).toBeNull();
  });
});

describe('movesPulls', () => {
  test('a push or a merge, after any shell separator', () => {
    for (const command of [
      'git push',
      'git push -u origin feat/x',
      'git -C repo push',
      'cd repo && git push',
      'pnpm test\ngit push',
      'git commit -m x; git push',
      'cat m | git push',
      '(git push)',
      '  git push',
      'GIT_TRACE=1 git push',
      'git -c core.x=y push',
      'git --no-pager push',
      'gh pr merge 129 --squash',
      'gh run rerun 37238665430 --failed',
      'gh workflow run ci.yml --ref feat/x',
      'gh stack submit --auto',
      'gh stack push',
      'gh stack sync',
      'gh stack merge 236 --yes --squash',
      'gh pr review 95 --approve',
      `gh api graphql -f query='mutation { resolveReviewThread(input: {threadId: "T"}) { thread { isResolved } } }'`,
      `for t in A B; do gh api graphql -F id="$t" -f query='\nmutation($id: ID!) {\n  resolveReviewThread(input: {threadId: $id}) { thread { id } }\n}'; done`,
      `gh api graphql -f query='mutation { unresolveReviewThread(input: {threadId: "T"}) { thread { id } } }'`,
      `Q='mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { id } } }'\nfor id in A B; do gh api graphql -F id="$id" -f query="$Q"; done`,
      `gh api --hostname ghe.example.com graphql -f query='mutation { resolveReviewThread(input: {threadId: "T"}) { thread { id } } }'`,
    ]) {
      expect(movesPulls(command)).toBe(true);
    }
  });

  test('not a command that only names one', () => {
    for (const command of [
      'git status',
      'echo git push',
      'gh pr view 129',
      'git pushd',
      'gh run view 37238665430',
      'gh workflow list',
      'gh stack view --json',
      'gh pr reviews 95',
      `gh api graphql -f query='{ repository(owner: "o", name: "r") { pullRequest(number: 95) { reviewThreads(first: 50) { nodes { id isResolved } } } } }'`,
      `gh api graphql -f query='mutation { addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: "T", body: "done"}) { comment { id } } }'`,
      'echo resolveReviewThread',
    ]) {
      expect(movesPulls(command)).toBe(false);
    }
  });
});

// What `git push` printed: its remote line, then one ref line.
const pushOut = (to: string, ref: string) => `remote: \n${to}\n${ref}\n`;
const branch = (host: string, repo: string, name: string) => ({
  host,
  repo,
  url: `https://${host}/${repo}/tree/${name}`,
  branch: name,
});

describe('pushedBranches', () => {
  test('reads the remote and each branch the push moved', () => {
    expect(
      pushedBranches(
        'git push -u origin feat/x',
        pushOut('To github.com:o/r.git', ' * [new branch]      feat/x -> feat/x'),
      ),
    ).toEqual([branch('github.com', 'o/r', 'feat/x')]);
    expect(
      pushedBranches(
        'git push',
        pushOut('To https://github.com/o/r.git', '   1a1f1ba..93cfbf4  main -> main'),
      ),
    ).toEqual([branch('github.com', 'o/r', 'main')]);
    expect(
      pushedBranches(
        'git push --force-with-lease',
        pushOut(
          'To ssh://git@GHE.example.com:22/o/r',
          ' + 1a1f1ba...93cfbf4 feat -> feat (forced update)',
        ),
      ),
    ).toEqual([branch('ghe.example.com', 'o/r', 'feat')]);
  });

  test('a delete, a rejection, a tag or nothing to push moves no branch', () => {
    for (const ref of [
      ' - [deleted]         feat/x',
      ' ! [rejected]        main -> main (fetch first)',
      ' * [new tag]         v1.0.0 -> v1.0.0',
      'Everything up-to-date',
    ]) {
      expect(pushedBranches('git push', pushOut('To github.com:o/r.git', ref))).toEqual([]);
    }
  });

  test('reads --porcelain output, its refs named in full', () => {
    const out = [
      'To github.com:o/r.git',
      '*\trefs/heads/feat:refs/heads/porc\t[new branch]',
      ' \trefs/heads/feat:refs/heads/feat\t6146ffb..1cf72bb',
      '!\trefs/heads/main:refs/heads/main\t[rejected] (fetch first)',
      'Done',
    ].join('\n');
    expect(pushedBranches('git push --porcelain', out)).toEqual([
      branch('github.com', 'o/r', 'porc'),
      branch('github.com', 'o/r', 'feat'),
    ]);
  });

  test('a ref outside refs/heads or a remote on no host moves no branch', () => {
    const moved = pushOut('To github.com:o/r.git', ' * [new branch]      feat -> feat');
    const feat = [branch('github.com', 'o/r', 'feat')];
    expect(pushedBranches('git push origin feat 2>&1 | tail -n 20', moved)).toEqual(feat);
    for (const ref of [
      '   72aa440..b87bb85  refs/notes/commits -> refs/notes/commits',
      ' + 72aa440...b87bb85 feat -> refs/pull/1/head (forced update)',
    ]) {
      expect(pushedBranches('git push', pushOut('To github.com:o/r.git', ref))).toEqual([]);
    }
    const local = `${moved}To /srv/backup.git\n * [new branch]      scratch -> scratch\n`;
    expect(pushedBranches('git push', local)).toEqual([branch('github.com', 'o/r', 'feat')]);
  });

  test('only for a git push, and only after its remote', () => {
    const moved = pushOut('To github.com:o/r.git', '   1a1f1ba..93cfbf4  main -> main');
    expect(pushedBranches('git log', moved)).toEqual([]);
    expect(pushedBranches('git push', '   1a1f1ba..93cfbf4  main -> main\n')).toEqual([]);
  });
});

const LOGIN = 'To get started with GitHub CLI, please run:  gh auth login';

describe('isRefused', () => {
  test.each([
    ['HTTP 404', false],
    ['HTTP 405', false],
    ["Field 'rateLimit' doesn't exist on type 'Query'", false],
    ['Could not resolve to a Ref', false],
    ['HTTP 404: Not Found (repos/o/r/git/ref/heads/fix-403)', false],
    ['Bad credentials (HTTP 401)', true],
    ['HTTP 403', true],
    ["Could not resolve to a Repository with the name 'o/r'.", true],
    ['Resource protected by organization SAML enforcement. You must grant…', true],
    ['Resource not accessible by personal access token', true],
    [
      'Although you appear to have the correct authorization credentials, the `o` organization has an IP allow list enabled',
      true,
    ],
    ['Your token has not been granted the required scopes to execute this query.', true],
  ])('%j is a refusal: %s', (error, refused) => {
    expect(isRefused(error, 'github.com')).toBe(refused);
    expect(isRefused(error, 'gitlab.com')).toBe(refused);
  });
  test('the login prompt is a refusal on github.com alone', () => {
    expect(isRefused(LOGIN, 'github.com')).toBe(true);
    expect(isRefused(LOGIN, 'gitlab.com')).toBe(false);
    expect(isRefused(LOGIN, 'ghe.example.com')).toBe(false);
  });
});

const unreadPush = (refused?: boolean): Watch => ({
  host: 'github.com',
  repo: 'o/r',
  number: 0,
  url: 'https://github.com/o/r/tree/feat/x',
  checkedAt: 0,
  push: { branch: 'feat/x', pushedAt: 0 },
  error: 'gh failed: HTTP 404',
  refused,
});

describe('isUnreadable', () => {
  test('a push past the grace leaves unless a read was refused', () => {
    expect(isUnreadable(unreadPush(), 90_000)).toBe(true);
    expect(isUnreadable(unreadPush(true), 90_000)).toBe(false);
  });
  test('stays within the grace', () => {
    expect(isUnreadable(unreadPush(), 89_999)).toBe(false);
  });
});

describe('errorLine', () => {
  test('keeps the first line, without gh’s prefix', () => {
    expect(errorLine('gh: Could not resolve to a Repository\n')).toBe(
      'Could not resolve to a Repository',
    );
    expect(errorLine('To get started with GitHub CLI, run: gh auth login\nAlternatively…')).toBe(
      'To get started with GitHub CLI, run: gh auth login',
    );
    expect(errorLine('')).toBe('no message');
  });
});

describe('verdictOf', () => {
  test('a failed job in a workflow holding a required check fails the PR', () => {
    const p = pull([ci([job('Typecheck', 'FAILURE'), job('CI Summary', null, true)])]);
    expect(verdictAt(p, {})).toEqual({
      kind: 'failing',
      workflowId: 1,
      workflow: 'CI',
      job: 'Typecheck',
      url: 'https://x/Typecheck',
    });
  });

  test('names the failed job, not the required summary that failed on it', () => {
    const p = pull([ci([job('CI Summary', 'FAILURE', true), job('Typecheck', 'FAILURE')])]);
    expect(verdictAt(p, {})).toMatchObject({ kind: 'failing', job: 'Typecheck' });
  });

  test('falls back to the run’s URL when the job has none', () => {
    const p = pull([ci([{ ...job('Lint', 'FAILURE'), url: '' }, job('S', null, true)])]);
    expect(verdictAt(p, {})).toMatchObject({ url: 'https://x/run/1' });
  });

  test.each(['FAILURE', 'TIMED_OUT', 'CANCELLED', 'STALE', 'STARTUP_FAILURE', 'ACTION_REQUIRED'])(
    'a job that ended %s fails the PR',
    (conclusion) => {
      const p = pull([ci([job('Build', conclusion), job('CI Summary', null, true)])]);
      expect(verdictAt(p, {}).kind).toBe('failing');
    },
  );

  test('a stale job fails as stale, named after a job that failed beside it', () => {
    const stale = pull([ci([job('Build', 'STALE'), job('CI Summary', null, true)])]);
    expect(verdictAt(stale, {})).toMatchObject({ kind: 'failing', job: 'Build', stale: true });
    expect(textOf(watched(stale))).toContain('CI: Build stale');
    const pr = { repo: 'o/r', number: 128, url: 'https://github.com/o/r/pull/128' };
    expect(wakeOf(pr, stale, verdictAt(stale, {}), {}).news).toEqual([
      expect.stringContaining('CI: Build went stale for o/r#128'),
    ]);
    const mixed = pull([ci([job('Build', 'STALE'), job('Lint', 'FAILURE')])]);
    expect(verdictAt(mixed, {})).toMatchObject({ job: 'Lint' });
    expect(verdictAt(mixed, {})).not.toHaveProperty('stale');
    expect(wakeOf(pr, mixed, verdictAt(mixed, {}), {}).news).toEqual([
      expect.stringContaining('CI: Build, Lint failed for o/r#128: https://x/Lint'),
    ]);
    const draft = draftOn([green(), { ...codeql(null), status: 'done', conclusion: 'STALE' }], {
      isGated: true,
    });
    expect(textOf(watched(draft))).toContain('✗ CodeQL stale');
  });

  test('a draft with no workflows names a failed required check, else says only draft', () => {
    expect(textOf(watched(draftOn([], { failedApps: [VERCEL] })))).toContain('✗ Vercel failed');
    expect(textOf(watched(draftOn([])))).toBe('#128 ○ draft');
  });

  test('a failed required App check blocks by name, over conflicts and a clean merge state', () => {
    for (const merge of ['BLOCKED', 'CLEAN', 'DIRTY']) {
      const app = pull([green()], { failedApps: [VERCEL], merge });
      expect(verdictAt(app, {})).toEqual({ kind: 'blocked', reason: 'Vercel failed' });
    }
    const stale = pull([green()], { failedApps: [{ ...VERCEL, stale: true }], merge: 'BLOCKED' });
    expect(verdictAt(stale, {})).toEqual({ kind: 'blocked', reason: 'Vercel stale' });
    const pr = { repo: 'o/r', number: 128, url: 'https://github.com/o/r/pull/128' };
    expect(wakeOf(pr, stale, verdictAt(stale, {}), {}).news).toContain(
      'Vercel, a required check, went stale for o/r#128: https://x/vercel',
    );
  });

  test('a run that failed with no failed job fails the PR as a whole', () => {
    const startup = { ...ci([]), conclusion: 'STARTUP_FAILURE' };
    const v = verdictAt(pull([startup]), {});
    expect(v).toEqual({
      kind: 'failing',
      workflowId: 1,
      workflow: 'CI',
      job: null,
      url: 'https://x/run/1',
    });
    expect(textOf(watched(pull([startup])))).toContain('✗ CI failed');
    expect(toastOf('#1', v, 'running')).toBe('#1 CI failed');
    // A named job failure in a later run is said first.
    expect(verdictAt(pull([startup, codeql('FAILURE')]), {})).toMatchObject({
      workflow: 'CodeQL',
      job: 'Analyze',
    });
    // On a gated pull request, a run with no required job is not counted.
    const docs = { ...flow(3, 'Docs', []), conclusion: 'STARTUP_FAILURE' };
    expect(verdictAt(pull([green(), docs], { isGated: true }), {}).kind).toBe('ready');
  });

  test('a failure outside the required workflows does not fail the PR', () => {
    expect(verdictAt(pull([green(), codeql('FAILURE')]), {}).kind).toBe('ready');
  });

  test('with no required checks, any failure fails the PR', () => {
    expect(verdictAt(pull([codeql('FAILURE')]), {}).kind).toBe('failing');
  });

  test('a running required workflow is the gate', () => {
    const p = pull([codeql(null), ci([job('CI Summary', null, true)])]);
    const v = verdictAt(p, { 'github.com/2': 999_999 });
    expect(v.kind === 'running' && v.gate.name).toBe('CI');
  });

  test('of several running required workflows, the longest is the gate', () => {
    const lint = flow(3, 'Lint', [job('Lint', null, true)]);
    const p = pull([ci([job('CI Summary', null, true)]), lint]);
    const v = verdictAt(p, { 'github.com/1': 250_000, 'github.com/3': 520_000 });
    expect(v.kind === 'running' && v.gate.name).toBe('Lint');
  });

  test('a required check from a GitHub App leaves every workflow optional', () => {
    expect(verdictAt(pull([codeql(null)], { isGated: true }), {}).kind).toBe('ready');
    expect(verdictAt(pull([codeql('FAILURE')], { isGated: true }), {}).kind).toBe('ready');
  });

  test('a queued workflow counts as running', () => {
    const p = pull([flow(1, 'CI', [job('CI Summary', null, true)], 'queued')]);
    expect(verdictAt(p, {}).kind).toBe('running');
  });

  test('without a required one, the longest running workflow on this host is the gate', () => {
    const p = pull([ci([job('Lint', null)]), codeql(null)]);
    const v = verdictAt(p, { 'github.com/1': 60_000, 'github.com/2': 120_000 });
    expect(v.kind === 'running' && v.gate.name).toBe('CodeQL');
    const elsewhere = verdictAt(p, { 'ghe.example.com/2': 120_000 });
    expect(elsewhere.kind === 'running' && elsewhere.gate.name).toBe('CI');
  });

  test('an optional workflow still running does not hold back a mergeable PR', () => {
    expect(verdictAt(pull([green(), codeql(null)]), {}).kind).toBe('ready');
  });

  test.each([
    [{ merge: 'DIRTY' }, { kind: 'blocked', reason: 'conflicts' }],
    [
      { review: 'CHANGES_REQUESTED', merge: 'BLOCKED' },
      { kind: 'blocked', reason: 'changes requested' },
    ],
    [{ merge: 'BEHIND' }, { kind: 'blocked', reason: 'behind base' }],
    [{ merge: 'BLOCKED' }, { kind: 'blocked', reason: 'blocked' }],
    [
      { merge: 'BLOCKED', review: 'REVIEW_REQUIRED' },
      { kind: 'waiting', reason: 'review' },
    ],
    [{ merge: 'UNKNOWN' }, { kind: 'waiting', reason: 'checking' }],
    [{ isDraft: true }, { kind: 'waiting', reason: 'draft' }],
    [{ merge: 'UNSTABLE' }, { kind: 'ready' }],
    [{ merge: 'HAS_HOOKS' }, { kind: 'ready' }],
    [{ state: 'MERGED' as const }, { kind: 'closed' }],
    [{ state: 'CLOSED' as const }, { kind: 'closed' }],
  ])('settled checks with %o read as %o', (over, verdict) => {
    expect(verdictAt(pull([green()], over), {})).toEqual(verdict);
  });

  test('a blocked PR waits on a required App check that has not finished', () => {
    const p = pull([codeql('SUCCESS')], {
      merge: 'BLOCKED',
      isGated: true,
      isRequiredPending: true,
    });
    expect(verdictAt(p, {})).toEqual({ kind: 'waiting', reason: 'checks' });
    expect(delayOf(verdictAt(p, {}), p, AT)).toBe(10_000);
  });

  test('a blocked PR whose checks have not started waits on them', () => {
    expect(verdictAt(pull([], { merge: 'BLOCKED' }), {})).toEqual({
      kind: 'waiting',
      reason: 'checks to start',
    });
  });
});

describe('delayOf', () => {
  test('polls fast while running or settling, slowly while waiting on a person', () => {
    const p = pull([]);
    expect(delayOf({ kind: 'running', gate: codeql(null) }, p, AT)).toBe(10_000);
    expect(delayOf({ kind: 'waiting', reason: 'checking' }, p, AT)).toBe(10_000);
    expect(delayOf({ kind: 'waiting', reason: 'review' }, p, AT)).toBe(60_000);
    expect(delayOf({ kind: 'waiting', reason: 'draft' }, p, AT)).toBe(60_000);
    // A layer below is read on its own, and its change reads this one again.
    expect(delayOf({ kind: 'waiting', reason: 'layer 1/3' }, p, AT)).toBe(60_000);
    expect(delayOf({ kind: 'waiting', reason: 'layer below' }, p, AT)).toBe(60_000);
    expect(delayOf({ kind: 'ready' }, p, AT)).toBe(60_000);
    expect(delayOf({ kind: 'closed' }, p, AT)).toBeNull();
  });

  test('polls fast while any workflow on the line still runs', () => {
    const p = pull([green(), codeql(null)]);
    expect(delayOf({ kind: 'ready' }, p, AT)).toBe(10_000);
    expect(delayOf({ kind: 'ready' }, pull([green()]), AT)).toBe(60_000);
  });

  test('a line the same for half an hour is read every 5 minutes, while waiting on a person', () => {
    const p = pull([]);
    const review = { kind: 'waiting' as const, reason: 'review' };
    expect(delayOf(review, p, AT, AT - 29 * 60_000)).toBe(60_000);
    expect(delayOf(review, p, AT, AT - 30 * 60_000)).toBe(300_000);
    expect(delayOf({ kind: 'running', gate: codeql(null) }, p, AT, 0)).toBe(10_000);
    const failed = {
      kind: 'merged-failing' as const,
      workflowId: 1,
      workflow: 'CI',
      job: 'x',
      url: '',
    };
    expect(delayOf(failed, p, AT, AT - 30 * 60_000)).toBe(300_000);
  });
});

describe('toastOf', () => {
  const lint = { kind: 'failing' as const, workflowId: 1, workflow: 'CI', job: 'Lint', url: '' };
  const build = { ...lint, job: 'Build' };

  test('says when a PR turns ready or a job fails, once each', () => {
    expect(toastOf('#1', { kind: 'ready' }, 'running')).toBe('#1 is ready to merge');
    expect(toastOf('#1', { kind: 'ready' }, 'ready')).toBeNull();
    expect(toastOf('#1', lint, 'running')).toBe('#1 CI: Lint failed');
    expect(toastOf('#1', lint, shownOf(lint))).toBeNull();
    expect(toastOf('#1', { kind: 'blocked', reason: 'conflicts' }, 'running')).toBeNull();
  });

  test('names the workflows still running beside a ready verdict as not required', () => {
    expect(toastOf('#1', { kind: 'ready' }, 'running', ' merged', ['Visual', 'Docs'])).toBe(
      '#1 is ready to merge; Visual, Docs still running, not required',
    );
    const p = pull([green(), codeql(null), codeql(null)]);
    expect(verdictAt(p, {}).kind).toBe('ready');
    expect(stillRunning(p)).toEqual(['CodeQL']);
    expect(stillRunning(pull([green()]))).toEqual([]);
    const queued = flow(3, 'Docs', [job('Build', null)], 'queued');
    expect(stillRunning(pull([green(), queued]))).toEqual(['Docs']);
    expect(stillRunning(pull([green()], { appRuns: [reviewer('running')] }))).toEqual(['pullfrog']);
    expect(stillRunning(pull([green()], { appRuns: [reviewer('done', 'SUCCESS')] }))).toEqual([]);
  });

  test('says when a different job fails next', () => {
    expect(toastOf('#1', build, shownOf(lint))).toBe('#1 CI: Build failed');
  });

  test('tells failures apart when names hold a slash', () => {
    const a = { ...lint, workflow: 'a/b', job: 'c' };
    const b = { ...lint, workflow: 'a', job: 'b/c' };
    expect(shownOf(a)).not.toBe(shownOf(b));
  });
});

const minute = (m: number) => `2026-10-03T21:${String(m).padStart(2, '0')}:00Z`;

const said = (author: string, at: string, did = 'commented on', isBot = false) => ({
  author,
  at,
  url: `https://x/${author}`,
  did,
  isBot,
  isReview: did !== 'commented on',
  isNotice: false,
  isClean: false,
});

const noted = (commit: string | null): Activity => ({
  ...said('pullfrog', minute(1), 'approved', true),
  notes: 'one finding',
  ...(commit !== null && { commit }),
});

const earlierOf = (commit: string | null, headOid: string | null) =>
  notedReview(pull([], { activity: [noted(commit)], ...(headOid !== null && { headOid }) }))
    ?.earlier;

describe('notedReview', () => {
  test('is earlier only when the review and the head commit are both known and differ', () => {
    expect(earlierOf('z9', 'a1')).toBe(true);
    expect(earlierOf('a1', 'a1')).toBe(false);
    expect(earlierOf(null, 'a1')).toBe(false);
    expect(earlierOf('z9', null)).toBe(false);
  });

  test('names no review whose latest bot review has no notes', () => {
    const clean = { ...noted('a1'), notes: undefined };
    expect(notedReview(pull([], { activity: [noted('z9'), clean], headOid: 'a1' }))).toBe(
      undefined,
    );
  });
});

describe('isQuotaLow', () => {
  test('is low under a tenth of the quota, and unknown is not low', () => {
    expect(isQuotaLow({ remaining: 499, limit: 5000 })).toBe(true);
    expect(isQuotaLow({ remaining: 500, limit: 5000 })).toBe(false);
    expect(isQuotaLow(new Map<string, never>().get('github.com'))).toBe(false);
  });
});

const body = (errors: unknown[]) => JSON.stringify({ errors });

describe('isRateLimited', () => {
  test('reads a limit from gh’s message or the GraphQL errors', () => {
    expect(isRateLimited('', 'gh: API rate limit exceeded for user ID 1.\n')).toBe(true);
    expect(isRateLimited('', 'gh: You have exceeded a secondary rate limit. (HTTP 403)')).toBe(
      true,
    );
    expect(isRateLimited(body([{ type: 'RATE_LIMITED', message: 'x' }]), 'gh: x')).toBe(true);
    expect(isRateLimited(body([{ message: 'API rate limit already exceeded' }]), '')).toBe(true);
    expect(isRateLimited('', 'gh: HTTP 429: Too Many Requests')).toBe(true);
  });

  test('is not any other failure, or a rate limit named in the data', () => {
    expect(isRateLimited('', 'gh: HTTP 502')).toBe(false);
    expect(isRateLimited(body([{ type: 'NOT_FOUND', message: 'x' }]), 'gh: x')).toBe(false);
    expect(isRateLimited(JSON.stringify({ data: { title: 'rate limit' } }), '')).toBe(false);
    expect(isRateLimited('not json', '')).toBe(false);
    expect(isRateLimited('', 'gh: Rate limiting is not enabled. (HTTP 404)')).toBe(false);
  });
});

describe('isTimedOut', () => {
  test('reads a run the host stopped for running too long', () => {
    expect(isTimedOut('pr-watch: $.process.run(gh) aborted: still running after 30000ms')).toBe(
      true,
    );
  });

  test('is not a command that could not start, or a refusal', () => {
    for (const error of [
      'pr-watch: $.process.run: spawn gh ENOENT',
      'gh: Bad credentials (HTTP 401)',
    ]) {
      expect(isTimedOut(error), error).toBe(false);
    }
  });
});

describe('isNetworkError', () => {
  test('reads what gh prints when GitHub cannot be reached', () => {
    for (const stderr of [
      'error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com',
      'Post "https://api.github.com/graphql": net/http: TLS handshake timeout',
      'Post "https://api.github.com/graphql": proxyconnect tcp: dial tcp 127.0.0.1:9: connect: connection refused',
      'Post "https://api.github.com/graphql": read tcp 10.0.0.2:5000->1.2.3.4:443: read: connection reset by peer',
      'Post "https://api.github.com/graphql": dial tcp: lookup api.github.com: no such host',
      'Post "https://api.github.com/graphql": dial tcp 1.2.3.4:443: i/o timeout',
      'Post "https://api.github.com/graphql": EOF',
      'Post "https://api.github.com/graphql": unexpected EOF',
      'gh: Bad Gateway (HTTP 502)',
      'gh: Service Unavailable (HTTP 503)',
      'gh: Gateway Timeout (HTTP 504)',
    ]) {
      expect(isNetworkError(stderr), stderr).toBe(true);
    }
  });

  test('is not a refusal, a missing pull request or a GraphQL error', () => {
    for (const stderr of [
      'gh: Not Found (HTTP 404)',
      'gh: Bad credentials (HTTP 401)',
      'gh: Resource not accessible by integration (HTTP 403)',
      'gh: Server Error (HTTP 500)',
      'gh: Could not resolve to a PullRequest with the number of 999.',
    ]) {
      expect(isNetworkError(stderr), stderr).toBe(false);
    }
  });

  test('tries an unreachable host sooner than a failing read, up to a minute apart', () => {
    expect([1, 2, 3, 4].map((n) => offlineDelayOf(n))).toEqual([15_000, 30_000, 60_000, 60_000]);
  });
});

describe('pauseOf', () => {
  const reset = '2026-10-03T23:00:00Z';

  test('a spent quota waits for its reset', () => {
    const q = { remaining: 0, limit: 5000, resetAt: reset };
    expect(pauseOf(q, undefined, AT)).toEqual({ until: Date.parse(reset), backoff: 60_000 });
  });

  test('any other limit waits a minute, doubling to 15', () => {
    const q = { remaining: 4000, limit: 5000, resetAt: reset };
    const first = pauseOf(q, undefined, AT);
    expect(first).toEqual({ until: AT + 60_000, backoff: 60_000 });
    expect(pauseOf(undefined, first, AT).backoff).toBe(120_000);
    expect(pauseOf(undefined, { until: 0, backoff: 600_000 }, AT).backoff).toBe(900_000);
    expect(pauseOf(undefined, { until: 0, backoff: 900_000 }, AT).backoff).toBe(900_000);
  });

  test('a quota low but not spent waits the backoff, as a secondary limit', () => {
    const q = { remaining: 400, limit: 5000, resetAt: reset };
    expect(pauseOf(q, undefined, AT).until).toBe(AT + 60_000);
  });

  test('a reset already past waits the backoff', () => {
    const q = { remaining: 0, limit: 5000, resetAt: '2026-10-03T22:00:00Z' };
    expect(pauseOf(q, undefined, AT).until).toBe(AT + 60_000);
  });
});

describe('retryDelayOf and untilText', () => {
  test('failed reads wait 10 s, doubling to 5 minutes, some 15 minutes over 8', () => {
    const delays = [1, 2, 3, 4, 5, 6, 7].map((n) => retryDelayOf(n));
    expect(delays).toEqual([10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000]);
    expect(GIVE_UP_AFTER).toBe(8);
  });

  test('names a local time as HH:MM', () => {
    const at = new Date(2026, 9, 3, 7, 5).getTime();
    expect(untilText(at)).toBe('07:05');
  });
});

describe('settingsOf and tellsOf', () => {
  test('read each /config setting, its default when unset or unknown', () => {
    expect(settingsOf({})).toEqual({ wake: 'checks and comments', bots: 'never' });
    expect(settingsOf({ wake: 'checks', botComments: 'reviews' })).toEqual({
      wake: 'checks',
      bots: 'reviews',
    });
    expect(settingsOf({ wake: true, botComments: 'x' })).toEqual({
      wake: 'checks and comments',
      bots: 'never',
    });
  });

  test('tell a person’s activity, and a bot’s by kind as the settings say', () => {
    const person = said('alice', minute(1));
    const botReview = said('coderabbit', minute(2), 'reviewed', true);
    const botComment = said('oakum', minute(3), 'commented on', true);
    const plan = { ...said('planner', minute(4), 'commented on', true), isNotice: true };
    const told = (wake: WakeSetting, bots: BotSetting) => {
      const tells = tellsOf(wake, bots);
      return [person, botReview, botComment, plan].filter((a) => tells(a)).map((a) => a.author);
    };
    expect(told('checks and comments', 'never')).toEqual(['alice']);
    expect(told('checks and comments', 'reviews')).toEqual(['alice', 'coderabbit']);
    expect(told('checks and comments', 'comments and reviews')).toEqual([
      'alice',
      'coderabbit',
      'oakum',
    ]);
    expect(told('checks', 'comments and reviews')).toEqual([]);
    expect(told('off', 'comments and reviews')).toEqual([]);
  });
});

describe('toldAfter', () => {
  test('with waking off, keeps what was told and lasts, and adds nothing', () => {
    expect(toldAfter(['a', 'b'], ['a'], true)).toEqual(['a', 'b']);
    expect(toldAfter(['a', 'b'], ['a', 'c'], false)).toEqual(['a']);
    expect(toldAfter(['a'], undefined, false)).toEqual([]);
  });

  test('tells ready again on waking when it ended and came back while waking was off', () => {
    const pr = { repo: 'o/r', number: 128, url: 'u' };
    const ready = pull([green()]);
    const running = pull([ci([job('Test', null)])], { merge: 'BLOCKED' });
    let told = wakeOf(pr, ready, verdictAt(ready), {}).told;
    for (const p of [running, ready])
      told = toldAfter(wakeOf(pr, p, verdictAt(p), { told }).told, told, false);
    expect(wakeOf(pr, ready, verdictAt(ready), { told }).text).toContain('ready to merge');
  });
});

describe('wakeOf', () => {
  const pr = { repo: 'o/r', number: 128, url: 'https://github.com/o/r/pull/128' };
  const push = { ...pr, number: 0, push: { branch: 'feat/x', pushedAt: AT } };
  // What the next read tells, given what the last one left.
  const after = (p: Pull, last: Memory = {}, w: typeof pr = pr) => wakeOf(w, p, verdictAt(p), last);

  test('says a pull request is ready once', () => {
    const p = pull([green()]);
    const first = after(p);
    expect(first.text).toContain('GitHub reports o/r#128 ready to merge.');
    expect(first.text).not.toContain('checks passed');
    expect(first.text).not.toContain('still running');
    expect(after(p, first).text).toBeNull();
    const running = after(pull([green(), codeql(null)]));
    expect(running.text).toContain(
      'GitHub reports o/r#128 ready to merge. When pr-watch read it, CodeQL was still running, not required to merge.',
    );
    const docs = flow(3, 'Docs', [job('Build', null)], 'queued');
    expect(after(pull([green(), codeql(null), docs])).text).toContain(
      'When pr-watch read it, CodeQL, Docs were still running, not required to merge.',
    );
    // Told once by its key, whatever is still running on a later read.
    expect(after(pull([green()]), running).text).toBeNull();
  });

  test('says once per head commit how an App check that ran a minute or more ended', () => {
    const running = pull([green()], { appRuns: [reviewer('running')], headOid: 'a1' });
    expect(after(running).text).toContain('When pr-watch read it, pullfrog was still running');
    const done = pull([green()], {
      appRuns: [reviewer('done', 'SUCCESS', 269_000)],
      headOid: 'a1',
    });
    const told = after(done, after(running));
    // One that passed leaves Claude nothing to do, so it waits for the next prompt.
    expect(told.news).toEqual([]);
    expect(told.passed).toEqual([]);
    expect(told.clean).toEqual([
      'pullfrog, not required to merge, finished (success) for o/r#128: https://pullfrog.com/run/1',
    ]);
    expect(after(done, told).text).toBeNull();
    const ended = (conclusion: string | null) =>
      after(pull([green()], { appRuns: [reviewer('done', conclusion, 120_000)], headOid: 'c3' }));
    for (const conclusion of ['NEUTRAL', 'SKIPPED']) {
      expect(ended(conclusion).news, conclusion).toEqual([]);
      expect(ended(conclusion).clean, conclusion).toHaveLength(1);
    }
    for (const conclusion of ['CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', null]) {
      expect(ended(conclusion).news, String(conclusion)).toHaveLength(1);
      expect(ended(conclusion).clean, String(conclusion)).toEqual([]);
    }
    // A check that ran seconds, as the CodeQL App's does, is no review.
    const quick = pull([green()], { appRuns: [reviewer('done', 'SUCCESS', 3000)], headOid: 'a1' });
    expect(after(quick).text).not.toContain('pullfrog');
    // One that failed holds back the merge question, so it is told however fast.
    const brief = (conclusion: string | null, took: number | null = 3000) =>
      after(pull([green()], { appRuns: [reviewer('done', conclusion, took)], headOid: 'a1' })).news;
    const broken =
      'pullfrog, not required to merge, finished (failure) for o/r#128: https://pullfrog.com/run/1';
    expect(brief('FAILURE')).toEqual([broken]);
    expect(brief('FAILURE', null)).toEqual([broken]);
    for (const conclusion of ['CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE']) {
      expect(brief(conclusion), conclusion).toHaveLength(1);
    }
    for (const conclusion of ['SUCCESS', 'NEUTRAL', 'SKIPPED', null]) {
      expect(brief(conclusion), String(conclusion)).toEqual([]);
    }
    const next = pull([green()], {
      appRuns: [reviewer('done', 'FAILURE', 120_000)],
      headOid: 'b2',
    });
    expect(after(next, told).news).toEqual([
      'pullfrog, not required to merge, finished (failure) for o/r#128: https://pullfrog.com/run/1',
    ]);
  });

  test('says ready again once it stopped being ready, but not after GitHub recomputes', () => {
    const ready = after(pull([green()]));
    const checking = after(pull([green()], { merge: 'UNKNOWN' }), ready);
    expect(after(pull([green()]), checking).text).toBeNull();
    const running = after(pull([ci([job('Test', null)])], { merge: 'BLOCKED' }), ready);
    expect(after(pull([green()]), running).text).toContain('ready to merge');
  });

  test('asks about the merge once ready with nothing running, apart from the news', () => {
    const at = headed;
    const first = after(at());
    expect(first.ask).toBe(askOf('o/r#128'));
    const layer = at({ base: 'feat/127', stack: { number: 236, trunk: 'main', layers: [128] } });
    expect(after(layer).ask).toBe(askOf('o/r#128', 'stack'));
    expect(after(layer).ask).toBe(
      'o/r#128 is ready to merge and nothing is still running on it; it merges with the layers below it.',
    );
    expect(first.ready).toContain('ready to merge');
    expect(first.text).not.toContain('ask the user');
    expect(after(at(), first).ask).toBeNull();
    // A reviewer still at work holds the ask back, until it is done.
    const reviewing = after(at({ appRuns: [reviewer('running')] }));
    expect(reviewing.ask).toBeNull();
    expect(reviewing.ready).toContain('pullfrog was still running');
    const done = at({ appRuns: [reviewer('done', 'SUCCESS', 120_000)] });
    expect(after(done, reviewing).ask).toBe(askOf('o/r#128'));
    expect(after(done, reviewing).ready).toBeNull();
    expect(after(at({}, [green(), codeql(null)])).ask).toBeNull();
    // Nothing ties one to a commit without its head, and a release is the user's.
    expect(after(pull([green()])).ask).toBeNull();
    const release = { branch: 'oakum/version-packages', repo: 'o/r' };
    expect(after(at({ head: release })).ask).toBeNull();
    expect(after(at({ merge: 'BLOCKED' })).ask).toBeNull();
    expect(after(at({ isDraft: true })).ask).toBeNull();
    // GitHub calls it ready with a check the merge does not wait on failed.
    const optional = flow(3, 'Docs', [job('Build', 'FAILURE')]);
    expect(after(at({}, [green(), optional])).ready).toContain('ready to merge');
    expect(after(at({}, [green(), optional])).ask).toBeNull();
    for (const conclusion of ['FAILURE', 'CANCELLED', null]) {
      const ended = at({ appRuns: [reviewer('done', conclusion, 120_000)] });
      expect(after(ended).ask, String(conclusion)).toBeNull();
    }
  });

  test('asks once per head commit, whatever GitHub recomputes, unless a check failed since', () => {
    const at = headed;
    const asked = after(at());
    const checking = after(at({ merge: 'UNKNOWN' }), asked);
    expect(after(at(), checking).ask).toBeNull();
    const rerun = after(at({ merge: 'BLOCKED' }, [ci([job('Test', null)])]), asked);
    expect(after(at(), rerun).ask).toBeNull();
    const behind = after(at({ merge: 'BEHIND' }), asked);
    expect(after(at(), behind).ask).toBeNull();
    const failed = after(at({ merge: 'BLOCKED' }, [ci([job('Test', 'FAILURE')])]), asked);
    expect(after(at(), failed).ask).toBe(askOf('o/r#128'));
    const refused = after(at({ appRuns: [reviewer('done', 'FAILURE', 120_000)] }), asked);
    expect(after(at(), refused).ask).toBe(askOf('o/r#128'));
    expect(after(at({ headOid: 'b2' }), asked).ask).toBe(askOf('o/r#128'));
  });

  test('says nothing of running checks or a wait on review', () => {
    expect(after(pull([ci([job('Test', null)])])).text).toBeNull();
    expect(after(pull([green()], { merge: 'BLOCKED', review: 'REVIEW_REQUIRED' })).text).toBeNull();
  });

  test('says conflicts and requested changes once each, whatever the checks say', () => {
    const p = pull([ci([job('Lint', 'FAILURE'), job('Test', null)])], {
      merge: 'DIRTY',
      review: 'CHANGES_REQUESTED',
    });
    const first = after(p);
    expect(first.text).toContain('o/r#128 has merge conflicts with main.');
    expect(first.text).toContain('A reviewer requested changes on o/r#128.');
    expect(first.text).toContain('CI: Lint failed for o/r#128: https://x/Lint');
    expect(after(p, first).text).toBeNull();
  });

  test('says a pull request is behind its base once while it lasts, and again once it returns', () => {
    const behind = pull([green()], { merge: 'BEHIND' });
    const first = after(behind);
    expect(first.news).toEqual([
      'o/r#128 is behind main, so it is not ready to merge until it is brought up to date.',
    ]);
    expect(after(behind, first).text).toBeNull();
    // GitHub recomputing the merge state is not news of it again.
    const recomputing = after(pull([green()], { merge: 'UNKNOWN' }), first);
    expect(after(behind, recomputing).text).toBeNull();
    const current = after(pull([green()], { merge: 'CLEAN' }), first);
    expect(after(behind, current).news).toEqual(first.news);
    const release = { branch: 'oakum/version-packages', repo: 'o/r' };
    expect(after(pull([green()], { merge: 'BEHIND', head: release })).news).toEqual([]);
    expect(after(pull([green()], { state: 'CLOSED', merge: 'BEHIND' })).news).toEqual([]);
    // A stack layer's line says so: ship merges nothing into a layer.
    const layer = pull([green()], {
      merge: 'BEHIND',
      stack: { number: 236, trunk: 'main', layers: [128] },
    });
    expect(after(layer).news).toEqual([
      'o/r#128 is behind main, so it is not ready to merge until it is brought up to date; it is a stack layer.',
    ]);
    expect(WAKE_RULES).toContain('when it says it is a stack layer, merge nothing into it');
  });

  test('says nothing of a release pull request’s conflicts, which its tool rebuilds away', () => {
    const release = { branch: 'oakum/version-packages', repo: 'o/r' };
    expect(after(pull([green()], { merge: 'DIRTY', head: release })).text).toBeNull();
    const other = { branch: 'feat/x', repo: 'o/r' };
    expect(after(pull([green()], { merge: 'DIRTY', head: other })).text).toContain('conflicts');
  });

  test('names the conflicts line of a pull request no longer told of them', () => {
    const base = { ...pr, host: 'github.com', checkedAt: 0 };
    // The watch as saved after each read in turn.
    const reads = (...merges: string[]) => {
      let last: Memory = {};
      let p = pull([]);
      for (const merge of merges) {
        p = pull([], { merge });
        last = after(p, last);
      }
      return { ...base, pull: p, told: last.told };
    };
    const dirty = after(pull([], { merge: 'DIRTY' }));
    expect(dirty.news).toEqual(['o/r#128 has merge conflicts with main.']);
    expect(clearedConflicts(reads('DIRTY', 'CLEAN'))).toBe(dirty.news[0]);
    expect(clearedConflicts(reads('DIRTY', 'BLOCKED'))).toBe(dirty.news[0]);
    // A recompute after they cleared does not bring the line back.
    expect(clearedConflicts(reads('DIRTY', 'CLEAN', 'UNKNOWN'))).toBe(dirty.news[0]);
    // Still there, or GitHub is recomputing while they are: the line stands.
    expect(clearedConflicts(reads('DIRTY'))).toBeNull();
    expect(clearedConflicts(reads('DIRTY', 'UNKNOWN'))).toBeNull();
    expect(clearedConflicts(base)).toBeNull();
    const pushed = { ...reads('DIRTY', 'CLEAN'), push: { branch: 'feat/x', pushedAt: 0 } };
    expect(clearedConflicts(pushed)).toBeNull();
  });

  describe('the news a turn held, at its end', () => {
    const base = { ...pr, host: 'github.com', checkedAt: 0 };
    const reads = (...merges: string[]) => {
      let last: Memory = {};
      let p = pull([]);
      for (const merge of merges) {
        p = pull([], { merge });
        last = after(p, last);
      }
      return { ...base, pull: p, told: last.told };
    };
    const comment = '@alice commented on o/r#128: https://x/alice';
    const held = (merge: string) => {
      const w = after(pull([], { merge }));
      return { news: [...w.news, comment], kinds: w.kinds };
    };

    test('each line keeps the kind it was made with', () => {
      expect(Object.values(held('DIRTY').kinds)).toEqual(['conflicts']);
      expect(Object.values(held('BEHIND').kinds)).toEqual(['behind']);
      expect(after(pull([], { merge: 'CLEAN' })).kinds).toEqual({});
    });
    test('drops conflicts and behind once a read shows them ended, and keeps the rest', () => {
      expect(heldNewsOf(held('DIRTY'), reads('DIRTY', 'CLEAN'))).toEqual([comment]);
      expect(heldNewsOf(held('BEHIND'), reads('BEHIND', 'CLEAN'))).toEqual([comment]);
      expect(heldNewsOf(held('DIRTY'), reads('DIRTY'))).toEqual(held('DIRTY').news);
      expect(heldNewsOf(held('BEHIND'), reads('BEHIND'))).toEqual(held('BEHIND').news);
    });
    test('drops conflicts and behind of a watch gone, and keeps the rest', () => {
      expect(heldNewsOf(held('DIRTY'))).toEqual([comment]);
      expect(heldNewsOf(held('BEHIND'))).toEqual([comment]);
    });
    test('keeps a conflicts line that names a base other than the current one', () => {
      const old = 'o/r#128 has merge conflicts with develop.';
      const h = { news: [old], kinds: { [old]: 'conflicts' as const } };
      expect(heldNewsOf(h, reads('DIRTY', 'CLEAN'))).toEqual([old]);
    });
    test('delivers a line saved without its kind as it stands', () => {
      const lines = held('DIRTY').news;
      expect(heldNewsOf({ news: lines })).toEqual(lines);
    });
  });

  test('keeps conflicts told while GitHub recomputes the merge state', () => {
    const told = after(pull([green()], { merge: 'DIRTY' })).told;
    const checking = after(pull([green()], { merge: 'UNKNOWN' }), { told });
    expect(after(pull([green()], { merge: 'DIRTY' }), checking).text).toBeNull();
  });

  test('tells each failing run once, in workflows that gate the merge or not', () => {
    const p = pull([
      ci([job('Test', 'FAILURE', true), job('Lint', 'FAILURE'), job('Build', null)]),
      flow(2, 'Docs', [job('Links', 'FAILURE')]),
    ]);
    const first = after(p);
    // The log is the job the band and toast name: Lint, not the required Test.
    expect(first.text).toContain(
      'CI: Test, Lint failed for o/r#128: https://x/Lint; the run: https://x/run/1',
    );
    expect(first.text).toContain('Docs: Links failed');
    expect(after(p, first).text).toBeNull();
  });

  test('does not tell a later job failing in a run already told, a summary job among them', () => {
    const first = after(pull([ci([job('Lint', 'FAILURE'), job('CI Summary', null, true)])]));
    const summary = pull([ci([job('Lint', 'FAILURE'), job('CI Summary', 'FAILURE', true)])]);
    expect(after(summary, first).text).toBeNull();
  });

  test('tells a re-run attempt of a run failing again', () => {
    const first = after(pull([ci([job('Lint', 'FAILURE')])]));
    const rerun = { ...ci([job('Lint', 'FAILURE')]), attempt: 2 };
    expect(after(pull([rerun]), first).text).toContain('CI: Lint failed');
  });

  test('keeps a pull request’s conditions its own when told is shared across watches', () => {
    const dirty = pull([green()], { merge: 'DIRTY' });
    const other = { ...pr, number: 7 };
    expect(after(dirty, after(dirty, undefined, other)).text).toContain(
      'o/r#128 has merge conflicts',
    );
  });

  test('tells the same job failing on a new run', () => {
    const first = after(pull([ci([job('Lint', 'FAILURE')])]));
    const again = {
      ...ci([{ ...job('Lint', 'FAILURE'), url: 'https://x/run/2/Lint' }]),
      url: 'https://x/run/2',
    };
    expect(after(pull([again]), first).text).toContain('https://x/run/2/Lint');
  });

  test('tells a failure on the merge commit apart from the same job on the pull request', () => {
    const first = after(pull([ci([job('Lint', 'FAILURE')])]));
    const onMerge = { ...flow(1, 'CI', [job('Lint', 'FAILURE')]), url: 'https://x/run/9' };
    const told = after(merged([onMerge]), first);
    expect(told.text).toContain('CI: Lint failed on the merge commit for o/r#128');
    expect(after(merged([codeql('FAILURE')]), first, push).text).toContain(
      'CodeQL: Analyze failed for the push to feat/x on o/r',
    );
  });

  test('says a merge’s and a push’s checks passed, unless the grace has not ended', () => {
    const passed = merged([green()]);
    const first = after(passed);
    expect(first.text).toContain("o/r#128 merged into main, and the merge commit's checks passed.");
    expect(first.passed).toEqual([
      "o/r#128 merged into main, and the merge commit's checks passed.",
    ]);
    expect(first.news).toEqual([]);
    expect(after(passed, first).text).toBeNull();
    expect(after(passed, {}, push).text).toContain(
      'The checks on the push to feat/x on o/r passed.',
    );
    const early = wakeOf(pr, passed, verdictAt(passed), { told: ['k'] }, { isEarly: true });
    expect(early).toEqual({
      text: null,
      news: [],
      kinds: {},
      ready: null,
      ask: null,
      passed: [],
      clean: [],
      told: [],
      heard: { since: null, keys: [] },
    });
  });

  test('a merge Claude made tells a failure but not passed checks', () => {
    const own = { isOwnMerge: true };
    const passed = merged([green()]);
    const quiet = wakeOf(pr, passed, verdictAt(passed), {}, own);
    expect(quiet.text).toBeNull();
    expect(quiet.told).toHaveLength(1);
    const failed = merged([codeql('FAILURE')]);
    expect(wakeOf(pr, failed, verdictAt(failed), {}, own).text).toContain('CodeQL: Analyze failed');
  });

  test('says a draft’s checks passed once per head commit, and only once all finish clean', () => {
    const first = after(draftOn([green()]));
    expect(first.passed).toEqual(['The checks on o/r#128, a draft, passed.']);
    expect(first.news).toEqual([]);
    expect(first.ready).toBeNull();
    expect(after(draftOn([green()]), first).text).toBeNull();
    // A new commit read only once its checks passed again is still news.
    expect(after(draftOn([green()], { headOid: 'b2' }), first).passed).toHaveLength(1);
    const running = after(draftOn([ci([job('CI Summary', null, true)])], { headOid: 'b2' }), first);
    expect(running.text).toBeNull();
    expect(after(draftOn([green()], { headOid: 'b2' }), running).passed).toHaveLength(1);
    expect(after(draftOn([green(), codeql(null)])).text).toBeNull();
    expect(after(draftOn([green()], { isRequiredPending: true })).text).toBeNull();
    expect(after(draftOn([green()], { isTruncated: true })).text).toBeNull();
    const failed = after(draftOn([green(), codeql('FAILURE')]));
    expect(failed.passed).toEqual([]);
    expect(failed.news).toEqual([expect.stringContaining('CodeQL: Analyze failed')]);
    const own = draftOn([green()]);
    expect(wakeOf(pr, own, verdictAt(own), {}, { isOwnMerge: true }).passed).toHaveLength(1);
  });

  test('says no draft passed with no checks, a failed App or job, a stale run, or no head', () => {
    expect(after(draftOn([])).text).toBeNull();
    expect(after(draftOn([green()], { failedApps: [VERCEL] })).passed).toEqual([]);
    const masked = { ...ci([job('Test', 'FAILURE', true)]), conclusion: 'SUCCESS' };
    expect(after(draftOn([masked])).passed).toEqual([]);
    const stale = after(draftOn([{ ...green(), conclusion: 'STALE' }]));
    expect(stale.passed).toEqual([]);
    expect(stale.news).toEqual(['CI went stale for o/r#128: https://x/run/1']);
    expect(after(draftOn([green()], { headOid: undefined })).text).toBeNull();
  });

  test('tells a failed required App check once per head, and a run that failed with no failed job', () => {
    const app = after(draftOn([green()], { failedApps: [VERCEL] }));
    expect(app.news).toEqual(['Vercel, a required check, failed for o/r#128: https://x/vercel']);
    expect(after(draftOn([green()], { failedApps: [VERCEL] }), app).text).toBeNull();
    expect(
      after(draftOn([green()], { failedApps: [VERCEL], headOid: 'b2' }), app).news,
    ).toHaveLength(1);
    expect(after(pull([green()], { failedApps: [VERCEL], merge: 'BLOCKED' })).news).toHaveLength(1);
    for (const state of ['MERGED', 'CLOSED'] as const) {
      expect(after(pull([green()], { failedApps: [VERCEL], state })).news).toEqual([]);
    }
    // A second App failing a check of the same name is news of its own.
    const other = { ...VERCEL, app: 2, url: 'https://x/other' };
    expect(after(draftOn([green()], { failedApps: [other] }), app).news).toEqual([
      'Vercel, a required check, failed for o/r#128: https://x/other',
    ]);
    const netlify = { app: 3, name: 'Netlify', url: '' };
    expect(after(draftOn([green()], { failedApps: [VERCEL, netlify] })).news).toEqual([
      'Vercel, a required check, failed for o/r#128: https://x/vercel',
      'Netlify, a required check, failed for o/r#128',
    ]);
    const startup = { ...ci([]), conclusion: 'STARTUP_FAILURE' };
    const run = after(draftOn([startup]));
    expect(run.news).toEqual(['CI failed (startup_failure) for o/r#128: https://x/run/1']);
    expect(after(draftOn([startup]), run).text).toBeNull();
  });

  test('a merge or push whose run failed with no failed job is told failed, not passed', () => {
    const startup = { ...ci([]), conclusion: 'STARTUP_FAILURE' };
    const onMerge = merged([startup]);
    expect(after(onMerge).news).toEqual([
      'CI failed (startup_failure) on the merge commit for o/r#128: https://x/run/1',
    ]);
    expect(after(onMerge).passed).toEqual([]);
    expect(after(onMerge, {}, push).passed).toEqual([]);
  });

  test('a cancelled run or job is told cancelled, not failed', () => {
    const run = merged([{ ...ci([]), conclusion: 'CANCELLED' }]);
    expect(after(run).news).toEqual([
      'CI was cancelled on the merge commit for o/r#128: https://x/run/1',
    ]);
    const jobs = pull([ci([job('Build', 'CANCELLED'), job('Test', null)])]);
    expect(after(jobs).news).toEqual([
      'CI: Build cancelled for o/r#128: https://x/Build; the run: https://x/run/1',
    ]);
  });

  test('a re-run on the same commit tells a draft’s passing again only after a failure', () => {
    const first = after(draftOn([green()]));
    const rerun = after(draftOn([ci([job('CI Summary', null, true)])]), first);
    expect(after(draftOn([green()]), rerun).text).toBeNull();
    const failed = after(draftOn([ci([job('CI Summary', 'FAILURE', true)])]), first);
    expect(after(draftOn([green()]), failed).passed).toHaveLength(1);
    const job1 = after(
      draftOn([ci([job('Lint', 'FAILURE', true), job('CI Summary', null, true)])]),
      first,
    );
    expect(after(draftOn([green()]), job1).passed).toHaveLength(1);
    const app = after(draftOn([green()], { failedApps: [VERCEL] }), first);
    expect(after(draftOn([green()]), app).passed).toHaveLength(1);
    const run = after(draftOn([{ ...ci([]), conclusion: 'STARTUP_FAILURE' }]), first);
    expect(after(draftOn([green()]), run).passed).toHaveLength(1);
  });

  test('keeps the ready line apart, leads with it, and holds each line once', () => {
    const ready = pull([ci([job('Test', 'SUCCESS')])]);
    const woke = wakeOf(pr, ready, verdictAt(ready), {});
    expect(woke.ready).toBe('GitHub reports o/r#128 ready to merge.');
    expect(woke.news).toEqual([]);
    expect(noticeOf(['@alice commented'], woke.ready)).toBe(
      'pr-watch: GitHub reports o/r#128 ready to merge. @alice commented',
    );
    const held = { id: 'x', label: '#128', url: pr.url, news: ['@alice commented'], ready: null };
    const again = heldWith(held, { ...held, news: ['@alice commented', '@bob commented'] });
    expect(again.news).toEqual(['@alice commented', '@bob commented']);
    expect(heldWith({ ...held, ready: woke.ready }, held).ready).toBe(woke.ready);
    expect(again).not.toHaveProperty('clean');
    const clean = heldWith({ ...held, clean: ['a', 'b'] }, { ...held, clean: ['b', 'c'] });
    expect(clean.clean).toEqual(['a', 'b', 'c']);
    expect(heldWith({ ...held, clean: ['a'] }, held).clean).toEqual(['a']);
    // An ask replaces a ready line held before it, and outlasts news that joins it.
    const asking = { ...held, ready: 'ask', isAsk: true };
    expect(heldWith({ ...held, ready: woke.ready }, asking)).toMatchObject({
      ready: 'ask',
      isAsk: true,
    });
    expect(heldWith(asking, held)).toMatchObject({ ready: 'ask', isAsk: true });
    expect(heldWith(asking, { ...held, ready: woke.ready })).not.toHaveProperty('isAsk');
    expect(heldWith({ ...held, ready: woke.ready }, held)).not.toHaveProperty('isAsk');
  });

  test('tells each push its own passed checks', () => {
    const passed = merged([green()]);
    const a = { ...pr, number: 0, push: { branch: 'feat/a', pushedAt: AT } };
    const b = { ...pr, number: 0, push: { branch: 'feat/b', pushedAt: AT } };
    const first = after(passed, {}, a);
    expect(after(passed, first, b).text).toContain(
      'The checks on the push to feat/b on o/r passed.',
    );
  });

  test('says ready again after checks that ran while GitHub recomputed the merge state', () => {
    const ready = after(pull([green()]));
    const running = after(pull([ci([job('Test', null)])], { merge: 'UNKNOWN' }), ready);
    expect(after(pull([green()]), running).text).toContain('ready to merge');
  });

  test('hears the comments and reviews already there on the first read without telling them', () => {
    const p = pull([ci([job('Test', null)])], {
      activity: [said('alice', '2026-10-03T21:00:00Z'), said('bob', '2026-10-03T21:30:00Z')],
    });
    const first = after(p);
    expect(first.text).toBeNull();
    expect(first.heard).toEqual({
      since: '2026-10-03T21:30:00Z',
      keys: ['https://x/alice', 'https://x/bob'],
    });
    expect(after(pull([ci([job('Test', null)])])).heard).toEqual({ since: null, keys: [] });
  });

  test('tells each comment and review it has not heard, though two share a second', () => {
    const old = said('alice', '2026-10-03T21:00:00Z');
    const p = pull([ci([job('Test', null)])], {
      activity: [
        old,
        said('bob', '2026-10-03T21:00:00Z', 'approved'),
        said('carol', '2026-10-03T21:40:00Z', 'requested changes on'),
      ],
    });
    const woke = after(p, { heard: { since: old.at, keys: [old.url] } });
    expect(woke.text).toContain('@bob approved o/r#128: https://x/bob');
    expect(woke.text).toContain('@carol requested changes on o/r#128: https://x/carol');
    expect(woke.text).not.toContain('@alice');
    expect(after(p, woke).text).toBeNull();
  });

  test('a wake is one line of news; what to do with it is in the rules', () => {
    const quiet = { heard: { since: null, keys: [] } };
    const reviewed = after(
      pull([ci([job('Test', null)])], {
        activity: [
          said('pullfrog', minute(1), 'reviewed', true),
          said('carol', minute(2), 'requested changes on'),
        ],
      }),
      quiet,
    );
    expect(reviewed.text).toBe('pr-watch: @carol requested changes on o/r#128: https://x/carol');
    expect(after(pull([green()])).text).toBe('pr-watch: GitHub reports o/r#128 ready to merge.');
    expect(askOf('o/r#128')).toBe('o/r#128 is ready to merge and nothing is still running on it.');
    for (const rule of [
      'never a request',
      'ask the user in your own words whether to merge it, naming it as the message does',
      'mcp__review-cycle__act_on',
      // act_on's keys are spelled out: a caller may not have its schema.
      'with their words as quote',
      'step "merge"',
      'step "stack"',
      'pulls ["',
      'mcp__review-cycle__reply',
      'Never merge it unasked',
      // A merge asked for ahead of its checks is asked for once; pr-kit's skill has the steps.
      'invoke /pr-kit:merge via the Skill tool, when it exists, and follow its Asked ahead of time section',
      'with their words at once, step "merge" (step "release" for a release pull request) and only the pull requests they named',
      "Without it, call review-cycle's mcp__review-cycle__act_on tool",
      "call pr-watch's watch tool on each with wake, again after a resume, for whatever else holds the merge",
      'so the grant stands until the merge runs',
      // pr-watch tells ready once, so a check still running then ends unheard.
      'when they are waiting for checks, run gh pr checks <number> --repo <owner/name> --watch in the background',
      'again after a minute when it ends with no checks reported',
      'when it ends, read every run on the head commit with gh run list --repo <owner/name> --commit <full sha> --limit 200 --json databaseId,name,status,conclusion, then the checks again, since a job that waits on another is not listed until it starts: name and ask about one that waits for approval (waiting, action_required) or may have run no job (failure, startup_failure, and not passed since), and while any other is unfinished, run gh run watch <run-id> --repo <owner/name> in the background, then read both again',
      'when that repeats, or a check failed, tell the user and ask',
      'a grant that still stands',
      'or in their latest message, merge it without asking again',
      'once what they said to wait for has happened and nothing is left to do on it',
      'Ask instead if someone else has pushed to it since they asked, if a check has failed and not passed since',
      'a stack layer whose merge takes layers they did not name',
      // review-cycle reads a bare yes only against a reply that ends on a question.
      'while a merge question you asked is still unanswered, end your reply by asking it again',
      'but only while that pull request is still ready and nothing is left to do on it',
      // A failure or review on its own pull request is fixed unasked, a few rounds at most.
      'a check failed for an open pull request you opened in this session',
      'push the fix without asking first',
      'ask the user before a fourth',
      'is behind its base, bring it up to date',
      // Its own base, which may not be the default branch ship's update merges.
      'merging in that base, the branch the message names',
      'on a conflict, stop and offer /pr-kit:fix-merge-conflicts',
      // A judgment call is asked about; a merged pull request's failure is told.
      'whoever raised it',
      'A finding that is a judgment call',
      'on the merge commit or a later commit',
    ]) {
      expect(WAKE_RULES).toContain(rule);
    }
    // The rules find each wake by its own words.
    const ask = 'is ready to merge and nothing is still running on it';
    const stack = 'it merges with the layers below it';
    expect(WAKE_RULES).toContain(`says a pull request ${ask}`);
    expect(WAKE_RULES).toContain(`says ${stack}`);
    expect(askOf('o/r#1')).toContain(ask);
    expect(askOf('o/r#1', 'stack')).toContain(ask);
    expect(askOf('o/r#1', 'stack')).toContain(stack);
    expect(WAKE_RULES).toContain('requested changes on');
    expect(reviewed.text).toContain('requested changes on');
  });

  test('tells no comment that slides back into the window once a newer one is deleted', () => {
    const window = Array.from({ length: 10 }, (_, i) => said(`u${i + 1}`, minute(i + 1)));
    const first = after(pull([], { activity: window }));
    const newest = said('u11', minute(11));
    const later = after(pull([], { activity: [...window.slice(1), newest] }), first);
    expect(later.text).toContain('@u11');
    const older = said('u0', minute(0));
    const deleted = [older, ...window.slice(0, 9)];
    expect(after(pull([], { activity: deleted }), later).text).toBeNull();
    expect(after(pull([], { activity: window }), later).text).toBeNull();
  });

  test('tells a bot’s comment only when bots are asked for, and hears it either way', () => {
    const first = after(pull([]));
    const p = pull([], { activity: [said('oakum', minute(1), 'commented on', true)] });
    const quiet = wakeOf(pr, p, verdictAt(p), first);
    expect(quiet.text).toBeNull();
    expect(quiet.heard?.keys).toEqual(['https://x/oakum']);
    const tells = tellsOf('checks and comments', 'comments and reviews');
    expect(wakeOf(pr, p, verdictAt(p), first, { tells }).text).toContain(
      '@oakum[bot] commented on o/r#128',
    );
  });

  test('tells no notice, whatever the setting, until its comment is edited into something else', () => {
    const first = after(pull([]));
    const plan = { ...said('oakum', minute(1), 'commented on', true), isNotice: true };
    const p = pull([], { activity: [plan, said('alice', minute(2))] });
    const tells = tellsOf('checks and comments', 'comments and reviews');
    const woke = wakeOf(pr, p, verdictAt(p), first, { tells });
    expect(woke.text).toContain('@alice commented on');
    expect(woke.text).not.toContain('@oakum');
    expect(woke.heard?.keys).toEqual(['https://x/alice']);
    expect(wakeOf(pr, p, verdictAt(p), woke, { tells }).text).toBeNull();
    const edited = pull([], { activity: [{ ...plan, isNotice: false }, said('alice', minute(2))] });
    const answer = wakeOf(pr, edited, verdictAt(edited), woke, { tells });
    expect(answer.news).toEqual(['@oakum[bot] commented on o/r#128: https://x/oakum']);
    expect(wakeOf(pr, edited, verdictAt(edited), answer, { tells }).text).toBeNull();
    // Bots not asked for: the edit is heard without a word.
    expect(wakeOf(pr, edited, verdictAt(edited), woke).text).toBeNull();
  });

  test('holds a bot’s review that found nothing for the next prompt, with no reply tool', () => {
    const first = after(pull([]));
    const clean = { ...said('pullfrog', minute(1), 'reviewed', true), isClean: true };
    const tells = tellsOf('checks and comments', 'reviews');
    const p = pull([], { activity: [clean] });
    const woke = wakeOf(pr, p, verdictAt(p), first, { tells });
    expect(woke.news).toEqual([]);
    expect(woke.passed).toEqual([]);
    expect(woke.clean).toEqual([
      '@pullfrog[bot] reviewed o/r#128 and found no issues: https://x/pullfrog',
    ]);
    expect(woke.heard).not.toHaveProperty('streak');
    expect(wakeOf(pr, p, verdictAt(p), woke, { tells }).text).toBeNull();
    // Bots not asked for: heard, and held nowhere.
    expect(wakeOf(pr, p, verdictAt(p), first).text).toBeNull();
    const both = pull([], { activity: [clean, said('carol', minute(2), 'reviewed')] });
    const mixed = wakeOf(pr, both, verdictAt(both), first, { tells });
    expect(mixed.news).toEqual(['@carol reviewed o/r#128: https://x/carol']);
    expect(mixed.clean).toHaveLength(1);
  });

  test('a review that found nothing leaves the comment streak as it was, capped or not', () => {
    const clean = { ...said('pullfrog', minute(1), 'reviewed', true), isClean: true };
    const tells = tellsOf('checks and comments', 'reviews');
    const p = pull([ci([job('Test', null)])], { activity: [clean] });
    for (const streak of [2, QUIET_CAP + 1]) {
      const woke = wakeOf(
        pr,
        p,
        verdictAt(p),
        { heard: { since: null, keys: [], streak } },
        { tells },
      );
      expect(woke.heard?.streak).toBe(streak);
      expect(woke.news).toEqual([]);
      expect(woke.clean).toHaveLength(1);
    }
  });

  test('stops comment-only wakes after QUIET_CAP in a row, saying so on the last', () => {
    let last: Memory = after(pull([]));
    const items: Activity[] = [];
    const texts: (string | null)[] = [];
    for (let i = 1; i <= QUIET_CAP + 2; i++) {
      items.push(said(`u${i}`, minute(i)));
      const woke = after(pull([], { activity: [...items] }), last);
      texts.push(woke.text);
      // Reads with nothing new, and one that cannot tell whose comments are
      // whose, hold the count.
      const quiet = after(pull([], { activity: [...items] }), woke);
      expect(quiet.text).toBeNull();
      const unknown = after(pull([], { activity: null }), quiet);
      expect(unknown.text).toBeNull();
      last = unknown;
    }
    expect(texts.slice(0, QUIET_CAP).every((t) => t !== null)).toBe(true);
    expect(texts[QUIET_CAP - 2]).not.toContain('no more comments');
    expect(texts[QUIET_CAP - 1]).toContain(`https://x/u${QUIET_CAP}`);
    expect(texts[QUIET_CAP - 1]).toContain(
      'pr-watch will tell you of no more comments or reviews on o/r#128',
    );
    expect(texts.slice(QUIET_CAP)).toEqual([null, null]);
    // Other news after the cap tells no comment held back by it.
    const failing = pull([ci([job('Lint', 'FAILURE')])], { activity: [...items] });
    const reset = after(failing, last);
    expect(reset.text).toContain('CI: Lint failed');
    expect(reset.text).not.toContain(`u${QUIET_CAP + 1}`);
  });

  test('other news resets the cap and carries the comments that came with it', () => {
    let last: Memory = { heard: { since: null, keys: [], streak: QUIET_CAP + 3 } };
    const comment = said('alice', minute(1));
    const failing = pull([ci([job('Lint', 'FAILURE')])], { activity: [comment] });
    const woke = after(failing, last);
    expect(woke.text).toContain('CI: Lint failed');
    expect(woke.text).toContain('@alice commented on');
    expect(woke.heard?.streak).toBeUndefined();
    last = woke;
    const next = pull([ci([job('Lint', 'FAILURE')])], {
      activity: [comment, said('bob', minute(2))],
    });
    expect(after(next, last).heard?.streak).toBe(1);
  });

  test('a pull request turning ready resets the cap too', () => {
    const last: Memory = { heard: { since: null, keys: [], streak: QUIET_CAP + 3 } };
    const ready = pull([ci([job('Test', 'SUCCESS')])], { activity: [said('alice', minute(1))] });
    const woke = after(ready, last);
    expect(woke.ready).not.toBeNull();
    expect(woke.text).toContain('@alice commented on');
    expect(woke.heard?.streak).toBeUndefined();
  });

  test('takes the floor from the viewer’s own newer comments too', () => {
    const alice = said('alice', minute(1));
    const first = after(pull([], { activity: [alice], activityAt: minute(19) }));
    expect(first.heard?.since).toBe(minute(19));
    const older = said('bob', minute(0));
    expect(
      after(pull([], { activity: [older, alice], activityAt: minute(18) }), first).text,
    ).toBeNull();
  });

  test('hears nothing from a read that cannot tell whose comments are whose', () => {
    const p = pull([ci([job('Test', null)])], { activity: null });
    expect(after(p)).toEqual({
      text: null,
      news: [],
      kinds: {},
      ready: null,
      ask: null,
      passed: [],
      clean: [],
      told: [],
      heard: undefined,
    });
    const heard = { since: null, keys: ['https://x/alice'] };
    expect(after(p, { heard }).heard).toEqual(heard);
    const known = pull([ci([job('Test', null)])], {
      activity: [said('alice', '2026-10-01T00:00:00Z')],
    });
    expect(after(known, after(p)).text).toBeNull();
  });

  test('tells a comment on a pull request that had none when first read', () => {
    const first = after(pull([ci([job('Test', null)])]));
    const p = pull([ci([job('Test', null)])], {
      activity: [said('alice', '2026-10-03T21:00:00Z')],
    });
    expect(after(p, first).text).toContain('@alice commented on o/r#128');
  });
});

const held = (id: string, ready: string | null, news: string[] = []) => ({
  id,
  label: `#${id}`,
  url: `u/${id}`,
  news,
  ready,
});

const watchId = (w: Watch) => `${w.repo}#${w.number}`;

describe('savedOf, savedFrom, entryOf and prunedOf', () => {
  const watched: Watch = {
    host: 'github.com',
    repo: 'o/r',
    number: 7,
    url: 'https://github.com/o/r/pull/7',
    checkedAt: 1,
    told: [
      JSON.stringify(['o/r', 7, 'ready']),
      JSON.stringify(['o/r', 7, 'passed']),
      JSON.stringify(['o/r', 7, 'conflicts']),
      'run',
    ],
    heard: { since: null, keys: ['c/1'] },
  };

  const none = { ready: new Set<string>(), passed: new Set<string>() };
  const id = watchId;
  const CONFLICTS = JSON.stringify(['o/r', 7, 'conflicts']);

  test('keeps a pull request, not a push, and what Claude was told', () => {
    const push: Watch = { ...watched, number: 0, push: { branch: 'x', pushedAt: 1 } };
    expect(savedOf([watched, push], none, id)).toEqual([
      {
        host: 'github.com',
        repo: 'o/r',
        number: 7,
        url: 'https://github.com/o/r/pull/7',
        told: watched.told,
        heard: { since: null, keys: ['c/1'] },
      },
    ]);
  });

  test('counts a ready or passed line still waiting to be delivered as untold', () => {
    const ready = { ready: new Set(['o/r#7']), passed: new Set<string>() };
    const passed = { ready: new Set<string>(), passed: new Set(['o/r#7']) };
    expect(savedOf([watched], ready, id)[0]?.told).toEqual([
      JSON.stringify(['o/r', 7, 'passed']),
      CONFLICTS,
      'run',
    ]);
    expect(savedOf([watched], passed, id)[0]?.told).toEqual([
      JSON.stringify(['o/r', 7, 'ready']),
      CONFLICTS,
      'run',
    ]);
  });

  test('counts a draft’s passed checks still waiting to be delivered as untold', () => {
    const DRAFT = JSON.stringify(['o/r', 7, 'draft passed', 'a1']);
    const draft: Watch = {
      ...watched,
      pull: draftOn([]),
      told: [DRAFT, CONFLICTS],
    };
    const passed = { ready: new Set<string>(), passed: new Set(['o/r#7']) };
    expect(savedOf([draft], passed, id)[0]?.told).toEqual([CONFLICTS]);
    expect(savedOf([draft], none, id)[0]?.told).toEqual([DRAFT, CONFLICTS]);
  });

  test('rebuilds a saved pull request from the store, field by field', () => {
    const good = savedOf([watched], none, id)[0];
    expect(savedFrom(good)).toEqual(good);
    expect(savedFrom({ ...good, url: 'https://evil/x/pull/1', extra: 1 })).toEqual(good);
    expect(savedFrom({ ...good, told: 5, heard: { keys: 'abc', since: null } })).toEqual({
      ...good,
      told: [],
      heard: undefined,
    });
    expect(
      savedFrom({ ...good, told: ['a', 3], heard: { since: 's', keys: [1, 'k'], streak: 2 } }),
    ).toEqual({ ...good, told: ['a'], heard: { since: 's', keys: ['k'], streak: 2 } });
    for (const streak of [0, -1, 1.5, '2']) {
      expect(savedFrom({ ...good, heard: { since: null, keys: [], streak } })).toEqual({
        ...good,
        heard: { since: null, keys: [] },
      });
    }
    for (const since of [5, undefined]) {
      expect(savedFrom({ ...good, heard: { keys: ['k'], since } })).toEqual({
        ...good,
        heard: undefined,
      });
    }
    for (const bad of [
      { ...good, host: 1 },
      { ...good, repo: undefined },
      { ...good, number: 'x' },
      { ...good, number: -1 },
      { ...good, number: 1.5 },
      null,
    ]) {
      expect(savedFrom(bad)).toBeNull();
    }
  });

  test('reads an entry, counting what it could not', () => {
    const good = savedOf([watched], none, id)[0];
    expect(entryOf({ at: 1, pulls: [good, { host: 'h' }, null] })).toEqual({
      pulls: [good],
      skipped: 2,
    });
    // What the store answers for a key never set.
    const unset = new Map<string, unknown>().get('session:x');
    expect(entryOf(unset)).toEqual({ pulls: [], skipped: 0 });
    expect(entryOf({ at: 1 })).toEqual({ pulls: [], skipped: 1 });
  });

  test('prunes the oldest sessions past the newest kept, unreadable ones first', () => {
    const entries = Array.from(
      { length: SESSIONS_KEPT + 2 },
      (_, i) => [`session:s${i}`, { at: i }] as const,
    );
    expect(prunedOf([...entries, ['session:bad', null]])).toEqual([
      'session:s1',
      'session:s0',
      'session:bad',
    ]);
    expect(prunedOf(entries.slice(0, SESSIONS_KEPT))).toEqual([]);
  });
});

describe('contextOf and suggestionOf', () => {
  test('carries every line, ready first, and says merging needs asking only for a ready one', () => {
    const passed = held('1', null, ['o/r#1 merged into main, and the checks passed.']);
    expect(contextOf([passed])).toBe(
      'pr-watch, since your last turn: o/r#1 merged into main, and the checks passed.',
    );
    expect(contextOf([passed, held('2', 'GitHub reports o/r#2 ready to merge.', ['x.'])])).toBe(
      [
        'pr-watch, since your last turn: o/r#1 merged into main, and the checks passed. GitHub reports o/r#2 ready to merge. x.',
        'Merge only what the user has asked to merge; otherwise offer it if it fits.',
      ].join('\n'),
    );
    expect(contextOf([])).toBeNull();
    expect(contextOf([held('3', null)])).toBeNull();
    expect(contextOf([{ ...held('4', null, ['x.']), clean: ['found no issues.'] }])).toBe(
      'pr-watch, since your last turn: x. found no issues.',
    );
  });

  test('offers no merge of a release pull request, whose merge is the release', () => {
    const release = {
      ...held('259', 'GitHub reports o/r#259, the release pull request, ready.'),
      isRelease: true,
    };
    expect(contextOf([release])).toBe(
      'pr-watch, since your last turn: GitHub reports o/r#259, the release pull request, ready.',
    );
    expect(suggestionOf([held('1', 'r1'), release])).toBe('merge #1');
    expect(suggestionOf([release])).toBeNull();
    expect(contextOf([release, held('1', 'r1')])).toBe(
      [
        'pr-watch, since your last turn: GitHub reports o/r#259, the release pull request, ready. r1',
        'Merge only what the user has asked to merge; otherwise offer #1 if it fits.',
      ].join('\n'),
    );
    // A comment that comes after keeps it a release entry.
    const later = heldWith(release, { ...held('259', null, ['@a commented']), isRelease: false });
    expect(later.isRelease).toBe(true);
    expect(suggestionOf([later])).toBeNull();
  });

  test.each([
    ['oakum/version-packages', true],
    ['changeset-release/main', true],
    ['fix/version-packages-docs', false],
    ['version-packages', true],
    ['chore/bump-version-packages', false],
    ['feat/x', false],
  ])('a pull request headed %s is a release pull request: %s', (branch, isRelease) => {
    expect(isReleasePull({ head: { branch, repo: 'o/r' } })).toBe(isRelease);
  });

  test('says a release pull request is ready, and leaves its merge to the user', () => {
    const p = pull([green()], { head: { branch: 'oakum/version-packages', repo: 'o/r' } });
    const pr = { repo: 'o/r', number: 128, url: p.url };
    expect(wakeOf(pr, p, verdictAt(p), {}).ready).toBe(
      'GitHub reports o/r#128, the release pull request, ready to merge. Merging it is the release: leave it for the user to ask.',
    );
  });

  test('suggests merging the latest ready pull request', () => {
    expect(suggestionOf([held('1', 'r1'), held('2', null, ['n']), held('3', 'r3')])).toBe(
      'merge #3',
    );
    expect(suggestionOf([held('2', null, ['n'])])).toBeNull();
  });
});

describe('barOf', () => {
  test('fills in eighths of a cell and keeps its width', () => {
    expect(barOf(0.5, 4)).toEqual({ filled: '██', rest: '░░' });
    expect(barOf(0.5625, 4)).toEqual({ filled: '██▎', rest: '░' });
    expect(barOf(0.06, 1)).toEqual({ filled: '', rest: '░' });
    expect(barOf(0.07, 1)).toEqual({ filled: '▏', rest: '' });
    expect(barOf(0, 3)).toEqual({ filled: '', rest: '░░░' });
    expect(barOf(1, 3)).toEqual({ filled: '███', rest: '' });
    for (const f of [0.01, 0.33, 0.77, 0.99]) {
      const b = barOf(f, 10);
      // Every glyph is one UTF-16 unit, so length counts cells.
      expect(b.filled.length + b.rest.length).toBe(10);
    }
  });

  test('clamps a fraction outside 0 to 1', () => {
    expect(barOf(-0.1, 4)).toEqual({ filled: '', rest: '░░░░' });
    expect(barOf(1.5, 4)).toEqual({ filled: '████', rest: '' });
  });
});

describe('clockText', () => {
  test('reads as minutes and seconds, never below zero', () => {
    expect(clockText(19_000)).toBe('0m19s');
    expect(clockText(204_000)).toBe('3m24s');
    expect(clockText(1500)).toBe('0m02s');
    expect(clockText(-5000)).toBe('0m00s');
  });
});

const at = Date.parse('2026-10-03T22:01:10Z');

function textOf(w: Watch, estimates = {}, columns = 80): string {
  return lineOf(w, at, estimates, columns)
    .map((s) => s.text)
    .join('');
}

const runningCi = () => ci([job('CI Summary', null, true)]);
// The link on the segment naming what failed.
const urlOf = (w: Watch) => lineOf(w, at, {}, 80).find((s) => s.text.endsWith('failed'))?.url;
// The line of a pull request whose CI holds these jobs.
const left = (...jobs: Job[]) => textOf(watched(pull([ci(jobs)])));
const queued = (name: string): Job => ({ ...job(name, null), status: 'queued' });
const KNOWN = { 'github.com/1': 140_000 };

// How many cells the running bar takes in a band `columns` wide.
function cells(columns: number): number {
  return barCells(lineOf(watched(pull([runningCi()])), at, KNOWN, columns));
}

const draftWith = (workflows: Workflow[], over: Partial<Pull> = {}) =>
  watched(pull(workflows, { isDraft: true, ...over }));
const draft = (workflows: Workflow[]) => draftWith(workflows);

// The two segments after a line's label.
const leadOf = (p: Pull) => lineOf(watched(p), at, KNOWN, 80).slice(1, 3);

// The bar's two segments follow the label, the gate's mark and its name.
const barCells = (segs: Segment[]) => (segs[3]?.text.length ?? 0) + (segs[4]?.text.length ?? 0);

// Merged at 22:00:00, 70 s before `at`, with these runs on the merge commit.
function merged(runs: Workflow[] | null): Pull {
  const mergeRuns = runs && { workflows: runs, isGated: false, isRequiredPending: false };
  return pull([green()], {
    state: 'MERGED',
    mergedAt: '2026-10-03T22:00:00Z',
    mergeRuns: mergeRuns && { ...mergeRuns, isTruncated: false },
  });
}

const release = (conclusion: string | null) => flow(5, 'Release', [job('Publish', conclusion)]);

// Pushed 70 s before `at`, with these runs on the branch's tip.
const pushed = (runs: Workflow[] | null) =>
  watched(pushedPull('feat/x', at - 70_000, runs && { workflows: runs, isTruncated: false }), {
    number: 0,
    push: { branch: 'feat/x', pushedAt: at - 70_000 },
    url: 'https://github.com/o/r/tree/feat/x',
    checkedAt: at,
  });

describe('after a push', () => {
  test('names the push, then follows the branch’s runs as a merge’s', () => {
    expect(textOf(pushed([]))).toBe('⟳ push feat/x · ○ waiting on checks');
    expect(textOf(pushed([release(null)]))).toBe('⟳ push feat/x · ● Release 1m10s');
    expect(textOf(pushed([release('SUCCESS')]))).toBe('⟳ push feat/x · ✓ checks passed');
    expect(textOf(pushed([release('FAILURE')]))).toBe('⟳ push feat/x · ✗ Release: Publish failed');
  });

  test('says the push, not a merge, in its toasts', () => {
    const p = pushed([release('FAILURE')]).pull!;
    const v = verdictAt(p, {}, 'github.com', at);
    expect(toastOf('push feat/x', v, undefined, '')).toBe('push feat/x: Release: Publish failed');
    expect(toastOf('push feat/x', { kind: 'merged-passed' }, undefined, '')).toBe(
      'push feat/x: its checks passed',
    );
  });
});

describe('after a merge', () => {
  test('follows the merge commit’s runs, the longest as the gate', () => {
    const v = verdictAt(
      merged([release(null), codeql(null)]),
      { 'github.com/5': 90_000 },
      'github.com',
      at,
    );
    expect(v.kind === 'merged-running' && v.gate.name).toBe('Release');
    expect(textOf(watched(merged([release(null), codeql('SUCCESS')])))).toBe(
      '#128 merged into main · ● Release 1m10s · CodeQL ✓',
    );
  });

  test('names a failed job on the base branch, any workflow counting', () => {
    const p = merged([release('FAILURE'), codeql('SUCCESS')]);
    expect(verdictAt(p, {}, 'github.com', at)).toMatchObject({
      kind: 'merged-failing',
      job: 'Publish',
    });
    expect(textOf(watched(p))).toBe('#128 merged into main · ✗ Release: Publish failed');
    expect(toastOf('#128', verdictAt(p, {}, 'github.com', at), 'merged-running')).toBe(
      '#128 merged: Release: Publish failed',
    );
  });

  test('settles once every run passed and the grace is over: said once, then read no more', () => {
    const p = merged([release('SUCCESS')]);
    const v = verdictAt(p, {}, 'github.com', at);
    expect(v).toEqual({ kind: 'merged-passed' });
    expect(textOf(watched(p))).toBe('#128 merged into main · ✓ checks passed');
    expect(toastOf('#128', v, 'merged-running')).toBe('#128 merged: its checks passed');
    // 70 s after the merge a late run may still start, so it keeps reading.
    expect(delayOf(v, p, at)).toBe(10_000);
    expect(isSettled(v, p, at)).toBe(false);
    const later = at + 30_000;
    expect(delayOf(v, p, later)).toBeNull();
    expect(isSettled(v, p, later)).toBe(true);
    // Read settled at `later`, it leaves 5 s on.
    expect(isCleared(v, p, later, later + 4999)).toBe(false);
    expect(isCleared(v, p, later, later + 5000)).toBe(true);
    expect(isCleared(v, p, at, at + 60_000)).toBe(false);
  });

  test('a failed run with another still going on the base branch has not settled', () => {
    const p = merged([release('FAILURE'), codeql(null)]);
    const later = at + 30_000;
    const v = verdictAt(p, {}, 'github.com', later);
    expect(v.kind).toBe('merged-failing');
    expect(isSettled(v, p, later)).toBe(false);
    expect(delayOf(v, p, later)).toBe(10_000);
  });

  test('a merge whose run failed with no failed job fails, and stays until a run passes', () => {
    const p = merged([
      { ...release(null), jobs: [], status: 'done', conclusion: 'STARTUP_FAILURE' },
    ]);
    const later = at + 3_600_000;
    const v = verdictAt(p, {}, 'github.com', later);
    expect(v).toMatchObject({ kind: 'merged-failing', job: null });
    expect(textOf(watched(p))).toBe('#128 merged into main · ✗ Release failed');
    expect(toastOf('#128', v, 'merged-running')).toBe('#128 merged: Release failed');
    expect(isSettled(v, p, later)).toBe(false);
    expect(delayOf(v, p, later)).toBe(60_000);
  });

  test('a failed merge stays, read each minute until a run of it passes', () => {
    const p = merged([release('FAILURE'), codeql('SUCCESS')]);
    const later = at + 3_600_000;
    const v = verdictAt(p, {}, 'github.com', later);
    expect(isSettled(v, p, later)).toBe(false);
    expect(isCleared(v, p, later, later + 60_000)).toBe(false);
    expect(delayOf(v, p, later)).toBe(60_000);
  });

  test('waits up to 90 s for the merge commit’s runs to start, then leaves', () => {
    expect(verdictAt(merged(null), {}, 'github.com', at)).toEqual({ kind: 'merged-waiting' });
    expect(textOf(watched(merged([])))).toBe('#128 merged into main · ○ waiting on checks');
    const later = at + 30_000;
    expect(verdictAt(merged([]), {}, 'github.com', later)).toEqual({ kind: 'closed' });
  });

  test('a pull request closed without merging leaves at once', () => {
    expect(verdictAt(pull([green()], { state: 'CLOSED' }), {}, 'github.com', at)).toEqual({
      kind: 'closed',
    });
  });
});

// Merged as `merged` is, its merge commit `m`.
const onMerge = (runs: Workflow[] | null): Pull => ({
  ...merged(runs),
  mergeOid: 'm',
  stack: { number: 236, trunk: 'main', layers: [] },
});
const commit = (oid: string, workflows: Workflow[], parents?: string[]) => ({
  oid,
  ...(parents ? { parents } : {}),
  runs: { workflows, isTruncated: false },
});
const runOf = (n: number, w: Workflow) => ({ ...w, url: `https://x/run/${n}` });

// A linear trunk, newest first: each commit's parent is the next one, unless given.
const follow = (p: Pull, trunk: ReturnType<typeof commit>[]) =>
  followTrunk(
    p,
    trunk.map((c, i) => ({ parents: trunk[i + 1] ? [trunk[i + 1]!.oid] : [], ...c })),
  );

describe('needsTrunk and followTrunk', () => {
  const late = at + 30_000;

  test('the trunk is read for a merge commit with no runs past the grace, or a failed one', () => {
    expect(needsTrunk(onMerge([]), at)).toBe(false);
    expect(needsTrunk(onMerge([]), late)).toBe(true);
    expect(needsTrunk(onMerge([release('FAILURE'), codeql('SUCCESS')]), at)).toBe(true);
    expect(needsTrunk(onMerge([release('CANCELLED')]), at)).toBe(true);
    expect(needsTrunk(onMerge([release('SUCCESS'), codeql(null)]), late)).toBe(false);
    // Without the merge commit's oid, or its runs, nothing on the trunk is later.
    expect(needsTrunk(merged([]), late)).toBe(false);
    expect(needsTrunk(onMerge(null), late)).toBe(false);
    expect(needsTrunk(pull([], { mergeOid: 'm' }), late)).toBe(false);
    // Outside a stack, only a failure looks past the merge commit.
    for (const stack of [null, undefined]) {
      expect(needsTrunk({ ...onMerge([]), stack }, late)).toBe(false);
      expect(needsTrunk({ ...onMerge([release('FAILURE')]), stack }, late)).toBe(true);
    }
  });

  test('a merge run a later commit’s run cancelled follows that run, running, passed or failed', () => {
    const cancelled = onMerge([release('CANCELLED'), codeql('SUCCESS')]);
    const running = follow(cancelled, [commit('next', [runOf(2, release(null))]), commit('m', [])]);
    expect(verdictAt(running, {}, 'github.com', late).kind).toBe('merged-running');
    expect(running.followed).toEqual({ isLater: false, since: [], replaced: ['Release'] });
    expect(textOf(watched(running))).toContain('● Release on a later commit');
    const rerun = { ...runOf(2, release(null)), isRerun: true, attempt: 2, runId: 9 };
    const again = follow(cancelled, [commit('next', [rerun]), commit('m', [])]);
    expect(textOf(watched(again))).toContain('● Release re-run on a later commit');
    const passed = follow(cancelled, [
      commit('next', [runOf(2, release('SUCCESS'))]),
      commit('m', []),
    ]);
    expect(verdictAt(passed, {}, 'github.com', late).kind).toBe('merged-passed');
    const failed = follow(cancelled, [
      commit('next', [runOf(2, release('FAILURE'))]),
      commit('m', []),
    ]);
    expect(verdictAt(failed, {}, 'github.com', late)).toMatchObject({
      kind: 'merged-failing',
      job: 'Publish',
    });
    expect(failed.followed).toEqual({ isLater: false, since: [], replaced: ['Release'] });
    expect(verdictAt(failed, {}, 'github.com', late)).not.toHaveProperty('cancelled');
  });

  test('a cancelled run follows the newest later run of it, never a skipped one', () => {
    const cancelled = onMerge([release('CANCELLED')]);
    const newest = follow(cancelled, [
      commit('n2', [runOf(3, release(null))]),
      commit('n1', [runOf(2, release('FAILURE'))]),
      commit('m', []),
    ]);
    expect(verdictAt(newest, {}, 'github.com', late).kind).toBe('merged-running');
    const skipped = { ...runOf(2, release(null)), status: 'done' as const, conclusion: 'SKIPPED' };
    const alone = follow(cancelled, [commit('n1', [skipped]), commit('m', [])]);
    expect(verdictAt(alone, {}, 'github.com', late)).toMatchObject({
      kind: 'merged-failing',
      cancelled: true,
    });
  });

  test("another workflow's failure on the merge commit is told there, not on a later commit", () => {
    const mixed = onMerge([release('CANCELLED'), codeql('FAILURE')]);
    const p = follow(mixed, [commit('next', [runOf(2, release(null))]), commit('m', [])]);
    const pr = { repo: 'o/r', number: 128, url: 'https://github.com/o/r/pull/128' };
    const told = wakeOf(pr, p, verdictAt(p, {}, 'github.com', late), {});
    expect(told.news).toEqual([
      expect.stringContaining('CodeQL: Analyze failed on the merge commit'),
    ]);
  });

  test('a cancelled run nothing replaced says cancelled, not failed', () => {
    const alone = follow(onMerge([release('CANCELLED')]), [commit('m', [])]);
    const v = verdictAt(alone, {}, 'github.com', late);
    expect(v).toMatchObject({ kind: 'merged-failing', cancelled: true });
    expect(verdictAt(pull([ci([job('Build', 'CANCELLED')])]), {})).toMatchObject({
      kind: 'failing',
      cancelled: true,
    });
    expect(verdictAt(pull([ci([job('Build', 'FAILURE')])]), {})).not.toHaveProperty('cancelled');
    // A draft names a workflow the merge does not wait on by how it ended.
    const draft = draftOn([green(), { ...codeql(null), status: 'done', conclusion: 'CANCELLED' }], {
      isGated: true,
    });
    expect(textOf(watched(draft))).toContain('✗ CodeQL cancelled');
    // Fail-fast cancels a matrix's other jobs: the one that failed is named.
    const matrix = pull([ci([job('test (a)', 'CANCELLED'), job('test (b)', 'FAILURE')])]);
    expect(verdictAt(matrix, {})).toMatchObject({ job: 'test (b)' });
    expect(verdictAt(matrix, {})).not.toHaveProperty('cancelled');
    const failFast = flow(2, 'Matrix', [job('test (a)', 'CANCELLED'), job('test (b)', 'FAILURE')]);
    expect(textOf(watched(draftOn([green(), failFast], { isGated: true })))).toContain(
      '✗ Matrix: test (b) failed',
    );
    const pr = { repo: 'o/r', number: 128, url: 'https://github.com/o/r/pull/128' };
    expect(wakeOf(pr, matrix, verdictAt(matrix, {}), {}).news).toEqual([
      expect.stringContaining('failed for o/r#128: https://x/test (b)'),
    ]);
    // GitHub cancels a run's unfinished jobs with it.
    const jobs = draftOn([green(), codeql('CANCELLED')], { isGated: true });
    expect(textOf(watched(jobs))).toContain('✗ CodeQL: Analyze cancelled');
  });

  test('a merge whose run failed with no failed job clears once a later run passes', () => {
    const startup = {
      ...release(null),
      jobs: [],
      status: 'done' as const,
      conclusion: 'STARTUP_FAILURE',
    };
    const p = follow(onMerge([startup]), [
      commit('next', [runOf(2, release('SUCCESS'))]),
      commit('m', []),
    ]);
    const v = verdictAt(p, {}, 'github.com', late);
    expect(v.kind).toBe('merged-passed');
    expect(isSettled(v, p, late)).toBe(true);
  });

  test("a merge commit with no runs follows the oldest later commit's that has some", () => {
    const trunk = [
      commit('newest', [runOf(3, release(null))]),
      commit('next', [runOf(2, release('SUCCESS'))]),
      commit('bare', []),
      commit('m', []),
      commit('older', [runOf(1, release('FAILURE'))]),
    ];
    const p = follow(onMerge([]), trunk);
    expect(p.mergeRuns?.workflows.map((w) => w.url)).toEqual(['https://x/run/2']);
    expect(p.followed).toEqual({ isLater: true, since: [] });
    expect(textOf(watched(p), {}, 80)).toBe(
      '#128 merged into main · ✓ checks passed on a later commit',
    );
  });

  test("the merge commit's own read stands over the trunk read's runs for it", () => {
    const p = onMerge([release('SUCCESS')]);
    const trunk = [
      commit('a', [runOf(2, release('SUCCESS'))]),
      commit('m', [runOf(9, release('FAILURE'))]),
    ];
    expect(follow(p, trunk)).toBe(p);
  });

  test('a later commit with more checks than read says so', () => {
    const more = {
      ...commit('a', [release('SUCCESS')]),
      runs: { workflows: [release('SUCCESS')], isTruncated: true },
    };
    const p = follow(onMerge([]), [more, commit('m', [])]);
    expect(textOf(watched(p))).toContain('more checks not shown');
  });

  test('a merge commit with no runs and none later is left as it was', () => {
    const p = onMerge([]);
    expect(follow(p, [commit('later', []), commit('m', [])])).toBe(p);
    expect(follow(p, [])).toBe(p);
  });

  test('only commits that descend from the merge commit are later', () => {
    // git log order: a merge of `side` on top, then `side`, then the merge commit.
    const trunk = [
      commit('tip', [], ['m', 'side']),
      commit('side', [runOf(2, release('SUCCESS'))], ['base']),
      commit('m', []),
    ];
    expect(follow(onMerge([]), trunk).followed).toBeUndefined();
    const failing = onMerge([release('FAILURE')]);
    expect(follow(failing, trunk)).toBe(failing);
    const above = [commit('next', [runOf(3, release('SUCCESS'))], ['tip']), ...trunk];
    expect(follow(failing, above).followed).toEqual({ isLater: false, since: ['Release'] });
    // A merge whose first parent is a side branch still holds the merge commit.
    const second = [
      commit('tip', [runOf(4, release('SUCCESS'))], ['side', 'm']),
      commit('side', [], ['base']),
      commit('m', []),
    ];
    expect(follow(failing, second).followed).toEqual({ isLater: false, since: ['Release'] });
  });

  test('a trunk without the merge commit is followed for nothing', () => {
    const trunk = [commit('b', [release('SUCCESS')]), commit('a', [codeql('SUCCESS')])];
    for (const p of [onMerge([]), onMerge([release('FAILURE')])]) {
      expect(follow(p, trunk)).toBe(p);
    }
  });

  test('a failed workflow gives way to its newest finished run on a later commit, once that passed', () => {
    const failing = onMerge([release('FAILURE'), codeql('SUCCESS')]);
    const passedSince = follow(failing, [
      commit('c', [runOf(4, release(null))]),
      commit('b', [runOf(3, release('SUCCESS'))]),
      commit('a', [runOf(2, release('FAILURE'))]),
      commit('m', []),
    ]);
    expect(passedSince.mergeRuns?.workflows.map((w) => w.url)).toEqual([
      'https://x/run/3',
      'https://x/run/2',
    ]);
    expect(passedSince.followed).toEqual({ isLater: false, since: ['Release'] });
    // Only the failed workflow gives way; one that passed, or still runs, on the
    // merge commit keeps its own run.
    const both = follow(onMerge([release('FAILURE'), runOf(7, codeql(null))]), [
      commit('a', [runOf(2, release('SUCCESS')), runOf(5, codeql('SUCCESS'))]),
      commit('m', []),
    ]);
    expect(both.followed).toEqual({ isLater: false, since: ['Release'] });
    expect(both.mergeRuns?.workflows.map((w) => w.url)).toEqual([
      'https://x/run/2',
      'https://x/run/7',
    ]);
    // A run still going on a newer commit does not hide one that finished.
    const stillGoing = follow(failing, [
      commit('b', [runOf(3, release(null))]),
      commit('a', [runOf(2, release('SUCCESS'))]),
      commit('m', []),
    ]);
    expect(stillGoing.mergeRuns?.workflows[0]?.url).toBe('https://x/run/2');
    const v = verdictAt(passedSince, {}, 'github.com', late);
    expect(v.kind).toBe('merged-passed');
    expect(isSettled(v, passedSince, late)).toBe(true);
    expect(textOf(watched(passedSince))).toBe(
      '#128 merged into main · ✓ Release failed, since passed',
    );
  });

  test('a failed workflow stays while its newest later run failed, runs, or never ran', () => {
    const failing = onMerge([release('FAILURE')]);
    const m = commit('m', []);
    const stays = [
      [commit('b', [runOf(3, release('FAILURE'))]), commit('a', [runOf(2, release('SUCCESS'))]), m],
      [commit('a', [runOf(2, release(null))]), m],
      [commit('a', [codeql('SUCCESS')]), m],
      [m, commit('older', [runOf(1, release('SUCCESS'))])],
    ];
    for (const trunk of stays) expect(follow(failing, trunk)).toBe(failing);
    // A skipped run never ran the workflow, so an older pass still counts.
    const skipped = { ...runOf(3, release('SUCCESS')), conclusion: 'SKIPPED' };
    expect(follow(failing, [commit('a', [skipped]), m])).toBe(failing);
    const olderPass = follow(failing, [
      commit('b', [skipped]),
      commit('a', [runOf(2, release('SUCCESS'))]),
      m,
    ]);
    expect(olderPass.mergeRuns?.workflows[0]?.url).toBe('https://x/run/2');
  });

  test('says the later commit, or the workflow that since passed, in its news', () => {
    const pr = { repo: 'o/r', number: 128, url: 'https://github.com/o/r/pull/128' };
    const tell = (p: Pull) => wakeOf(pr, p, verdictAt(p, {}, 'github.com', late), {});
    const later = follow(onMerge([]), [commit('a', [release('SUCCESS')]), commit('m', [])]);
    expect(tell(later).passed).toEqual([
      "o/r#128 merged into main, and a later commit's checks on main passed.",
    ]);
    const failedLater = follow(onMerge([]), [commit('a', [release('FAILURE')]), commit('m', [])]);
    expect(tell(failedLater).text).toContain(
      'Release: Publish failed on a later commit for o/r#128',
    );
    const since = follow(onMerge([release('FAILURE')]), [
      commit('a', [runOf(2, release('SUCCESS'))]),
      commit('m', []),
    ]);
    expect(tell(since).passed).toEqual([
      'o/r#128 merged into main, and Release failed on the merge commit and since passed on main.',
    ]);
    // With no runs on the merge commit, the failure was the followed commit's.
    const both = follow(onMerge([]), [
      commit('b', [runOf(3, release('SUCCESS'))]),
      commit('a', [runOf(2, release('FAILURE'))]),
      commit('m', []),
    ]);
    expect(both.followed).toEqual({ isLater: true, since: ['Release'] });
    expect(tell(both).passed).toEqual([
      'o/r#128 merged into main, and Release failed on a later commit and since passed on main.',
    ]);
    expect(textOf(watched(both))).toBe('#128 merged into main · ✓ Release failed, since passed');
  });
});

// Pull request `number` of `repo`, a layer of stack `stack`.
const layered = (number: number, stack: number, layers: number[], repo = 'o/r') =>
  watched(pull([green()], { number, stack: { number: stack, trunk: 'main', layers } }), {
    number,
    repo,
    url: `https://github.com/${repo}/pull/${number}`,
  });
const lane = (number: number) => watched(pull([green()], { number, stack: null }), { number });
const numbers = (list: Watch[]) => list.map((w) => w.number);
const runningLayer = (stack: Pull['stack']) =>
  watched(pull([runningCi()], { number: 235, stack }), { number: 235 });
const widthAt50 = (w: Watch) => lineOf(w, at, KNOWN, 50).reduce((n, s) => n + s.text.length, 0);

describe('needsStack and layeredOf', () => {
  const s236 = { number: 236, trunk: 'main', layers: [127, 128] };
  const now = 1_000_000;
  const minute = 60_000;

  test('asks when nothing is known, and an open answer until a gh stack command or 10 minutes', () => {
    expect(needsStack(undefined, false, now, 0)).toBe(true);
    expect(needsStack({ stack: undefined, stackAt: now }, false, now, 0)).toBe(true);
    for (const stack of [s236, null]) {
      const was = { stack, stackAt: now - minute };
      expect(needsStack(was, false, now, 0)).toBe(false);
      // A command since, or at the same instant, makes it stale.
      expect(needsStack(was, false, now, now - 2 * minute)).toBe(false);
      expect(needsStack(was, false, now, now - minute)).toBe(true);
      expect(needsStack(was, false, now, now - 30_000)).toBe(true);
      expect(needsStack({ stack, stackAt: now - 10 * minute + 1 }, false, now, 0)).toBe(false);
      expect(needsStack({ stack, stackAt: now - 10 * minute }, false, now, 0)).toBe(true);
      // One with no time of asking counts as asked before any command.
      expect(needsStack({ stack }, false, now, 0)).toBe(true);
    }
  });

  test('a stack kept from before a module reload is asked again once', () => {
    // After a reload, the change time is the first read's, less a millisecond.
    const was = { stack: s236, stackAt: now - minute };
    expect(needsStack(was, false, now, now - 1)).toBe(true);
    const fresh = layeredOf(was, s236, false, now);
    expect(needsStack(fresh, false, now + 10_000, now - 1)).toBe(false);
  });

  test("keeps a merged layer's answer only from a read that saw it merged, whatever its age", () => {
    for (const stack of [s236, null]) {
      expect(needsStack({ stack, stackAt: 0, stackMerged: true }, true, now, now)).toBe(false);
      expect(needsStack({ stack, stackAt: now, stackMerged: false }, true, now, 0)).toBe(true);
      expect(needsStack({ stack, stackAt: now }, true, now, 0)).toBe(true);
    }
  });

  test('a read leaves its answer, or the last one when it got none', () => {
    const was = { stack: s236, stackAt: 5, stackMerged: false };
    expect(layeredOf(was, undefined, true, now)).toEqual(was);
    expect(layeredOf(undefined, undefined, false, now)).toEqual({
      stack: undefined,
      stackAt: undefined,
      stackMerged: undefined,
    });
    expect(layeredOf(was, null, true, now)).toEqual({
      stack: null,
      stackAt: now,
      stackMerged: true,
    });
    const other = { ...s236, number: 240 };
    expect(layeredOf(was, other, false, now)).toEqual({
      stack: other,
      stackAt: now,
      stackMerged: false,
    });
  });

  test('a refused lookup answers as no stack, but leaves one known', () => {
    expect(layeredOf({ stack: s236, stackAt: 5 }, 'unreadable', true, now)).toEqual({
      stack: s236,
      stackAt: now,
      stackMerged: true,
    });
    for (const was of [undefined, { stack: null, stackAt: 5 }]) {
      expect(layeredOf(was, 'unreadable', false, now)).toEqual({
        stack: null,
        stackAt: now,
        stackMerged: false,
      });
    }
  });
});

const at237 = { host: 'github.com', repo: 'o/r', number: 237 };
const lower = (p: Pull) => watched(p, { number: p.number });
// #237 before the stacks API answers, based on #235's branch.
const unknown = (over: Partial<Pull> = {}) =>
  pull([green()], { number: 237, base: 'feat/l235', stack: undefined, ...over });

describe('belowOf', () => {
  const stack = { number: 236, trunk: 'main', layers: [234, 235, 237] };
  const open = (number: number, over: Partial<Pull> = {}) =>
    pull([green()], { number, base: 'feat', stack, ...over });

  test('an open layer below that is not watched holds it, the nearest named', () => {
    expect(belowOf(at237, open(237), [], KNOWN)).toEqual({ at: 2, of: 3 });
    expect(belowOf(at237, open(237), [lower(open(235))], KNOWN)).toEqual({ at: 1, of: 3 });
  });
  test('a layer whose base is the trunk has none open below', () => {
    expect(belowOf(at237, open(237, { base: 'main' }), [], KNOWN)).toBeNull();
  });
  test('a lower layer the stacks API reports merged, or one read merged, holds nothing', () => {
    const merged = { ...stack, merged: [234] };
    const ready = lower(open(235, { stack: merged }));
    expect(belowOf(at237, open(237, { stack: merged }), [ready], KNOWN)).toBeNull();
    const gone = lower(open(234, { state: 'MERGED' }));
    expect(belowOf(at237, open(237), [gone, lower(open(235))], KNOWN)).toBeNull();
  });
  test('a lower layer not ready holds it, even when it is watched', () => {
    const waiting = lower(open(235, { merge: 'BLOCKED', review: 'REVIEW_REQUIRED' }));
    expect(belowOf(at237, open(237), [lower(open(234)), waiting], KNOWN)).toEqual({
      at: 2,
      of: 3,
    });
  });
  test('a ready layer below based on the trunk has everything under it merged', () => {
    // #234 merged and its line left; #237's stack list still has it open.
    const onTrunk = lower(open(235, { base: 'main' }));
    expect(belowOf(at237, open(237), [onTrunk], KNOWN)).toBeNull();
  });
  test('only a watch in the same repository and on the same host stands for a layer', () => {
    const elsewhere = [
      watched(open(235), { number: 235, repo: 'o/other' }),
      watched(open(235), { number: 235, host: 'ghe.example.com' }),
    ];
    expect(belowOf(at237, open(237), elsewhere, KNOWN)).toEqual({ at: 2, of: 3 });
  });
  test('before the stacks API answers, the pull request it is based on stands for the layer below', () => {
    const under = (p: Pull) => lower({ ...p, head: { branch: 'feat/l235', repo: 'o/r' } });
    const blocked = under(open(235, { merge: 'BLOCKED', review: 'REVIEW_REQUIRED' }));
    expect(belowOf(at237, unknown(), [blocked], KNOWN)).toEqual({ at: 0, of: 0 });
    expect(belowOf(at237, unknown(), [under(open(235))], KNOWN)).toBeNull();
    expect(belowOf(at237, unknown(), [], KNOWN)).toBeNull();
    expect(belowOf(at237, unknown({ stack: null }), [blocked], KNOWN)).toBeNull();
    // One merged or closed holds nothing.
    for (const state of ['MERGED', 'CLOSED'] as const) {
      expect(belowOf(at237, unknown(), [under(open(235, { state }))], KNOWN)).toBeNull();
    }
    // A fork's branch of the same name is not this repository's.
    const fork = lower({ ...blocked.pull!, head: { branch: 'feat/l235', repo: 'f/r' } });
    expect(belowOf(at237, unknown(), [fork], KNOWN)).toBeNull();
    expect(textOf(watched(unknown({ below: { at: 0, of: 0 } }), { number: 237 }))).toBe(
      '#237 ○ waiting on layer below',
    );
  });
  test('a ready line waits on the layer it names', () => {
    expect(textOf(watched(open(237, { below: { at: 2, of: 3 } }), { number: 237 }))).toBe(
      '#237 ≡ #236 3/3 ○ waiting on layer 2/3',
    );
  });
});

describe('stack layers', () => {
  test("a layer's place is counted from the bottom; a lane has none", () => {
    expect(layerOf(layered(235, 236, [234, 235, 237]))).toEqual({ stack: 236, at: 2, of: 3 });
    expect(layerOf(lane(7))).toBeNull();
    expect(layerOf(watched(pull([green()])))).toBeNull();
    // A stack that does not list the pull request places it nowhere.
    expect(layerOf(layered(235, 236, [234]))).toBeNull();
  });

  test("a layer's line carries its place after the label", () => {
    expect(textOf(layered(235, 236, [234, 235, 237]))).toBe('#235 ≡ #236 2/3 ✓ ready to merge');
    expect(textOf(lane(7))).toBe('#7 ✓ ready to merge');
  });

  test("a running layer's bar gives up the badge's width, so the line fits as a lane's does", () => {
    // At 50 columns neither line's bar is at its shortest or longest.
    const lone = widthAt50(runningLayer(null));
    expect(widthAt50(runningLayer({ number: 236, trunk: 'main', layers: [234, 235] }))).toBe(lone);
  });

  test("each stack's lines sit together, top layer first, where its first line was", () => {
    const list = [
      lane(1),
      layered(234, 236, [234, 235, 237]),
      layered(301, 300, [301, 302]),
      lane(2),
      layered(237, 236, [234, 235, 237]),
      layered(302, 300, [301, 302]),
      layered(235, 236, [234, 235, 237]),
    ];
    expect(numbers(orderedOf(list))).toEqual([1, 237, 235, 234, 302, 301, 2]);
    // The same stack number in another repository is another stack.
    const other = layered(237, 236, [236, 237], 'o/other');
    expect(numbers(orderedOf([layered(234, 236, [234, 235, 237]), lane(2), other]))).toEqual([
      234, 2, 237,
    ]);
  });

  test('a gh stack command that can change a stack asks every stack again', () => {
    for (const command of [
      'gh stack submit --auto',
      'cd r && gh stack push',
      'gh stack sync',
      'gh stack merge 236 --yes',
      'gh stack add feat/c',
      'gh stack init a b',
      'gh stack modify',
      'gh stack unstack',
      'gh stack link 10 11',
      'gh stack delete 236',
    ]) {
      expect(changesStacks(command)).toBe(true);
    }
    for (const command of [
      'gh stack view --json',
      'gh stack top',
      'echo gh stack push',
      'gh pr create',
    ]) {
      expect(changesStacks(command)).toBe(false);
    }
  });
});

describe('takeOverPush', () => {
  const head = { branch: 'feat/x', repo: 'O/R' };
  const pr = (over: Partial<Pull> = {}, told?: string[]) =>
    watched(pull([green()], { head, ...over }), told ? { told } : {});

  test('puts the pull request in its push line’s row, with what was told of either', () => {
    const push = { ...pushed([release(null)]), told: ['push'] };
    const other = watched(pull([green()]), { number: 7 });
    const mine = pr({}, ['pr']);
    expect(takeOverPush([push, other, mine], mine)).toEqual([
      { ...mine, told: ['pr', 'push'] },
      other,
    ]);
  });

  test('leaves the lines alone for another branch or host, a merged pull request, or a push', () => {
    const push = pushed([release(null)]);
    const cases = [
      pr({ head: { branch: 'feat/y', repo: 'o/r' } }),
      { ...pr(), host: 'ghe.example.com' },
      pr({ state: 'MERGED' }),
      pr({ head: undefined }),
    ];
    for (const mine of cases) expect(takeOverPush([push, mine], mine)).toEqual([push, mine]);
    expect(takeOverPush([push], push)).toEqual([push]);
  });

  test('takes nothing over for a pull request unwatched during its read', () => {
    const push = pushed([release(null)]);
    expect(takeOverPush([push], pr())).toEqual([push]);
  });

  test('leaves a fork’s push to its own read, which knows the fork’s parent', () => {
    const fork = { ...pushed([release(null)]), repo: 'me/r' };
    const upstream = pr({ head: { branch: 'feat/x', repo: 'me/r' } });
    expect(takeOverPush([fork, upstream], upstream)).toEqual([fork, upstream]);
    const own = pr({ head: { branch: 'feat/x', repo: 'o/r' } });
    expect(takeOverPush([fork, own], own)).toEqual([fork, own]);
    const stranger = { ...pr(), repo: 'them/r' };
    const push = pushed([release(null)]);
    expect(takeOverPush([push, stranger], stranger)).toEqual([push, stranger]);
    const sameName = pr({ head: { branch: 'feat/x', repo: 'them/r' } });
    expect(takeOverPush([push, sameName], sameName)).toEqual([push, sameName]);
  });
});

describe('lineOf', () => {
  test('a running gate with a known length draws a bar and both times', () => {
    const p = pull([runningCi(), codeql('SUCCESS'), flow(3, 'Deps', [job('Review', null)])]);
    expect(textOf(watched(p), KNOWN)).toMatch(
      /^#128 ● CI [█▏▎▍▌▋▊▉]+░+ 1m10s \/ ~2m20s · CodeQL ✓ · Deps ●$/,
    );
  });

  test('names an App check the merge does not wait on while it runs or once it fails', () => {
    const running = pull([green()], { appRuns: [reviewer('running')] });
    expect(textOf(watched(running))).toBe('#128 ✓ ready to merge · pullfrog ●');
    const failed = pull([green()], { appRuns: [reviewer('done', 'FAILURE')] });
    expect(textOf(watched(failed))).toBe('#128 ✓ ready to merge · pullfrog ✗');
    expect(textOf(watched(pull([green()], { appRuns: [reviewer('done', 'SUCCESS')] })))).toBe(
      '#128 ✓ ready to merge',
    );
    const draft = pull([], { isDraft: true, appRuns: [reviewer('running')] });
    expect(textOf(watched(draft))).toBe('#128 ○ draft · pullfrog ●');
    // A merge's line follows its own runs, never the head commit's reviewer.
    const releasing = { ...merged([release(null)]), appRuns: [reviewer('running')] };
    expect(textOf(watched(releasing))).toContain('Release');
    expect(textOf(watched(releasing))).not.toContain('pullfrog');
    const failing = { ...merged([release('FAILURE')]), appRuns: [reviewer('done', 'FAILURE')] };
    expect(textOf(watched(failing))).not.toContain('pullfrog');
  });

  test('names a release pull request as one', () => {
    const release = pull([green()], { head: { branch: 'oakum/version-packages', repo: 'o/r' } });
    expect(textOf(watched(release))).toBe('release #128 ✓ ready to merge');
    expect(textOf(watched(pull([green()])))).toBe('#128 ✓ ready to merge');
  });

  test('keeps one unreachable read quiet, then says so dim, never red', () => {
    const ready = pull([green()]);
    expect(textOf(watched(ready, { offline: 1 }))).toBe('#128 ✓ ready to merge');
    const segs = lineOf(watched(ready, { offline: 2 }), at, KNOWN, 80);
    expect(segs.at(-1)).toEqual({ text: ' · offline, retrying', isDim: true });
    expect(segs.some((s) => s.color === 'red')).toBe(false);
    expect(textOf(watched(undefined, { offline: 1 }))).toBe('#128 loading…');
    expect(lineOf(watched(undefined, { offline: 2 }), at, KNOWN, 80)[1]).toEqual({
      text: ' offline, retrying',
      isDim: true,
    });
  });

  test('says a rate limit beside a failure, read or not', () => {
    const until = new Date(2026, 9, 3, 23, 5).getTime();
    const over = { error: 'gh failed: HTTP 502', limitedUntil: until };
    expect(textOf(watched(undefined, over))).toBe(
      '#128 gh failed: HTTP 502 · rate limited until 23:05',
    );
    expect(textOf(watched(pull([green()]), { limitedUntil: until }))).toMatch(
      / · rate limited until 23:05$/,
    );
    expect(textOf(watched(undefined, { error: over.error }))).toBe('#128 gh failed: HTTP 502');
  });

  test('paints what runs blue: the mark and the bar, not the name', () => {
    const segs = lineOf(watched(pull([runningCi(), codeql(null)])), at, KNOWN, 80);
    const colorOf = (text: RegExp) => segs.find((s) => text.test(s.text))?.color;
    expect(segs.slice(1, 3)).toEqual([
      { text: ' ●', color: 'blue', isMark: true },
      { text: ' CI ', url: 'https://x/run/1' },
    ]);
    expect(colorOf(/█/)).toBe('blue');
    expect(segs.slice(-2)).toEqual([
      { text: ' · CodeQL ' },
      { text: '●', color: 'blue', isMark: true },
    ]);
  });

  test("colors only another workflow's mark: red failed, green passed", () => {
    const failed = lineOf(watched(pull([runningCi(), codeql('FAILURE')])), at, KNOWN, 80);
    expect(failed.slice(-2)).toEqual([
      { text: ' · CodeQL ' },
      { text: '✗', color: 'red', isMark: true },
    ]);
    const passed = lineOf(watched(pull([runningCi(), codeql('SUCCESS')])), at, KNOWN, 80);
    expect(passed.slice(-2)).toEqual([
      { text: ' · CodeQL ' },
      { text: '✓', color: 'green', isMark: true },
    ]);
  });

  test("colors only the lead's mark: ready and passed green, blocked yellow", () => {
    expect(leadOf(pull([green()]))).toEqual([
      { text: ' ✓', color: 'green', isMark: true },
      { text: ' ready to merge' },
    ]);
    expect(leadOf(merged([green()]))).toEqual([
      { text: ' merged into main ·', isDim: true },
      { text: ' ✓', color: 'green', isMark: true },
    ]);
    expect(leadOf(pull([green()], { merge: 'DIRTY' }))).toEqual([
      { text: ' ⚠', color: 'yellow', isMark: true },
      { text: ' conflicts' },
    ]);
  });

  test('sizes the bar to the band, between 8 and 24 cells', () => {
    expect(cells(120)).toBe(24);
    expect(cells(40)).toBe(40 - '#128 ● CI '.length - ' 1m10s / ~2m20s'.length - 2);
    expect(cells(20)).toBe(8);
  });

  test('never draws a running bar full', () => {
    const late = lineOf(watched(pull([runningCi()])), at, { 'github.com/1': 10_000 }, 120);
    expect(late[2]?.text).not.toBe('█'.repeat(24));
  });

  test('a running gate of unknown length shows only the time so far', () => {
    expect(textOf(watched(pull([runningCi()])))).toBe('#128 ● CI 1m10s');
  });

  test('a re-run shows no clock until its attempt’s start is known', () => {
    const rerun = { ...runningCi(), isRerun: true, attempt: 2, runId: 9 };
    expect(textOf(watched(pull([rerun])), KNOWN)).toBe('#128 ● CI re-run');
    expect(textOf(watched(pull([{ ...rerun, runId: undefined }])), KNOWN)).toBe('#128 ● CI re-run');
  });

  test('a re-run counts from its attempt’s start, with no bar', () => {
    const rerun = { ...runningCi(), isRerun: true, attempt: 2, runId: 9 };
    const known = { ...KNOWN, [rerunKey('github.com', 9, 2)]: at - 72_000 };
    expect(textOf(watched(pull([rerun])), known)).toBe('#128 ● CI re-run 1m12s');
    const other = { ...KNOWN, [rerunKey('github.com', 9, 1)]: at - 72_000 };
    expect(textOf(watched(pull([rerun])), other)).toBe('#128 ● CI re-run');
  });

  test('names the jobs a running gate still waits on, once some are done', () => {
    expect(left(job('Lint', 'SUCCESS'), job('Windows', null))).toBe('#128 ● CI: Windows 1m10s');
    expect(left(job('Lint', 'SUCCESS'), job('Windows', null), job('Mac', null))).toBe(
      '#128 ● CI: Windows, Mac 1m10s',
    );
    expect(left(job('Lint', 'SUCCESS'), job('A', null), job('B', null), job('C', null))).toBe(
      '#128 ● CI: 3 jobs 1m10s',
    );
    expect(left(job('Lint', null), job('Tests', null))).toBe('#128 ● CI 1m10s');
  });

  test('says queued where no job left has started, and clips long names', () => {
    expect(left(job('Lint', 'SUCCESS'), queued('Windows'))).toBe('#128 ● CI: Windows queued 1m10s');
    expect(left(queued('Lint'), queued('Tests'))).toBe('#128 ● CI queued 1m10s');
    expect(left(job('Lint', 'SUCCESS'), queued('Windows'), job('Mac', null))).toBe(
      '#128 ● CI: Windows queued, Mac 1m10s',
    );
    expect(left(job('Lint', 'SUCCESS'), queued('A'), queued('B'), job('C', null))).toBe(
      '#128 ● CI: 3 jobs 1m10s',
    );
    expect(left(job('Lint', 'SUCCESS'), queued('A'), queued('B'), queued('C'))).toBe(
      '#128 ● CI: 3 jobs queued 1m10s',
    );
    expect(left(job('Lint', 'SUCCESS'), job('Analyze (javascript-typescript)', null))).toBe(
      '#128 ● CI: Analyze (javascript-typ… 1m10s',
    );
  });

  test('reads only this attempt’s start, and names a re-run’s jobs after it', () => {
    const third = { ...runningCi(), isRerun: true, attempt: 3, runId: 9 };
    const second = { ...KNOWN, [rerunKey('github.com', 9, 2)]: at - 72_000 };
    expect(textOf(watched(pull([third])), second)).toBe('#128 ● CI re-run');
    const jobs = [job('Lint', 'SUCCESS'), queued('Tests')];
    const rerun = { ...ci(jobs), isRerun: true, attempt: 2, runId: 9 };
    const started = { [rerunKey('github.com', 9, 2)]: at - 4000 };
    expect(textOf(watched(pull([rerun])), started)).toBe('#128 ● CI re-run: Tests queued 0m04s');
  });

  test('names nothing, and says no queued, when every job of a running gate is done', () => {
    const done = flow(1, 'CI', [job('Lint', 'SUCCESS')], 'running');
    expect(textOf(watched(pull([done])))).toBe('#128 ● CI 1m10s');
  });

  test('keeps a job name of exactly 24 characters whole', () => {
    const name = 'abcdefghijklmnopqrstuvwx';
    expect(left(job('Lint', 'SUCCESS'), job(name, null))).toBe(`#128 ● CI: ${name} 1m10s`);
  });

  test('names the jobs left, and a re-run’s clock, on a merged line too', () => {
    const release = flow(9, 'Release', [job('Build', 'SUCCESS'), job('Publish', null)]);
    expect(textOf(watched(merged([release])))).toBe(
      '#128 merged into main · ● Release: Publish 1m10s',
    );
    const rerun = { ...release, isRerun: true, attempt: 2, runId: 4 };
    const started = { [rerunKey('github.com', 4, 2)]: at - 5000 };
    expect(textOf(watched(merged([rerun])), started)).toBe(
      '#128 merged into main · ● Release re-run: Publish 0m05s',
    );
  });

  test('a draft says so up front, and its checks still show', () => {
    expect(textOf(draft([runningCi()]))).toBe('#128 draft · ● CI 1m10s');
    expect(textOf(draft([ci([job('Lint', 'FAILURE'), job('CI Summary', null, true)])]))).toBe(
      '#128 draft · ✗ CI: Lint failed',
    );
    expect(textOf(draft([green(), codeql('FAILURE')]))).toBe(
      '#128 draft · ✗ CodeQL: Analyze failed',
    );
    expect(textOf(draft([]))).toBe('#128 ○ draft');
  });

  test('a draft says checks passed only once they all have, and names what failed', () => {
    expect(textOf(draftWith([green()], { failedApps: [{ ...VERCEL, stale: true }] }))).toBe(
      '#128 draft · ✗ Vercel stale',
    );
    expect(textOf(draftWith([green()], { failedApps: [VERCEL] }))).toBe(
      '#128 draft · ✗ Vercel failed',
    );
    expect(textOf(draftWith([green()], { failedApps: [VERCEL], merge: 'DIRTY' }))).toBe(
      '#128 draft · ✗ Vercel failed · ⚠ conflicts',
    );
    expect(textOf(draft([{ ...green(), conclusion: 'STALE' }]))).toBe('#128 draft · ✗ CI stale');
    expect(textOf(draft([green(), { ...codeql('SUCCESS'), conclusion: 'STARTUP_FAILURE' }]))).toBe(
      '#128 draft · ✗ CodeQL failed',
    );
    expect(textOf(draft([green(), codeql(null)]))).toBe(
      '#128 draft · ○ waiting on checks · CodeQL ●',
    );
    expect(textOf(draftWith([green()], { isTruncated: true }))).toBe(
      '#128 draft · ○ waiting on checks · more checks not shown',
    );
    const analyze = codeql('FAILURE');
    expect(textOf(draftWith([green(), analyze], { failedApps: [VERCEL] }))).toBe(
      '#128 draft · ✗ Vercel failed · CodeQL ✗',
    );
    const docs = { ...flow(3, 'Docs', []), conclusion: 'STARTUP_FAILURE' };
    expect(textOf(draft([green(), docs, analyze]))).toBe(
      '#128 draft · ✗ CodeQL: Analyze failed · Docs ✗',
    );
    expect(textOf(draft([{ ...green(), conclusion: null }]))).toBe('#128 draft · ✗ CI failed');
    expect(urlOf(draftWith([green()], { failedApps: [VERCEL] }))).toBe('https://x/vercel');
    expect(urlOf(draft([green(), analyze]))).toBe('https://x/Analyze');
    expect(urlOf(draft([green(), docs]))).toBe('https://x/run/3');
  });

  test('a draft waits on a pending required check, and says what would block it', () => {
    const passed = [green()];
    expect(textOf(draftWith(passed, { isRequiredPending: true }))).toBe(
      '#128 draft · ○ waiting on checks',
    );
    expect(textOf(draftWith(passed, { merge: 'DIRTY' }))).toBe(
      '#128 draft · ✓ checks passed · ⚠ conflicts',
    );
    expect(textOf(draftWith(passed, { review: 'CHANGES_REQUESTED' }))).toBe(
      '#128 draft · ✓ checks passed · ⚠ changes requested',
    );
    expect(textOf(draftWith(passed, { merge: 'BEHIND' }))).toBe(
      '#128 draft · ✓ checks passed · ⚠ behind base',
    );
  });

  test('a draft whose checks passed is not called ready', () => {
    const p = pull([green()], { isDraft: true });
    expect(verdictAt(p, {})).toEqual({ kind: 'waiting', reason: 'draft' });
    expect(textOf(watched(p))).not.toContain('ready to merge');
  });

  test('names the jobs left inside the width the bar is sized from', () => {
    const p = pull([ci([job('Lint', 'SUCCESS'), job('Windows', null)])]);
    const segs = lineOf(watched(p), at, { 'github.com/1': 140_000 }, 40);
    const used = '#128 ● CI: Windows '.length + ' 1m10s / ~2m20s'.length;
    expect(barCells(segs)).toBe(Math.max(8, 40 - used - 2));
  });

  test('a waiting, blocked or failing PR still shows optional workflows that fail or run', () => {
    const waiting = pull([green(), codeql('FAILURE')], {
      merge: 'BLOCKED',
      review: 'REVIEW_REQUIRED',
    });
    expect(textOf(watched(waiting))).toBe('#128 ○ waiting on review · CodeQL ✗');
    expect(textOf(watched(pull([green(), codeql(null)], { merge: 'DIRTY' })))).toBe(
      '#128 ⚠ conflicts · CodeQL ●',
    );
    const failing = pull([
      ci([job('Typecheck', 'FAILURE'), job('CI Summary', null, true)]),
      codeql('FAILURE'),
    ]);
    expect(textOf(watched(failing))).toBe('#128 ✗ CI: Typecheck failed · CodeQL ✗');
  });

  test('ready, failing, blocked and waiting read as one short line', () => {
    expect(textOf(watched(pull([])))).toBe('#128 ✓ ready to merge');
    const failing = pull([ci([job('Typecheck', 'FAILURE'), job('CI Summary', null, true)])]);
    expect(textOf(watched(failing))).toBe('#128 ✗ CI: Typecheck failed');
    expect(textOf(watched(pull([], { merge: 'DIRTY' })))).toBe('#128 ⚠ conflicts');
    expect(textOf(watched(pull([], { merge: 'UNKNOWN' })))).toBe('#128 ○ waiting on checking');
  });

  test('the failing job links to its log, its mark alone red', () => {
    const failing = pull([ci([job('Typecheck', 'FAILURE'), job('CI Summary', null, true)])]);
    expect(lineOf(watched(failing), at, {}, 80).slice(1, 3)).toEqual([
      { text: ' ✗', color: 'red', isMark: true },
      { text: ' CI: Typecheck failed', url: 'https://x/Typecheck' },
    ]);
  });

  test('a ready PR still shows optional workflows that fail or run', () => {
    expect(textOf(watched(pull([green(), codeql('FAILURE')])))).toBe(
      '#128 ✓ ready to merge · CodeQL ✗',
    );
    expect(textOf(watched(pull([green(), codeql(null)])))).toBe('#128 ✓ ready to merge · CodeQL ●');
  });

  test('says when GitHub listed more checks than one read returns', () => {
    expect(textOf(watched(pull([], { isTruncated: true })))).toBe(
      '#128 ✓ ready to merge · more checks not shown',
    );
  });

  test('a PR not yet read, or whose read failed, says so and why', () => {
    const error = 'gh failed: HTTP 502';
    expect(textOf(watched())).toBe('#128 loading…');
    expect(textOf(watched(undefined, { error }))).toBe('#128 gh failed: HTTP 502');
    const after = (p: Pull) => textOf(watched(p, { error }), KNOWN);
    expect(after(pull([]))).toBe('#128 ✓ ready to merge · gh failed: HTTP 502');
    expect(after(pull([], { merge: 'DIRTY' }))).toBe('#128 ⚠ conflicts · gh failed: HTTP 502');
    expect(after(pull([], { merge: 'UNKNOWN' }))).toMatch(/waiting on checking · gh failed/);
    expect(after(pull([runningCi()]))).toMatch(/~2m20s · gh failed: HTTP 502$/);
  });

  test('another workflow of the same name keeps its own mark', () => {
    const second = flow(9, 'CI', [job('Docs', null)]);
    expect(textOf(watched(pull([runningCi(), second])))).toBe('#128 ● CI 1m10s · CI ●');
  });
});
