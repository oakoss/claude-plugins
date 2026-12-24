import { describe, expect, test } from 'claude-code/testing';

import {
  ASK,
  asked,
  asksFor,
  bash,
  contextOf,
  denied,
  DRY_FLAGS,
  endTurn,
  fakeStore,
  fakeWorld,
  finishLeg,
  github,
  has,
  keptRecord,
  legUnderWay,
  NEW_BRANCH,
  pushing,
  queue,
  ran,
  RECEIPT,
  reloadInto,
  REMOTE,
  remoteSide,
  review,
  reviewerChanges,
  say,
  settle,
  startSession,
  statusOf,
  stops,
  unaskedSteps,
  updating,
  type Run,
  type World,
} from './fixtures';

// How a refusal hands the agent the act_on step that grants a push to `branch`.
const OWN_PARAGRAPH = (branch: string) =>
  `as quote and {"step":"push","branch":"${branch}"}, then run the command again;`;
const UPDATE = `gh api graphql -f query='mutation { updatePullRequestBranch(input: {pullRequestId: "X", updateMethod: METHOD}) { clientMutationId } }'`;

describe('commands that neither commit nor push', () => {
  test('pass', async ($, on) => {
    fakeWorld(on);
    expect(ran(await bash($, 'ls'))).toBe(true);
  });
  test('a commit hidden in a shell is refused', async ($, on) => {
    fakeWorld(on);
    expect(denied(await bash($, "bash -c 'git commit -m x'"), 'run')).toBe(true);
  });
});

describe('asked for?', () => {
  test('a reviewed commit goes through without a request or a question', async ($, on) => {
    const w = fakeWorld(on);
    await review($);
    await say($, 'fix the parser');
    expect(ran(await bash($, 'git commit -m x'))).toBe(true);
    expect(w.asked).toBeUndefined();
  });
  test('a request from a peer session grants nothing', async ($, on) => {
    fakeWorld(on);
    await say($, 'push it', 'peer');
    expect(denied(await bash($, 'git push'), 'has not asked for a push')).toBe(true);
  });
  test('a commit request does not grant a push', async ($, on) => {
    fakeWorld(on);
    await say($, 'commit it');
    expect(denied(await bash($, 'git push'), 'has not asked for a push')).toBe(true);
  });
  test('a push the user asked for goes through', async ($, on) => {
    fakeWorld(on);
    await asked($, ASK.push);
    expect(ran(await bash($, 'git push'))).toBe(true);
  });
  test('a merge needs neither a request nor a review', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix the parser');
    expect(ran(await bash($, 'git merge topic'))).toBe(true);
    expect(w.asked).toBeUndefined();
  });
});

// The status tool's paths no reviewer saw in their current form.
async function uncovered($: any): Promise<{ path: string; state: string }[]> {
  return statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' })).uncovered;
}

async function uncoveredPaths($: any): Promise<string[]> {
  const rows = await uncovered($);
  return rows.map((r) => r.path);
}

describe('reviewed?', () => {
  test('a commit no reviewer saw runs and leaves no note: the push checks it', async ($, on) => {
    fakeWorld(on);
    await say($, 'fix the parser');
    const r = await bash($, 'git add -A && git commit -m x');
    expect(ran(r)).toBe(true);
    expect(contextOf(r)).toEqual([]);
  });
  test('a --continue no reviewer saw runs', async ($, on) => {
    fakeWorld(on);
    await say($, 'fix the parser');
    expect(ran(await bash($, 'GIT_EDITOR=true git rebase --continue'))).toBe(true);
  });
  test('a reviewed, asked-for commit goes through', async ($, on) => {
    fakeWorld(on);
    await review($);
    await say($, 'commit it');
    expect(ran(await bash($, 'git add -A && git commit -m x'))).toBe(true);
  });
  test('a --continue is judged against HEAD, which the rebase already picked', async ($, on) => {
    const head = 'c'.repeat(40);
    const parent = 'b'.repeat(40);
    fakeWorld(on, {
      work: { 'a.ts': 'one' },
      commits: { [head]: { 'a.ts': 'one' }, [parent]: { 'a.ts': 'zero' } },
      parents: { [head]: parent },
    });
    await say($, 'finish the rebase');
    expect(ran(await bash($, 'GIT_EDITOR=true git rebase --continue'))).toBe(true);
  });
  test('an edit after the review is not covered, as edited after review', async ($, on) => {
    const w = fakeWorld(on);
    await review($);
    w.work = { 'a.ts': 'two' };
    expect(await uncovered($)).toEqual([{ path: 'a.ts', state: 'edited-after-review' }]);
  });
  test('an edit while the reviewer ran is not covered', async ($, on) => {
    const w = fakeWorld(on);
    await review($, {
      during: () => {
        w.work = { 'a.ts': 'two' };
      },
    });
    expect(await uncoveredPaths($)).toEqual(['a.ts']);
  });
  const notReviews: [string, Parameters<typeof review>[1]][] = [
    ['cleanup', { type: 'review-cycle:cleanup' }],
    ['a leg with no receipt', { answer: 'Looks fine.' }],
    ['a leg spawned by another leg', { parentAgentId: 'leg-x' }],
    ['a leg working outside the repository', { cwd: '/tmp/elsewhere' }],
    ['another plugin', { type: 'pr-review-toolkit:code-reviewer' }],
  ];
  for (const [name, opts] of notReviews) {
    test(`${name} does not count as a review`, async ($, on) => {
      fakeWorld(on);
      await review($, opts);
      expect(await uncovered($)).toEqual([{ path: 'a.ts', state: 'never-reviewed' }]);
    });
  }
  test('legs review-pr spawns do not count', async ($, on) => {
    fakeWorld(on);
    await $.tool.call({ tool: 'Skill', skill: 'review-cycle:review-pr' });
    await review($);
    expect(await uncovered($)).toEqual([{ path: 'a.ts', state: 'never-reviewed' }]);
  });
  test('a spawn whose tree could not be read does not count', async ($, on) => {
    let spawning = true;
    fakeWorld(on, { fail: (a) => spawning && a === 'mktemp' });
    const r = await ($ as any).agent.spawn({
      tool_use_id: 'x',
      subagentType: 'review-cycle:code-reviewer',
      prompt: 'review',
      description: 'review',
      background: true,
    });
    spawning = false;
    await $.turn.complete({
      answer: RECEIPT,
      durationMs: 1,
      isAborted: false,
      turnId: 'turn-x',
      agentId: r.agentId,
      reason: 'answer',
    });
    expect(await uncovered($)).toEqual([{ path: 'a.ts', state: 'never-reviewed' }]);
  });
  test('a reviewed tree git cannot diff covers nothing', async ($, on) => {
    let judging = false;
    fakeWorld(on, { fail: (a) => judging && a.includes('--literal-pathspecs') });
    await review($);
    judging = true;
    expect(await uncoveredPaths($)).toEqual(['a.ts']);
  });
});

describe('where the commit lands', () => {
  test("a subagent's commit is refused", async ($, on) => {
    fakeWorld(on);
    await say($, 'commit it');
    const r = await bash($, 'git commit -m x', { agentId: 'sub-1' });
    expect(denied(r, 'subagents do not commit')).toBe(true);
  });
  test('a commit in another repository is not this gate', async ($, on) => {
    fakeWorld(on, {
      toplevel: (a) =>
        a.startsWith('git -C /tmp/fixture rev-parse')
          ? '/tmp/fixture\n/tmp/fixture/.git\n'
          : undefined,
    });
    expect(ran(await bash($, 'git -C /tmp/fixture commit -m x'))).toBe(true);
  });
  test('a push from another worktree of this repository is refused', async ($, on) => {
    fakeWorld(on, {
      toplevel: (a) => (a.startsWith('git -C ../wt rev-parse') ? '/wt\n/repo/.git\n' : undefined),
    });
    await say($, 'push it');
    expect(denied(await bash($, 'git -C ../wt push'), 'another worktree')).toBe(true);
  });
  test('after the session moves into another worktree, it commits and pushes there', async ($, on) => {
    const w = fakeWorld(on);
    await bash($, 'ls');
    w.root = '/wt';
    expect(ran(await bash($, 'git commit -m x'))).toBe(true);
    await say($, 'push it');
    expect(denied(await bash($, 'git push'), 'another worktree')).toBe(false);
  });
  test('after a move, a command naming the worktree it moved to runs there', async ($, on) => {
    const w = fakeWorld(on);
    await bash($, 'ls');
    w.root = '/wt';
    expect(ran(await bash($, 'git -C /wt commit -m x'))).toBe(true);
  });
  test('after a move, the worktree it left is the other one', async ($, on) => {
    const w = fakeWorld(on);
    await bash($, 'ls');
    w.root = '/wt';
    await say($, 'commit it');
    expect(denied(await bash($, 'git -C /repo commit -m x'), 'another worktree')).toBe(true);
  });
  test('a target git cannot resolve is refused, not waved through', async ($, on) => {
    fakeWorld(on, { fail: (a) => a.startsWith('git -C /nope rev-parse') });
    await say($, 'commit it');
    expect(
      denied(
        await bash($, 'git -C /nope commit -m x'),
        'so it is refused. Tell the user what failed and stop; suggest running the step outside the gate only if they ask.',
      ),
    ).toBe(true);
  });
});

describe('a stack push after a cd', () => {
  const tops: Record<string, string> = {
    '/repo': '/repo\n/repo/.git\n',
    '../wt': '/wt\n/repo/.git\n',
    '/tmp/fixture': '/tmp/fixture\n/tmp/fixture/.git\n',
  };
  const rows: {
    name: string;
    command: string;
    agentId?: string;
    fail?: string;
    verdict: 'ran' | 'denied';
    holds?: string;
    lacks?: string;
  }[] = [
    {
      name: 'into this checkout is judged as one run here',
      command: 'cd /repo && gh stack push',
      verdict: 'denied',
      holds: 'has not asked for a forced push',
    },
    {
      name: 'into this checkout keeps its submit, which opens pull requests',
      command: 'cd /repo && gh stack submit --auto',
      verdict: 'denied',
      holds: 'also pushes every active branch',
    },
    {
      name: 'into another worktree of this repository is refused',
      command: 'cd ../wt && gh stack push',
      verdict: 'denied',
      holds: 'another worktree',
    },
    {
      name: 'into another repository is not this gate',
      command: 'cd /tmp/fixture && gh stack push',
      verdict: 'ran',
    },
    {
      name: 'into another repository still asks for the pull requests its submit opens',
      command: 'cd /tmp/fixture && gh stack submit --auto',
      verdict: 'denied',
      holds: 'has not asked for a pull request',
      lacks: 'every active branch',
    },
    {
      name: 'with a gh write beside it inside is read as one run beside other commands',
      command: 'cd /tmp/fixture && gh stack push > >(gh pr merge 1 --squash --admin)',
      verdict: 'denied',
      holds: 'beside other commands',
    },
    {
      name: 'by a subagent into this checkout is refused',
      command: 'cd /repo && gh stack push',
      agentId: 'sub-1',
      verdict: 'denied',
      holds: 'subagents do not',
    },
    {
      name: 'by a subagent into another repository is not this gate',
      command: 'cd /tmp/fixture && gh stack push',
      agentId: 'sub-1',
      verdict: 'ran',
    },
    {
      name: 'by a subagent submitting into another repository is refused for its pull requests',
      command: 'cd /tmp/fixture && gh stack submit --auto',
      agentId: 'sub-1',
      verdict: 'denied',
      holds: 'subagents do not',
    },
    {
      name: 'where git cannot read the directory is refused',
      command: 'cd /nope && gh stack push',
      fail: 'git -C /nope rev-parse',
      verdict: 'denied',
      holds: 'the gate failed',
    },
    {
      name: 'where git cannot read this checkout is refused',
      command: 'cd /repo && gh stack push',
      fail: 'git rev-parse --path-format=absolute --show-toplevel',
      verdict: 'denied',
      holds: 'the gate failed',
    },
  ];
  for (const row of rows) {
    test(row.name, async ($, on) => {
      fakeWorld(on, {
        git: github('fix/x'),
        toplevel: (a) => tops[/^git -C (\S+) rev-parse/.exec(a)?.[1] ?? ''],
        ...(row.fail !== undefined && { fail: (a: string) => a.startsWith(row.fail!) }),
      });
      await say($, 'should we push the stack?');
      const r = await bash(
        $,
        row.command,
        row.agentId === undefined ? {} : { agentId: row.agentId },
      );
      expect(row.verdict === 'ran' ? ran(r) : denied(r, row.holds ?? '')).toBe(true);
      if (row.lacks !== undefined) expect(denied(r, row.lacks)).toBe(false);
    });
  }
});

const createFor = (head: string) =>
  `gh pr create --base two --head ${head} --title t --body-file b`;

// One yes to ship `three` and `four`, as act_on grants it.
async function shipLayers($: any): Promise<void> {
  await endTurn($, 'answer', 'Ship `three` and `four` too?');
  await say($, 'yes');
  await $.tool.call({
    tool: 'mcp__review-cycle__act_on',
    step: 'stack-submit',
    branches: ['three', 'four'],
    quote: 'yes',
  });
}

// A second remote, `upstream`, in another repository, whose dry run deletes `old`.
const toUpstream = (a: string) => {
  if (a === 'git remote get-url --push --all upstream') return { stdout: '/upstream.git\n' };
  return a.includes('push --dry-run') && a.includes(DRY_FLAGS) && a.includes('upstream')
    ? { stdout: 'To /upstream.git\n-\t:refs/heads/old\t[deleted]\nDone' }
    : null;
};

// An origin on a GitLab subgroup: git prints its push URL without the user.
const gitlabOrigin = (a: string) => {
  if (a === 'git remote get-url --push --all origin') {
    return { stdout: 'git@gitlab.example:g/sub/repo.git\n' };
  }
  return a.includes('push --dry-run') && a.includes(DRY_FLAGS)
    ? { stdout: 'To gitlab.example:g/sub/repo.git\n-\t:refs/heads/old\t[deleted]\nDone' }
    : remoteSide()(a);
};

// Each copy here is an ancestor of the pushed tip, so it is its own merge base.
const copyIsBase = (a: string) =>
  a.startsWith('git merge-base ') ? { stdout: `${a.split(' ').at(-1)}\n` } : null;

describe('after the command', () => {
  const HEAD = 'c'.repeat(40);
  const THEIRS = 'd'.repeat(40);
  const UP = 'a'.repeat(40);
  // A snapshot exists, so the only notes are about what the command did.
  const quiet = { shellAliases: '' };

  test('a commit a script made without a review is not reported: commits are free', async ($, on) => {
    fakeWorld(on, {
      ...quiet,
      commits: { [HEAD]: { 'a.ts': 'zero' }, [THEIRS]: { 'a.ts': 'one' } },
      shell(this: World) {
        this.head = THEIRS;
      },
    });
    expect(contextOf(await bash($, './release.sh'))).toEqual([]);
  });
  // The working tree, which the review covers, holds `one`.
  const MID = 'b'.repeat(40);
  const resolved = {
    [HEAD]: { 'a.ts': 'zero' },
    [MID]: { 'a.ts': 'one' },
    [THEIRS]: { 'a.ts': 'two' },
  };
  test('the picks a --continue replays after its resolution are not reported', async ($, on) => {
    fakeStore(on);
    fakeWorld(on, {
      ...quiet,
      commits: resolved,
      shell(this: World) {
        this.head = THEIRS;
      },
    });
    await review($);
    await say($, 'finish it');
    expect(contextOf(await bash($, 'GIT_EDITOR=true git rebase --continue'))).toEqual([]);
  });
  test('a gh stack rebase or sync is watched as a history step, so its replayed commits are not reported', async ($, on) => {
    fakeWorld(on, {
      ...quiet,
      commits: {
        [HEAD]: { 'a.ts': 'zero' },
        [UP]: { 'a.ts': 'zero', 'b.ts': 'upstream' },
        [THEIRS]: { 'a.ts': 'one', 'b.ts': 'upstream' },
      },
      shell(this: World) {
        this.head = THEIRS;
      },
    });
    await say($, 'force push with lease');
    expect(contextOf(await bash($, 'gh stack rebase --upstack'))).toEqual([]);
    expect(contextOf(await bash($, 'gh stack sync'))).toEqual([]);
    expect(contextOf(await bash($, 'gh -R o/r stack sync'))).toEqual([]);
    expect(
      denied(await bash($, 'gh stack rebase && ./deploy.sh'), 'only as their own command'),
    ).toBe(true);
  });
  test('an unborn HEAD that stays unborn is not reported', async ($, on) => {
    fakeWorld(on, { ...quiet, headMissing: true });
    expect(contextOf(await bash($, 'ls'))).toEqual([]);
  });

  test('a push a script made is reported', async ($, on) => {
    fakeWorld(on, {
      commits: { [HEAD]: { 'a.ts': 'zero' }, [THEIRS]: { 'a.ts': 'one' } },
      refs: { 'refs/remotes/origin/main': HEAD },
      shell(this: World) {
        this.head = THEIRS;
        this.refs = { 'refs/remotes/origin/main': THEIRS };
        this.reflogs = {
          'refs/remotes/origin/main': [`${THEIRS} update by push`, `${HEAD} update by push`],
        };
      },
    });
    const context = contextOf(await bash($, './ship.sh'));
    expect(has(context, 'pushed to origin/main without the user')).toBe(true);
  });
  test('a push a script made of content no reviewer saw is named', async ($, on) => {
    fakeWorld(on, {
      commits: { [HEAD]: { 'a.ts': 'zero' }, [THEIRS]: { 'a.ts': 'one' } },
      refs: { 'refs/remotes/origin/main': HEAD },
      git: (a) => (a.startsWith('git merge-base ') ? { stdout: `${HEAD}\n` } : null),
      shell(this: World) {
        this.refs = { 'refs/remotes/origin/main': HEAD, 'refs/remotes/origin/feat': THEIRS };
        this.reflogs = { 'refs/remotes/origin/feat': [`${THEIRS} update by push`] };
      },
    });
    await say($, 'push it');
    const context = contextOf(await bash($, './ship.sh'));
    expect(has(context, 'pushed content no reviewer saw (feat: never reviewed: a.ts)')).toBe(true);
  });
  test('a script push to a remote whose name holds a slash names the branch', async ($, on) => {
    fakeWorld(on, {
      commits: { [HEAD]: { 'a.ts': 'zero' }, [THEIRS]: { 'a.ts': 'one' } },
      refs: { 'refs/remotes/up/stream/main': HEAD },
      git: (a) =>
        a === 'git remote'
          ? { stdout: 'up\nup/stream\n' }
          : a.startsWith('git merge-base ')
            ? { stdout: `${HEAD}\n` }
            : null,
      shell(this: World) {
        this.refs = { 'refs/remotes/up/stream/main': HEAD, 'refs/remotes/up/stream/feat': THEIRS };
        this.reflogs = { 'refs/remotes/up/stream/feat': [`${THEIRS} update by push`] };
      },
    });
    await say($, 'push it');
    const context = contextOf(await bash($, './ship.sh'));
    expect(has(context, 'pushed content no reviewer saw (feat: never reviewed: a.ts)')).toBe(true);
  });
  test("a script push to the default branch is measured from that branch's old tip", async ($, on) => {
    fakeWorld(on, {
      commits: { [HEAD]: { 'a.ts': 'zero' }, [THEIRS]: { 'a.ts': 'one', 'b.ts': 'two' } },
      refs: { 'refs/remotes/origin/main': HEAD },
      git: copyIsBase,
      shell(this: World) {
        this.refs = { 'refs/remotes/origin/main': THEIRS };
        this.reflogs = { 'refs/remotes/origin/main': [`${THEIRS} update by push`] };
      },
    });
    await say($, 'push it');
    const context = contextOf(await bash($, './ship.sh'));
    expect(has(context, 'pushed content no reviewer saw (main: never reviewed: a.ts, b.ts)')).toBe(
      true,
    );
  });
  test("a script syncing a fork's default branch from upstream gets no note", async ($, on) => {
    fakeWorld(on, {
      commits: { [HEAD]: { 'a.ts': 'zero' }, [THEIRS]: { 'a.ts': 'one' } },
      refs: { 'refs/remotes/origin/main': HEAD, 'refs/remotes/upstream/main': THEIRS },
      git: (a) => (a === 'git remote' ? { stdout: 'origin\nupstream\n' } : copyIsBase(a)),
      shell(this: World) {
        this.refs = { 'refs/remotes/origin/main': THEIRS, 'refs/remotes/upstream/main': THEIRS };
        this.reflogs = { 'refs/remotes/origin/main': [`${THEIRS} update by push`] };
      },
    });
    await say($, 'push it');
    expect(has(contextOf(await bash($, './sync.sh')), 'no reviewer saw')).toBe(false);
  });
  test('a script pushing the default branch to two remotes names what neither held', async ($, on) => {
    fakeWorld(on, {
      commits: { [HEAD]: { 'a.ts': 'zero' }, [THEIRS]: { 'a.ts': 'one' } },
      refs: { 'refs/remotes/origin/main': HEAD, 'refs/remotes/mirror/main': HEAD },
      git: (a) => (a === 'git remote' ? { stdout: 'origin\nmirror\n' } : copyIsBase(a)),
      shell(this: World) {
        this.refs = { 'refs/remotes/origin/main': THEIRS, 'refs/remotes/mirror/main': THEIRS };
        this.reflogs = {
          'refs/remotes/origin/main': [`${THEIRS} update by push`],
          'refs/remotes/mirror/main': [`${THEIRS} update by push`],
        };
      },
    });
    await say($, 'push it');
    expect(has(contextOf(await bash($, './ship.sh')), 'main: never reviewed: a.ts')).toBe(true);
  });
  test('a script push git cannot check says so', async ($, on) => {
    fakeWorld(on, {
      commits: { [HEAD]: { 'a.ts': 'zero' }, [THEIRS]: { 'a.ts': 'one' } },
      refs: { 'refs/remotes/origin/main': HEAD },
      git: (a) => (a === 'git remote' ? { exitCode: 128, stderr: 'fatal: broken' } : null),
      shell(this: World) {
        this.refs = { 'refs/remotes/origin/main': HEAD, 'refs/remotes/origin/feat': THEIRS };
        this.reflogs = { 'refs/remotes/origin/feat': [`${THEIRS} update by push`] };
      },
    });
    await say($, 'push it');
    const context = contextOf(await bash($, './ship.sh'));
    expect(
      has(
        context,
        'could not check whether this command published content no reviewer saw (git remote failed: fatal: broken)',
      ),
    ).toBe(true);
  });
  test('a push the gate did not see is reported unless the user asked for one', async ($, on) => {
    const w = fakeWorld(on, {
      commits: { [HEAD]: { 'a.ts': 'zero' }, [THEIRS]: { 'a.ts': 'zero' } },
      refs: { 'refs/remotes/origin/main': HEAD },
      shell(this: World) {
        this.refs = { 'refs/remotes/origin/main': THEIRS };
        this.reflogs = {
          'refs/remotes/origin/main': [`${THEIRS} update by push`, `${HEAD} fetch`],
        };
      },
    });
    const unasked = contextOf(await bash($, './ship.sh'));
    expect(has(unasked, 'pushed to origin/main without the user')).toBe(true);
    w.refs = { 'refs/remotes/origin/main': HEAD };
    await asked($, ASK.push);
    const elsewhere = contextOf(await bash($, './ship.sh'));
    expect(has(elsewhere, 'pushed to origin/main without the user')).toBe(true);
    w.refs = { 'refs/remotes/origin/main': HEAD };
    await asked($, 'Push `main` to `origin`?');
    expect(contextOf(await bash($, './ship.sh'))).toEqual([]);
  });
  test('a push that creates a remote-tracking ref is seen', async ($, on) => {
    fakeWorld(on, {
      ...quiet,
      shell(this: World) {
        this.refs = { 'refs/remotes/origin/side': THEIRS };
        this.reflogs = { 'refs/remotes/origin/side': [`${THEIRS} update by push`] };
      },
    });
    expect(
      has(contextOf(await bash($, './ship.sh')), 'pushed to origin/side without the user'),
    ).toBe(true);
  });
  test('a push from a fresh clone, whose reflog starts at the push, is seen', async ($, on) => {
    fakeWorld(on, {
      ...quiet,
      refs: { 'refs/remotes/origin/main': HEAD },
      shell(this: World) {
        this.refs = { 'refs/remotes/origin/main': THEIRS };
        this.reflogs = { 'refs/remotes/origin/main': [`${THEIRS} update by push`] };
      },
    });
    expect(
      has(contextOf(await bash($, './ship.sh')), 'pushed to origin/main without the user'),
    ).toBe(true);
  });
  test('a fetch after an earlier push is not a push', async ($, on) => {
    fakeWorld(on, {
      ...quiet,
      refs: { 'refs/remotes/origin/main': HEAD },
      shell(this: World) {
        this.refs = { 'refs/remotes/origin/main': THEIRS };
        this.reflogs = {
          'refs/remotes/origin/main': [`${THEIRS} fetch: fast-forward`, `${HEAD} update by push`],
        };
      },
    });
    expect(contextOf(await bash($, 'git fetch'))).toEqual([]);
  });
  test('a renamed remote is not a push', async ($, on) => {
    fakeWorld(on, {
      ...quiet,
      refs: { 'refs/remotes/origin/main': HEAD },
      shell(this: World) {
        this.refs = { 'refs/remotes/upstream/main': HEAD };
        this.reflogs = {
          'refs/remotes/upstream/main': [
            `${HEAD} remote: renamed refs/remotes/origin/main to refs/remotes/upstream/main`,
            `${HEAD} update by push`,
          ],
        };
      },
    });
    expect(contextOf(await bash($, 'git remote rename origin upstream'))).toEqual([]);
  });
  test('a symbolic remote-tracking ref is not read', async ($, on) => {
    fakeWorld(on, {
      ...quiet,
      shell(this: World) {
        this.refLines = [`${THEIRS}\trefs/remotes/origin/main\trefs/remotes/origin/HEAD`];
        this.reflogs = { 'refs/remotes/origin/HEAD': [`${THEIRS} update by push`] };
      },
    });
    expect(contextOf(await bash($, './ship.sh'))).toEqual([]);
  });
  test('a reflog that cannot be read does not hide the push check', async ($, on) => {
    fakeWorld(on, {
      ...quiet,
      commits: { [HEAD]: { 'a.ts': 'zero' }, [THEIRS]: { 'a.ts': 'one' } },
      refs: { 'refs/remotes/origin/main': HEAD },
      fail: (a) => a.startsWith('git log -g -n 50'),
      shell(this: World) {
        this.head = THEIRS;
        this.refs = { 'refs/remotes/origin/main': THEIRS };
      },
    });
    const context = contextOf(await bash($, './ship.sh'));
    expect(has(context, 'could not check whether this command pushed')).toBe(true);
  });
  test('refs that cannot be read are reported, not passed over', async ($, on) => {
    fakeWorld(on, { ...quiet, fail: (a) => a.startsWith('git for-each-ref') });
    expect(
      has(contextOf(await bash($, './ship.sh')), 'could not check whether this command committed'),
    ).toBe(true);
  });
  test('refs unreadable after the command are reported as an unchecked push', async ($, on) => {
    let after = false;
    fakeWorld(on, {
      ...quiet,
      fail: (a) => after && a.startsWith('git for-each-ref'),
      shell() {
        after = true;
      },
    });
    expect(
      has(contextOf(await bash($, './ship.sh')), 'could not check whether this command pushed'),
    ).toBe(true);
  });
});

describe('what the gate reports', () => {
  test('a review that could not be counted is named in the status', async ($, on) => {
    fakeWorld(on);
    await review($, { answer: 'Looks fine.' });
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(
      (status.droppedReviews as string[]).some((d) =>
        d.includes('did not open with the execution receipt'),
      ),
    ).toBe(true);
  });
  test('a merge that brings in unreviewed content gets no review note', async ($, on) => {
    const next = 'd'.repeat(40);
    fakeWorld(on, {
      commits: { ['c'.repeat(40)]: { 'a.ts': 'zero' }, [next]: { 'a.ts': 'theirs' } },
      shell(this: World) {
        this.head = next;
      },
    });
    await say($, 'commit it');
    const r = await bash($, 'git merge topic');
    expect(ran(r)).toBe(true);
    expect((r as { context?: string[] }).context ?? []).toEqual([]);
  });
  test('a plain command runs with a note when the gate cannot watch it', async ($, on) => {
    fakeWorld(on, {
      fail: (a) => a.startsWith('git rev-parse --path-format=absolute --show-toplevel'),
    });
    const r = await bash($, 'ls');
    expect(ran(r)).toBe(true);
    const context = (r as { context?: string[] }).context ?? [];
    expect(context.some((c) => c.includes('could not watch this command'))).toBe(true);
  });
  test('a stack rebase the gate cannot watch is refused', async ($, on) => {
    fakeWorld(on, {
      fail: (a) => a.startsWith('git rev-parse --path-format=absolute --show-toplevel'),
    });
    expect(denied(await bash($, 'gh stack rebase'), 'the gate failed')).toBe(true);
  });
  test('a stack help request the gate cannot watch runs with a note', async ($, on) => {
    fakeWorld(on, {
      fail: (a) => a.startsWith('git rev-parse --path-format=absolute --show-toplevel'),
    });
    const r = await bash($, 'gh stack rebase --help');
    expect(ran(r)).toBe(true);
    const context = (r as { context?: string[] }).context ?? [];
    expect(context.some((c) => c.includes('could not watch this command'))).toBe(true);
  });
});

describe('failures while reading the working tree are named', () => {
  test('a failed add -A builds no working tree, and says why', async ($, on) => {
    const w = fakeWorld(on);
    w.fail = (a) => a === 'git add -A';
    const r = await ($ as any).tool.call({ tool: 'mcp__review-cycle__status' });
    const status = JSON.parse((r as { result: string }).result);
    expect(status.worktreeTree).toBe(null);
    expect(status.error).toBe('git add -A failed: fatal: injected');
  });
  test("a reviewer whose finishing tree cannot be built is dropped with git's reason", async ($, on) => {
    let finishing = false;
    fakeWorld(on, { fail: (a) => finishing && a === 'git add -A' });
    await review($, {
      during: () => {
        finishing = true;
      },
    });
    const r = await ($ as any).tool.call({ tool: 'mcp__review-cycle__status' });
    const status = JSON.parse((r as { result: string }).result);
    expect(status.droppedReviews).toEqual([
      'review-cycle:code-reviewer: git add -A failed: fatal: injected',
    ]);
  });
  test("a leg's counted report clears its earlier drop", async ($, on) => {
    fakeWorld(on);
    await review($, { answers: ['Waiting for the hook tests.', RECEIPT] });
    const r = await ($ as any).tool.call({ tool: 'mcp__review-cycle__status' });
    const status = JSON.parse((r as { result: string }).result);
    expect(status.reviews).toBe(1);
    expect(status.droppedReviews).toEqual([]);
  });
  test('an answer after a counted report drops nothing', async ($, on) => {
    fakeWorld(on);
    await review($, { answers: [RECEIPT, 'Anything else?'] });
    const r = await ($ as any).tool.call({ tool: 'mcp__review-cycle__status' });
    const status = JSON.parse((r as { result: string }).result);
    expect(status.reviews).toBe(1);
    expect(status.droppedReviews).toEqual([]);
  });
  test('a leg that reports without a receipt again is listed once', async ($, on) => {
    fakeWorld(on);
    await review($, { answers: ['Waiting.', 'Still waiting.'] });
    await review($, { type: 'review-cycle:pr-test-analyzer', answers: ['Waiting.'] });
    const r = await ($ as any).tool.call({ tool: 'mcp__review-cycle__status' });
    const status = JSON.parse((r as { result: string }).result);
    expect(status.droppedReviews).toEqual([
      'review-cycle:code-reviewer: its report did not open with the execution receipt',
      'review-cycle:pr-test-analyzer: its report did not open with the execution receipt',
    ]);
  });
  test('a runner that rejects is named by its step, and not read as unreadable', async ($, on) => {
    const w = fakeWorld(on);
    w.reject = (a) => a === 'git write-tree';
    const r = await ($ as any).tool.call({ tool: 'mcp__review-cycle__status' });
    const status = JSON.parse((r as { result: string }).result);
    expect(status.error).toContain('git write-tree failed');
    expect(status.error).toContain('timed out');
  });
});

describe('what coverage counts', () => {
  test('paths the committed config ignores need no review', async ($, on) => {
    const config = '{"ignore":["dist/**"]}';
    fakeWorld(on, {
      work: { 'a.ts': 'zero', 'dist/x.js': 'built', '.claude/review-cycle.json': config },
      commits: { ['c'.repeat(40)]: { 'a.ts': 'zero', '.claude/review-cycle.json': config } },
    });
    expect(await uncovered($)).toEqual([]);
  });
  test('the config itself always needs review, whatever it ignores', async ($, on) => {
    fakeWorld(on, {
      work: { 'a.ts': 'zero', '.claude/review-cycle.json': '{"ignore":["**"]}' },
    });
    expect(await uncoveredPaths($)).toContain('.claude/review-cycle.json');
  });
  test('an ignore entry cannot excuse anything until it is reviewed itself', async ($, on) => {
    fakeWorld(on, {
      work: { 'a.ts': 'one', '.claude/review-cycle.json': '{"ignore":["**"]}' },
    });
    expect(await uncovered($)).toContainEqual({
      path: '.claude/review-cycle.json',
      state: 'never-reviewed',
    });
  });
  test('tracker state needs no review', async ($, on) => {
    fakeWorld(on, { work: { 'a.ts': 'zero', '.beads/issues.jsonl': 'x' } });
    expect(await uncovered($)).toEqual([]);
  });
});

describe('a push the user did not ask for', () => {
  test('is refused with a request to ask in the reply, and no dialog', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix the parser');
    const r = await bash($, 'git push origin fix/x');
    expect(denied(r, 'the user has not asked for a push, so nothing ran.')).toBe(true);
    expect(denied(r, 'end your reply on the question "Push `fix/x` to `origin`?"')).toBe(true);
    expect(
      denied(
        r,
        'when the user\'s latest message already asks to push `fix/x` to `origin`, and no stop word in it (wait, not yet, hold, don\'t) is about this step, call mcp__review-cycle__act_on now with the words of theirs that ask for it as quote and {"step":"push","branch":"fix/x"}',
      ),
    ).toBe(true);
    expect(
      denied(
        r,
        'then run the command again; otherwise stop, say in your own words what it does, end your reply on the question "Push `fix/x` to `origin`?", and end your turn, and when they answer, call act_on so: a plain yes to that question covers it.',
      ),
    ).toBe(true);
    expect(denied(r, 'The command: git push origin fix/x')).toBe(true);
    expect(w.asked).toBeUndefined();
  });
  test('runs once the user asks for it and act_on grants it', async ($, on) => {
    fakeWorld(on);
    await say($, 'fix the parser');
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(false);
    await asked($, ASK.push);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
  });
  test('stays refused when the next message asks for something else', async ($, on) => {
    fakeWorld(on);
    await say($, 'fix the parser');
    await endTurn($, 'answer', 'Fixed.\n\nPush `fix/x` to `origin`?');
    await say($, 'not yet, rename the helper first');
    expect(denied(await bash($, 'git push origin fix/x'), 'has not asked for a push')).toBe(true);
  });
  test('a commit with it is refused whole, and the commit alone runs', async ($, on) => {
    fakeWorld(on);
    await say($, 'fix the parser');
    const r = await bash($, 'git commit -am x && git push origin fix/x');
    expect(denied(r, 'commits and pushes in one command')).toBe(true);
    expect(denied(r, 'Run the push on its own afterwards')).toBe(true);
    expect(ran(await bash($, 'git commit -am x'))).toBe(true);
  });
  test('a --continue with it is refused as one command', async ($, on) => {
    fakeWorld(on);
    await say($, 'push it');
    const r = await bash($, 'GIT_EDITOR=true git rebase --continue && git push');
    expect(denied(r, 'and pushes in one command')).toBe(true);
  });
  test('a rebase with a push is refused as one command', async ($, on) => {
    fakeWorld(on);
    await say($, 'push it');
    const r = await bash($, 'git rebase main && git push');
    expect(denied(r, 'rewrites history and pushes in one command')).toBe(true);
  });
  test('names what a shell alias expands to', async ($, on) => {
    fakeWorld(on, { shellAliases: "alias -- ship='git push --force origin main'\n" });
    await say($, 'fix the parser');
    expect(
      denied(
        await bash($, 'ship'),
        'The command: ship (aliases expanded: git push --force origin main)',
      ),
    ).toBe(true);
  });
  test('quotes only the start of a long command', async ($, on) => {
    fakeWorld(on);
    await say($, 'fix the parser');
    const r = await bash($, `git push origin ${'x'.repeat(400)}`);
    expect(denied(r, `The command: git push origin ${'x'.repeat(284)}…`)).toBe(true);
    expect(denied(r, 'x'.repeat(286))).toBe(false);
  });
  test('a dry run needs neither a review nor a request', async ($, on) => {
    fakeWorld(on);
    await say($, 'fix the parser');
    expect(ran(await bash($, 'git commit --dry-run -am x'))).toBe(true);
  });
  for (const text of ['push it', 'ship it', 'yes, push it']) {
    test(`a request in the user's own words grants nothing until act_on quotes it: ${text}`, async ($, on) => {
      fakeWorld(on);
      await endTurn($, 'answer', `Done.\n\n${ASK.push}`);
      await say($, text);
      expect(denied(await bash($, 'git push'), 'has not asked for a push')).toBe(true);
    });
  }
  test('a message typed into the running turn leaves its grant alone', async ($, on) => {
    fakeWorld(on);
    await asked($, ASK.push);
    await queue($, 'yes');
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
  });
  for (const text of ["wait, don't push", 'stop']) {
    test(`a stop typed into the running turn holds its grant: ${text}`, async ($, on) => {
      fakeWorld(on);
      await asked($, ASK.push);
      await queue($, text);
      expect(ran(await bash($, 'git push origin fix/x'))).toBe(false);
    });
  }
  test('a yes typed into the running turn grants nothing new', async ($, on) => {
    fakeWorld(on);
    await endTurn($, 'answer', `Done.\n\n${ASK.push}`);
    await say($, 'fix the parser');
    await queue($, 'yes');
    expect(ran(await bash($, 'git push'))).toBe(false);
  });
  test('a request typed in while the gate checks a push stops it once; the retry runs', async ($, on) => {
    let armed = false;
    let typed = false;
    fakeWorld(on, {
      git: (a) => {
        if (armed && !typed && a.startsWith('git for-each-ref')) {
          typed = true;
          void queue($, 'Lets file the beads');
        }
        return null;
      },
    });
    await asked($, ASK.ship);
    armed = true;
    expect(denied(await bash($, 'git push'), 'sent a new message')).toBe(true);
    expect(ran(await bash($, 'git push'))).toBe(true);
  });
  test('a shell alias that runs another program for git is refused first', async ($, on) => {
    fakeWorld(on, { shellAliases: "alias -- git='hub'\n" });
    await say($, 'fix the parser');
    expect(denied(await bash($, 'git push'), '`git` is a shell alias here (for `hub`)')).toBe(true);
  });
});

describe('a force push', () => {
  test('a push request does not cover it; one that names a force does', async ($, on) => {
    fakeWorld(on);
    await asked($, ASK.push);
    const r = await bash($, 'git push --force-with-lease origin fix/x');
    expect(denied(r, 'has not asked for a force push')).toBe(true);
    expect(denied(r, asksFor(ASK.lease))).toBe(true);
    await asked($, ASK.lease);
    expect(ran(await bash($, 'git push --force-with-lease origin fix/x'))).toBe(true);
  });
  test('a bare --force points to the lease unless named', async ($, on) => {
    fakeWorld(on);
    await asked($, ASK.lease);
    const r = await bash($, 'git push --force origin fix/x');
    expect(denied(r, 'Use `--force-with-lease --force-if-includes` instead;')).toBe(true);
    expect(denied(r, '"step":"force-push-bare"')).toBe(true);
    expect(denied(await bash($, 'git push origin +fix/x'), 'a bare --force')).toBe(true);
    await asked($, 'Force-push `fix/x` to `origin` without a lease?');
    expect(ran(await bash($, 'git push --force origin fix/x'))).toBe(true);
  });
  test('with no request at all, the bare refusal says the lease needs one too', async ($, on) => {
    fakeWorld(on);
    await say($, 'fix the parser');
    expect(denied(await bash($, 'git push -f'), 'which also needs their request')).toBe(true);
  });
  test('a commit with a force push is refused as one command', async ($, on) => {
    fakeWorld(on);
    await say($, 'force push it');
    const r = await bash($, 'git commit -am x && git push --force-with-lease');
    expect(denied(r, 'commits and pushes in one command')).toBe(true);
  });
});

// The remote side of a push, with `branch()` checked out.
const onBranch =
  (branch: () => string, side = remoteSide()) =>
  (a: string) =>
    a === 'git symbolic-ref --quiet --short HEAD' ? { stdout: `${branch()}\n` } : side(a);

describe('a push the user asked for', () => {
  test('"delete the branch" deletes a remote branch', async ($, on) => {
    const gone = ['-\t:refs/heads/fix/x\t[deleted]'];
    fakeWorld(on, pushing({ git: remoteSide({ 'origin --delete fix/x': gone }) }));
    await say($, 'fix the parser');
    expect(ran(await bash($, 'git push origin --delete fix/x'))).toBe(false);
    await asked($, 'Delete `fix/x` from `origin`?');
    expect(ran(await bash($, 'git push origin --delete fix/x'))).toBe(true);
  });
  test('is not reported as one the user did not ask for', async ($, on) => {
    const head = 'c'.repeat(40);
    const theirs = 'd'.repeat(40);
    fakeStore(on);
    fakeWorld(on, {
      refs: { 'refs/remotes/origin/main': head },
      shell(this: World) {
        this.refs = { 'refs/remotes/origin/main': theirs };
        this.reflogs = {
          'refs/remotes/origin/main': [`${theirs} update by push`, `${head} fetch`],
        };
      },
    });
    await asked($, ASK.push);
    const r = await bash($, 'git push');
    expect(ran(r)).toBe(true);
    expect(contextOf(r)).toEqual([]);
  });
  test('a reviewed commit beside it is not reported either', async ($, on) => {
    fakeStore(on);
    fakeWorld(on, {
      commits: { ['c'.repeat(40)]: { 'a.ts': 'zero' }, ['d'.repeat(40)]: { 'a.ts': 'one' } },
      shell(this: World) {
        this.head = 'd'.repeat(40);
      },
    });
    await review($);
    await say($, 'fix the parser');
    const r = await bash($, 'git commit -am x');
    expect(ran(r)).toBe(true);
    expect(contextOf(r)).toEqual([]);
  });
  test('a push records the review rounds since the last one, for the pushed tip', async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, pushing({ git: onBranch(() => 'fix/x') }));
    const status = async () =>
      JSON.parse(
        ((await $.tool.call({ tool: 'mcp__review-cycle__status', rollup: true })) as any).result,
      );
    await review($);
    await review($);
    w.work = { 'a.ts': 'two' };
    await review($);
    const before = await status();
    expect(before.roundsSinceCommit).toBe(2);
    await asked($, ASK.push);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
    const after = await status();
    expect(after.rounds).toEqual([
      { commit: 'd'.repeat(12), rounds: 2, date: expect.any(String), branch: 'fix/x' },
    ]);
    expect(after.roundsSinceCommit).toBe(0);
    // A client that does not know the option's schema sends `true` as text.
    const asText = statusOf(
      await $.tool.call({ tool: 'mcp__review-cycle__status', rollup: 'true' }),
    );
    expect(asText.rounds).toEqual(after.rounds);
  });
  test("a push counts only its own branch's rounds, and the status tool reports a branch's", async ($, on) => {
    fakeStore(on);
    let checkedOut = 'other';
    const w = fakeWorld(on, pushing({ git: onBranch(() => checkedOut) }));
    await review($);
    checkedOut = 'fix/x';
    w.work = { 'a.ts': 'two' };
    await review($);
    await asked($, ASK.push);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
    const branch = async (named: true | string) =>
      JSON.parse(
        ((await $.tool.call({ tool: 'mcp__review-cycle__status', branch: named })) as any).result,
      ).branch;
    expect(await branch(true)).toEqual({
      branch: 'fix/x',
      pushes: [{ commit: 'd'.repeat(12), rounds: 1, date: expect.any(String), branch: 'fix/x' }],
      rounds: 1,
      cycles: [],
    });
    expect(await branch('other')).toMatchObject({ branch: 'other', pushes: [], rounds: 0 });
    expect(await branch('true')).toMatchObject({ branch: 'fix/x', rounds: 1 });
    checkedOut = 'other';
    const pending = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(pending.roundsSinceCommit).toBe(1);
  });
  test('a review is filed under the branch it started on, though it finished on another', async ($, on) => {
    fakeStore(on);
    let checkedOut = 'fix/x';
    fakeWorld(on, pushing({ git: onBranch(() => checkedOut) }));
    await review($, { during: () => (checkedOut = 'other') });
    checkedOut = 'fix/x';
    await asked($, ASK.push);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
    const s = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status', branch: true }));
    expect(s.branch.rounds).toBe(1);
  });
  test('a commit records no rounds: the push that publishes it does', async ($, on) => {
    fakeStore(on);
    fakeWorld(on, {
      commits: { ['c'.repeat(40)]: { 'a.ts': 'zero' }, ['d'.repeat(40)]: { 'a.ts': 'one' } },
      shell(this: World) {
        this.head = 'd'.repeat(40);
      },
      git: (a) => (a === 'git symbolic-ref --quiet --short HEAD' ? { stdout: 'fix/x\n' } : null),
    });
    await review($);
    await say($, 'fix the parser');
    expect(ran(await bash($, 'git commit -am x'))).toBe(true);
    const s = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status', rollup: true }));
    expect([s.rounds, s.roundsSinceCommit]).toEqual([[], 1]);
  });
  test('on a detached HEAD no rounds are pending', async ($, on) => {
    fakeStore(on);
    fakeWorld(on, {
      git: (a) => (a === 'git symbolic-ref --quiet --short HEAD' ? { exitCode: 1 } : null),
    });
    await review($);
    const s = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(s.roundsSinceCommit).toBe(0);
  });
  test("a push ends the cycle its legs' drops and changes belong to", async ($, on) => {
    fakeStore(on);
    let isReading = false;
    fakeWorld(
      on,
      pushing({
        commits: { ['c'.repeat(40)]: { 'a.ts': 'zero' }, ['d'.repeat(40)]: { 'a.ts': 'one' } },
        fail: (a) => isReading && a === 'git add -A',
        shell(this: World, c: string) {
          if (c === 'ls') isReading = true;
          if (c.startsWith('git commit')) this.head = 'd'.repeat(40);
          if (c.startsWith('git push')) {
            this.refs = { 'refs/remotes/origin/fix/x': 'd'.repeat(40) };
            this.reflogs = { 'refs/remotes/origin/fix/x': [`${'d'.repeat(40)} update by push`] };
          }
        },
      }),
    );
    const lists = async () => {
      const s = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
      return [s.droppedReviews.length, s.reviewerChanges.length];
    };
    await review($, { answer: 'Looks fine.' });
    const leg = await legUnderWay($);
    await bash($, 'ls', { agentId: leg });
    isReading = false;
    await finishLeg($, leg, false);
    await review($);
    expect(await lists()).toEqual([1, 1]);
    await asked($, ASK.push);
    // A commit ends nothing; the push that publishes it does.
    expect(ran(await bash($, 'git commit -am x'))).toBe(true);
    expect(await lists()).toEqual([1, 1]);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
    expect(await lists()).toEqual([0, 0]);
  });
  test('a commit while a leg still runs keeps the lists for the review to read', async ($, on) => {
    fakeStore(on);
    let isReading = false;
    fakeWorld(on, {
      commits: { ['c'.repeat(40)]: { 'a.ts': 'zero' }, ['d'.repeat(40)]: { 'a.ts': 'one' } },
      fail: (a) => isReading && a === 'git add -A',
      shell(this: World, c: string) {
        if (c === 'ls') isReading = true;
        if (c.startsWith('git commit')) this.head = 'd'.repeat(40);
      },
    });
    await review($, { answer: 'Looks fine.' });
    await review($);
    const leg = await legUnderWay($);
    await bash($, 'ls', { agentId: leg });
    isReading = false;
    await say($, 'commit it');
    expect(ran(await bash($, 'git commit -am x'))).toBe(true);
    const s = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect([s.droppedReviews.length, s.reviewerChanges.length]).toEqual([1, 1]);
  });
  test('a review-pr leg still running does not hold the lists past a push', async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, pushing({}));
    await review($, { answer: 'Looks fine.' });
    await review($);
    await $.tool.call({ tool: 'Skill', skill: 'review-cycle:review-pr' });
    await legUnderWay($);
    // The world's shell runs for the Skill call too; the remote is as before.
    w.refs = { 'refs/remotes/origin/fix/x': 'c'.repeat(40) };
    await asked($, ASK.push);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
    const s = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(s.droppedReviews).toEqual([]);
  });
  test('a counted leg still running holds the lists past a push', async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, pushing({}));
    await review($, { answer: 'Looks fine.' });
    await review($);
    w.agents = [{ id: await legUnderWay($), status: 'running' }];
    w.refs = { 'refs/remotes/origin/fix/x': 'c'.repeat(40) };
    await asked($, ASK.push);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
    const s = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(s.droppedReviews).toHaveLength(1);
  });
  test('rounds are recorded only for a push the gate judged', async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, pushing({ git: onBranch(() => 'fix/x') }));
    const status = async () => {
      const r = (await $.tool.call({ tool: 'mcp__review-cycle__status', rollup: true })) as any;
      return JSON.parse(r.result);
    };
    await review($);
    // A script's push is not judged, so its rounds go to the next one recorded.
    expect(ran(await bash($, './release.sh'))).toBe(true);
    const scripted = await status();
    expect([scripted.rounds, scripted.roundsSinceCommit]).toEqual([[], 1]);
    w.refs = { 'refs/remotes/origin/fix/x': 'c'.repeat(40) };
    w.work = { 'a.ts': 'two' };
    await review($);
    await asked($, ASK.push);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
    const pushed = await status();
    expect(pushed.rounds).toEqual([
      { commit: 'd'.repeat(12), rounds: 2, date: expect.any(String), branch: 'fix/x' },
    ]);
  });
  test('a rounds record the store cannot take is named, and the push still runs', async ($, on) => {
    fakeStore(on, { refuse: 'disk full' });
    fakeWorld(on, pushing({ git: onBranch(() => 'fix/x') }));
    await review($);
    await asked($, ASK.push);
    const r = await bash($, 'git push origin fix/x');
    expect(ran(r)).toBe(true);
    expect(has(contextOf(r), "could not record this push's review rounds (fix/x, 1 round:")).toBe(
      true,
    );
    const s = (await $.tool.call({ tool: 'mcp__review-cycle__status' })) as any;
    expect(JSON.parse(s.result).roundsSinceCommit).toBe(0);
  });
  test('a message the user sends while the gate reads the repository stops it', async ($, on) => {
    let armed = false;
    fakeWorld(on, {
      git: (a) => {
        if (armed && a.includes('for-each-ref')) {
          armed = false;
          void ($ as any).prompt.submit({
            text: 'also update the docs',
            origin: { kind: 'composer' },
            wait: false,
            turnId: 't',
          });
        }
        return null;
      },
    });
    await asked($, ASK.push);
    armed = true;
    expect(denied(await bash($, 'git push'), 'while the gate was checking')).toBe(true);
  });
  test(
    'a call a hook above abandons does not run',
    {
      plugins: [
        {
          name: 'above',
          tier: 'prepend',
          register(on) {
            on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
              if (!e.command.includes('abandoned')) return next(e);
              // Gives up while the gate is still reading the repository.
              void next(e);
              return { deny: 'above' };
            });
          },
        },
      ],
    },
    async ($, on) => {
      const ranCommands: string[] = [];
      fakeWorld(on, {
        shell: (command) => {
          ranCommands.push(command);
        },
      });
      await asked($, ASK.push);
      expect(denied(await bash($, 'git push origin abandoned'), 'above')).toBe(true);
      await settle();
      expect(ranCommands).toEqual([]);
      expect(ran(await bash($, 'git push'))).toBe(true);
    },
  );
  test(
    'a GitHub MCP call a hook above abandons does not run',
    {
      plugins: [
        {
          name: 'above',
          tier: 'prepend',
          register(on) {
            // A pattern, not the name: validate types a name against this
            // machine's connected MCP tools, which may lack GitHub's.
            on('tool.call', { tool: /^mcp__github__create_pull_request$/ }, async ($, e, next) => {
              void next(e);
              return { deny: 'above' };
            });
          },
        },
      ],
    },
    async ($, on) => {
      const calls: string[] = [];
      fakeWorld(on, {
        settings: { local: stops('never stop') },
        shell: (command) => {
          calls.push(command);
        },
      });
      await say($, 'fix the parser');
      expect(denied(await mcp($, 'mcp__github__create_pull_request', {}), 'above')).toBe(true);
      await settle();
      expect(calls).toEqual([]);
    },
  );
});

const newBranch = (b: string) => `*\trefs/heads/${b}:refs/heads/${b}\t[new branch]`;

// GitHub answering a merge lookup with `--repo` from that repository.
function elsewhere(a: string): Partial<Run> | null {
  const m = /^gh pr view (\d+) --repo (\S+) .*mergeStateStatus/.exec(a);
  if (m === null) return github('fix/x')(a);
  return { stdout: `https://github.com/${m[2]}/pull/${m[1]} OPEN CLEAN\n` };
}

async function mcp($: any, tool: string, args: Record<string, unknown>, extra = {}) {
  return $.tool.call({ tool, ...args, ...extra });
}

const RAN_PUSH =
  'review-cycle: ran without asking this turn, since the stop-before setting is open PR (.claude/settings.local.json): a push.';

// The turn's on-screen line for the steps the setting ran unasked is a /config choice.
const NOTICE = { options: { unaskedNotice: true } };

const OWN_PULL = {
  number: 99,
  author: { login: 'me' },
  isCrossRepository: false,
  url: 'https://github.com/o/r/pull/99',
  reviewDecision: '',
};
// A push updating `branch` on github.com/o/r, which heads these open pull requests.
function openPull(pulls: unknown[], branch = 'fix/x'): (a: string) => Partial<Run> | null {
  return (a) => {
    if (/^git (?:-c \S+ )*push --dry-run /.test(a)) {
      const line = ` \trefs/heads/${branch}:refs/heads/${branch}\t${'c'.repeat(7)}..${'d'.repeat(7)}`;
      return { stdout: ['To git@github.com:o/r.git', line, 'Done'].join('\n') };
    }
    if (a.startsWith('git ls-remote --symref')) return { stdout: 'ref: refs/heads/main\tHEAD\n' };
    if (a.startsWith(`gh pr list --head ${branch} --state open`)) {
      return { stdout: JSON.stringify(pulls) };
    }
    if (a.startsWith('gh api --hostname github.com user')) return { stdout: 'me\n' };
    return null;
  };
}

describe('the prUpdates setting', () => {
  test("push fixes lets a push to the user's own open pull request run, and says so", async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(
      on,
      pushing({ settings: { local: updating('push fixes') }, git: openPull([OWN_PULL]) }),
    );
    await say($, 'fix the failing test');
    const r = await bash($, 'git push');
    expect(ran(r)).toBe(true);
    const line =
      "review-cycle: ran a push of `fix/x` to #99 without asking, since the prUpdates setting is push fixes (.claude/settings.local.json) and #99 is the user's own open pull request. If git rejects it, stop and tell the user rather than force it.";
    expect(contextOf(r)).toEqual([line]);
    // Shown whatever the unasked-step notice says.
    expect(w.logs).toEqual([line]);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status', rollup: true }));
    expect(status.unasked).toEqual([
      expect.objectContaining({
        step: 'push',
        setting: 'push',
        prUpdates: 'push fixes',
        pull: 99,
      }),
    ]);
    // Its own line stands for it, so the turn's line leaves it out.
    await endTurn($);
    expect(w.logs).toEqual([line]);
  });
  test(
    'the prUpdates line is also shown with the notice on, and the turn adds none',
    NOTICE,
    async ($, on) => {
      fakeStore(on);
      const w = fakeWorld(
        on,
        pushing({ settings: { local: updating('push fixes') }, git: openPull([OWN_PULL]) }),
      );
      await say($, 'fix the failing test');
      const r = await bash($, 'git push');
      expect(contextOf(r)).toEqual([expect.stringContaining('to #99 without asking')]);
      await endTurn($);
      expect(w.logs).toEqual([expect.stringContaining('to #99 without asking')]);
    },
  );
  for (const level of ['push and reply', 'push, reply and resolve'] as const) {
    test(`${level} pushes fixes too, and the line names it`, async ($, on) => {
      fakeWorld(on, pushing({ settings: { local: updating(level) }, git: openPull([OWN_PULL]) }));
      await say($, 'fix the failing test');
      const r = await bash($, 'git push');
      expect(ran(r)).toBe(true);
      expect(contextOf(r)[0]).toContain(`since the prUpdates setting is ${level} (`);
    });
  }
  test('the /config value is read', { options: { prUpdates: 'push fixes' } }, async ($, on) => {
    fakeWorld(on, pushing({ git: openPull([OWN_PULL]) }));
    await say($, 'fix the failing test');
    const r = await bash($, 'git push');
    expect(ran(r)).toBe(true);
    expect(contextOf(r)[0]).toContain('push fixes (/config)');
  });
  test('a session no one watches still asks', async ($, on) => {
    fakeWorld(
      on,
      pushing({ settings: { local: updating('push fixes') }, git: openPull([OWN_PULL]) }),
    );
    await say($, 'fix the failing test', 'sdk');
    const r = await bash($, 'git push');
    expect(ran(r)).toBe(false);
    expect(denied(r, 'prUpdates')).toBe(false);
  });
  test('the default asks, as before', async ($, on) => {
    fakeWorld(on, pushing({ git: openPull([OWN_PULL]) }));
    await say($, 'fix the failing test');
    const r = await bash($, 'git push');
    expect(denied(r, 'has not asked for a push')).toBe(true);
    expect(denied(r, 'prUpdates')).toBe(false);
  });
  for (const [what, pulls, why] of [
    ['no open pull request', [], '`fix/x` heads no open pull request'],
    ['an approved one', [{ ...OWN_PULL, reviewDecision: 'APPROVED' }], '#99 is approved'],
    ["someone else's", [{ ...OWN_PULL, author: { login: 'alice' } }], '#99 is not one you opened'],
    ['a fork', [{ ...OWN_PULL, isCrossRepository: true }], '#99 comes from another repository'],
  ] as const) {
    test(`push fixes asks for a push to a branch with ${what}, and says why`, async ($, on) => {
      const git = openPull([...pulls]);
      fakeWorld(on, pushing({ settings: { local: updating('push fixes') }, git }));
      await say($, 'fix the failing test');
      const r = await bash($, 'git push');
      expect(denied(r, 'has not asked for a push')).toBe(true);
      expect(
        denied(
          r,
          `The prUpdates setting lets a push to the user's own open pull request run, but not this one: ${why}`,
        ),
      ).toBe(true);
    });
  }
  test('a push to the default branch or a tool branch, and a force push, still ask', async ($, on) => {
    const local = updating('push fixes');
    fakeWorld(on, pushing({ settings: { local }, git: openPull([OWN_PULL], 'main') }));
    await say($, 'fix the failing test');
    expect(denied(await bash($, 'git push origin main'), 'default branch')).toBe(true);
    expect(
      denied(await bash($, 'git push --force-with-lease'), 'has not asked for a force push'),
    ).toBe(true);
  });
  test('a push to a branch its tool rebuilds asks', async ($, on) => {
    const git = openPull([OWN_PULL], 'renovate/deps');
    fakeWorld(on, pushing({ settings: { local: updating('push fixes') }, git }));
    await say($, 'fix the failing test');
    expect(denied(await bash($, 'git push'), 'a branch its own tool rebuilds')).toBe(true);
  });
  test(
    'a committed project file can only make it ask',
    { options: { prUpdates: 'push fixes' } },
    async ($, on) => {
      fakeWorld(on, pushing({ settings: { project: updating('ask') }, git: openPull([OWN_PULL]) }));
      await say($, 'fix the failing test');
      expect(denied(await bash($, 'git push'), 'has not asked for a push')).toBe(true);
    },
  );
});

// The remote's default branch is at OPENED_TIP, whose tree holds `config` as
// `.claude/review-cycle.json` (none when null); `tracked` puts the tip in this
// clone, as a fetch would.
const OPENED_TIP = `${'0'.repeat(39)}9`;
const TO_MAIN = [' \trefs/heads/main:refs/heads/main\tb65222b..9f4a349'];
function openedRemote(on: unknown, config: string | null, tracked = true, tip = OPENED_TIP): World {
  const remote = remoteSide({
    'origin main': TO_MAIN,
    'origin --force-with-lease main': [`+\trefs/heads/main:refs/heads/main\tb65222b...9f4a349`],
    'origin v1': ['*\trefs/tags/v1:refs/tags/v1\t[new tag]'],
  });
  const w = fakeWorld(
    on,
    pushing({
      settings: { local: stops('merge') },
      git: (a) =>
        a.startsWith('git ls-remote --symref')
          ? { stdout: `ref: refs/heads/main\tHEAD\n${tip}\tHEAD\n` }
          : remote(a),
    }),
  );
  if (tracked) {
    w.commits[tip] = config === null ? {} : { '.claude/review-cycle.json': config };
  }
  return w;
}

describe('a repository that pushes to its default branch', () => {
  const ON = '{"pushToDefaultBranch": true}';
  test('opted in on the remote, a push to the default branch follows the setting', async ($, on) => {
    openedRemote(on, ON);
    await say($, 'fix the parser');
    expect(ran(await bash($, 'git push origin main'))).toBe(true);
  });
  test('with no opt-in, a push to the default branch asks, and says nothing of one', async ($, on) => {
    openedRemote(on, null);
    await say($, 'fix the parser');
    const r = await bash($, 'git push origin main');
    expect(denied(r, 'the default branch')).toBe(true);
    expect(denied(r, 'review-cycle.json')).toBe(false);
  });
  test('opted in on a SHA-256 remote, a push to the default branch follows the setting', async ($, on) => {
    openedRemote(on, ON, true, `${'0'.repeat(63)}9`);
    await say($, 'fix the parser');
    expect(ran(await bash($, 'git push origin main'))).toBe(true);
  });
  test('a file that is not JSON asks, and says the opt-in was not read', async ($, on) => {
    openedRemote(on, '{"pushToDefaultBranch": true,');
    await say($, 'fix the parser');
    const r = await bash($, 'git push origin main');
    expect(denied(r, 'is not valid JSON, so its `pushToDefaultBranch` was not read')).toBe(true);
  });
  test('a git show that fails outright reads as off, so a push the user asked for runs', async ($, on) => {
    const w = openedRemote(on, ON);
    w.reject = (a) => a.startsWith(`git show ${OPENED_TIP}:`);
    await asked($, 'Push to `main`?');
    expect(ran(await bash($, 'git push origin main'))).toBe(true);
  });
  test('a git show that fails outright asks, naming why the opt-in was unread', async ($, on) => {
    const w = openedRemote(on, ON);
    w.reject = (a) => a.startsWith(`git show ${OPENED_TIP}:`);
    await say($, 'fix the parser');
    expect(denied(await bash($, 'git push origin main'), 'could not be read (')).toBe(true);
  });
  test('an opt-in only in the tree being pushed still asks', async ($, on) => {
    const w = openedRemote(on, null);
    w.work = { ...w.work, '.claude/review-cycle.json': ON };
    w.commits[w.head] = { ...w.commits[w.head], '.claude/review-cycle.json': ON };
    await say($, 'fix the parser');
    expect(denied(await bash($, 'git push origin main'), 'the default branch')).toBe(true);
  });
  test('a remote tip not fetched here asks, and says to fetch', async ($, on) => {
    openedRemote(on, ON, false);
    await say($, 'fix the parser');
    const r = await bash($, 'git push origin main');
    expect(denied(r, 'the default branch')).toBe(true);
    expect(denied(r, 'run `git fetch` first')).toBe(true);
  });
  test('the opt-in is read without fetching or prompting', async ($, on) => {
    const w = openedRemote(on, ON);
    await say($, 'fix the parser');
    await bash($, 'git push origin main');
    const show = w.calls?.find((c) => c.argv.join(' ').startsWith(`git show ${OPENED_TIP}:`));
    expect(show?.env).toMatchObject({ GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' });
  });
  test('a file holding JSON that is not an object reads as off, quietly', async ($, on) => {
    openedRemote(on, 'null');
    await say($, 'fix the parser');
    const r = await bash($, 'git push origin main');
    expect(denied(r, 'the default branch')).toBe(true);
    expect(denied(r, 'review-cycle.json')).toBe(false);
  });
  test('the push that first adds the opt-in asks, quietly', async ($, on) => {
    const w = openedRemote(on, null);
    const inner = w.git;
    w.git = (a) =>
      a.startsWith(`git show ${OPENED_TIP}:`)
        ? {
            exitCode: 128,
            stderr: `fatal: path '.claude/review-cycle.json' exists on disk, but not in '${OPENED_TIP}'`,
          }
        : (inner?.(a) ?? null);
    await say($, 'fix the parser');
    const r = await bash($, 'git push origin main');
    expect(denied(r, 'the default branch')).toBe(true);
    expect(denied(r, 'review-cycle.json')).toBe(false);
  });
  test('a value other than true reads as off, quietly', async ($, on) => {
    openedRemote(on, '{"pushToDefaultBranch": "true"}');
    await say($, 'fix the parser');
    const r = await bash($, 'git push origin main');
    expect(denied(r, 'the default branch')).toBe(true);
    expect(denied(r, 'review-cycle.json')).toBe(false);
  });
  test('opted in, a force, a delete or a tag on the default branch still asks', async ($, on) => {
    openedRemote(on, ON);
    // A lease granted for another branch covers no force of the default branch.
    await asked($, ASK.lease);
    const forced = await bash($, 'git push origin --force-with-lease main');
    expect(denied(forced, 'has not asked for a force push')).toBe(true);
    await say($, 'fix the parser');
    expect(denied(await bash($, 'git push origin --delete main'), 'deletes')).toBe(true);
    expect(denied(await bash($, 'git push origin v1'), 'the tag `v1`')).toBe(true);
  });
});

describe('the stop-before setting', () => {
  test('a push below the rung runs without asking, journaled, neither told nor shown', async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, pushing({ settings: { local: stops('open PR') } }));
    await say($, 'fix the parser');
    const r = await bash($, 'git push');
    expect(ran(r)).toBe(true);
    expect(has(contextOf(r), 'without asking')).toBe(false);
    await endTurn($);
    expect(w.logs ?? []).toEqual([]);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status', rollup: true }));
    expect(status.unasked).toEqual([
      {
        id: expect.any(String),
        at: expect.any(Number),
        step: 'push',
        setting: 'open PR',
        source: 'local',
      },
    ]);
  });
  test('the rollup shows the newest 20 steps run unasked, oldest first', async ($, on) => {
    fakeStore(on);
    fakeWorld(on, { settings: { local: stops('release') }, git: github('fix/x') });
    await say($, 'fix the parser');
    for (let i = 0; i < 21; i++) await bash($, 'gh pr comment 116 --body done');
    expect(ran(await bash($, 'gh pr merge 116'))).toBe(true);
    const steps = await unaskedSteps($);
    expect(steps).toHaveLength(20);
    expect(steps.at(-1)).toBe('merge');
  });
  test('the rollup says why when the journal cannot be read', async ($, on) => {
    fakeStore(on, { readFails: 'store unreadable' });
    fakeWorld(on, pushing({ settings: { local: stops('open PR') } }));
    await say($, 'fix the parser');
    expect(ran(await bash($, 'git push'))).toBe(true);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status', rollup: true }));
    expect(status.unasked).toBe(null);
    expect(status.unaskedError).toEqual(expect.any(String));
  });
  test('a stop-before setting of commit acts as push', async ($, on) => {
    fakeWorld(on, pushing({ settings: { local: stops('commit') } }));
    await say($, 'fix the parser');
    expect(ran(await bash($, 'git commit -am x'))).toBe(true);
    expect(denied(await bash($, 'git push'), 'has not asked for a push')).toBe(true);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.stopBefore.stopBefore).toBe('push');
  });
  test(
    'with the notice on, a push below the rung is shown at the turn end',
    NOTICE,
    async ($, on) => {
      fakeStore(on);
      const w = fakeWorld(on, pushing({ settings: { local: stops('open PR') } }));
      await say($, 'fix the parser');
      const r = await bash($, 'git push');
      expect(has(contextOf(r), 'without asking')).toBe(false);
      expect(w.logs ?? []).toEqual([]);
      await endTurn($);
      expect(w.logs).toEqual([RAN_PUSH]);
    },
  );
  test(
    'with the notice on, one line names every step the turn ran unasked',
    NOTICE,
    async ($, on) => {
      fakeStore(on);
      const w = fakeWorld(on, { settings: { local: stops('release') }, git: github('fix/x') });
      await say($, 'fix the parser');
      for (const command of [
        'gh pr create --fill',
        'gh pr comment 116 --body one',
        'gh pr merge 116',
        'gh pr comment 116 --body two',
      ]) {
        const r = await bash($, command);
        expect(ran(r), command).toBe(true);
        expect(has(contextOf(r), 'without asking'), command).toBe(false);
      }
      expect(w.logs ?? []).toEqual([]);
      await endTurn($);
      expect(w.logs).toEqual([
        'review-cycle: ran without asking this turn, since the stop-before setting is release (.claude/settings.local.json): a pull request, a comment on GitHub, a merge.',
      ]);
      // The next turn starts its own list.
      await endTurn($);
      expect(w.logs).toHaveLength(1);
      expect(await unaskedSteps($)).toEqual(['pr', 'comment', 'merge', 'comment']);
    },
  );
  test("a reviewer leg's turn end leaves the agent's turn line pending", NOTICE, async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, pushing({ settings: { local: stops('open PR') } }));
    await say($, 'fix the parser');
    expect(ran(await bash($, 'git push'))).toBe(true);
    await $.turn.complete({
      answer: RECEIPT,
      durationMs: 1,
      isAborted: false,
      turnId: 'turn-x',
      agentId: 'leg-1',
      reason: 'answer',
    });
    expect(w.logs ?? []).toEqual([]);
    await endTurn($);
    expect(w.logs).toEqual([RAN_PUSH]);
  });
  test('a step the journal cannot keep is shown at the turn end, notice off', async ($, on) => {
    fakeStore(on, { refuse: 'store full' });
    const w = fakeWorld(on, pushing({ settings: { local: stops('open PR') } }));
    await say($, 'fix the parser');
    const r = await bash($, 'git push');
    expect(ran(r)).toBe(true);
    expect(has(contextOf(r), 'without asking')).toBe(false);
    await endTurn($);
    expect(w.logs).toEqual([
      expect.stringMatching(
        /^review-cycle: ran without asking this turn and could not keep the record of: a push \(.*store full.*\)\.$/,
      ),
    ]);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status', rollup: true }));
    expect(status.unaskedLost).toBe(1);
    // Named once: the next turn has nothing to say.
    await endTurn($);
    expect(w.logs).toHaveLength(1);
  });
  test(
    'with the notice on, a step kept and one lost each get their line',
    NOTICE,
    async ($, on) => {
      // fakeStore reads `refuse` at each write.
      const opts: { refuse?: string } = {};
      const store = fakeStore(on, opts);
      const w = fakeWorld(on, { settings: { local: stops('release') }, git: github('fix/x') });
      await say($, 'fix the parser');
      expect(ran(await bash($, 'gh pr merge 116'))).toBe(true);
      await unaskedSteps($);
      opts.refuse = 'store full';
      expect(ran(await bash($, 'gh pr comment 116 --body done'))).toBe(true);
      await endTurn($);
      expect(w.logs).toEqual([
        expect.stringContaining('could not keep the record of: a comment on GitHub ('),
        'review-cycle: ran without asking this turn, since the stop-before setting is release (.claude/settings.local.json): a merge.',
      ]);
      expect([...store.keys()].filter((k) => k.startsWith('unasked@'))).toHaveLength(1);
    },
  );
  test('a step run outside a git repository is shown at the turn end, notice off', async ($, on) => {
    const w = fakeWorld(on, {
      settings: { local: stops('never stop') },
      git: (a) =>
        a.includes('--show-toplevel')
          ? { exitCode: 128, stderr: 'fatal: not a git repository' }
          : null,
    });
    await say($, 'fix the parser');
    expect(ran(await bash($, 'gh -R o/r pr create --fill'))).toBe(true);
    await endTurn($);
    expect(w.logs).toEqual([
      'review-cycle: ran without asking this turn and could not keep the record of: a pull request (not in a git repository, which the record is kept by).',
    ]);
  });
  test(
    'a push a script makes below the rung is journaled, not reported as unasked',
    NOTICE,
    async ($, on) => {
      fakeStore(on);
      const w = fakeWorld(on, pushing({ settings: { local: stops('open PR') } }));
      await say($, 'fix the parser');
      const context = contextOf(await bash($, './release.sh'));
      expect(has(context, 'without asking')).toBe(false);
      expect(has(context, 'without the user asking')).toBe(false);
      await endTurn($);
      expect(w.logs).toEqual([RAN_PUSH]);
      expect(await unaskedSteps($)).toEqual(['push']);
    },
  );
  // Each dry-run output is what git 2.56 printed for that push. The last column
  // is what a yes to the push question does: run, stay refused, or run once a
  // yes to the question naming the target answers it.
  const TAG = ['*\trefs/tags/v1:refs/tags/v1\t[new tag]'];
  const asking: [string, readonly string[] | 'fail' | null, string, string][] = [
    [
      'git push origin main',
      [' \trefs/heads/main:refs/heads/main\tb65222b..9f4a349'],
      'it pushes to `main`, the default branch',
      'Push to `main`?',
    ],
    [
      'git push origin @',
      [' \tHEAD:refs/heads/main\tb65222b..9f4a349'],
      'it pushes to `main`, the default branch',
      'Push to `main`?',
    ],
    ['git push origin v1', TAG, 'it pushes the tag `v1`', 'Push the `v1` tag?'],
    // push.followTags carries a new annotated tag along with the branch.
    ['git push', [NEW_BRANCH, ...TAG], 'it pushes the tag `v1`', 'split'],
    [
      'git push',
      'fail',
      'a dry run of it, which shows what it would push, failed (fatal: Could not read from remote repository.)',
      'unchecked',
    ],
    ['git push --tags', null, 'it pushes tags', 'runs'],
    [
      'git push origin --delete old',
      ['-\t:refs/heads/old\t[deleted]'],
      'it deletes a remote branch',
      'Delete `old` from `origin`?',
    ],
    ['git push --all', null, 'it pushes every branch', 'runs'],
    ['git push origin "$BRANCH"', null, 'its remote or branch is built at run time', 'refused'],
  ];
  for (const [command, lines, reason, then] of asking) {
    test(`${command} asks whatever the setting: ${reason}`, async ($, on) => {
      const args = command.replace(/^git push ?/, '');
      const git = remoteSide(lines === null ? {} : { [args]: lines });
      fakeWorld(on, pushing({ settings: { local: stops('never stop') }, git }));
      await say($, 'fix the parser');
      const r = await bash($, command);
      // Where the push cannot be read, the review check refuses before the question.
      const first =
        then === 'unchecked' || then === 'refused'
          ? 'so the gate cannot check that a reviewer saw what it publishes'
          : `This push asks whatever the setting: ${reason}.`;
      expect(denied(r, first)).toBe(true);
      // A yes to the named question grants it, which the agent cannot tell unasked.
      if (then.startsWith('Push') || then === 'split') {
        expect(denied(r, 'a plain yes to that question covers')).toBe(true);
      }
      await asked($, ASK.push);
      if (then === 'refused') {
        expect(denied(await bash($, command), 'Write the remote and branch out.')).toBe(true);
        return;
      }
      // With no dry run the gate cannot see what the push publishes.
      if (then === 'unchecked') {
        expect(denied(await bash($, command), 'cannot check that a reviewer saw')).toBe(true);
        return;
      }
      // A grant for one ref covers no push that lands another.
      if (then === 'split') {
        expect(denied(await bash($, command), 'run it as one command for each')).toBe(true);
        return;
      }
      if (then !== 'runs') {
        // A delete's refusal names the step with a stand-in branch.
        const pin = then.startsWith('Delete') ? '"step":"delete"' : asksFor(then);
        expect(denied(await bash($, command), pin)).toBe(true);
        await asked($, then);
      }
      expect(ran(await bash($, command))).toBe(true);
    });
  }
  test('a grant of the step the refusal hands over lets the push run', async ($, on) => {
    const git = remoteSide({
      'origin main': [' \trefs/heads/main:refs/heads/main\tb65222b..9f4a349'],
    });
    fakeWorld(on, pushing({ settings: { local: stops('never stop') }, git }));
    await say($, 'push it');
    const r = await bash($, 'git push origin main');
    expect(denied(r, OWN_PARAGRAPH('main'))).toBe(true);
    await asked($, 'Push to `main`?');
    expect(ran(await bash($, 'git push origin main'))).toBe(true);
  });
  // A force and its target are granted together, by one step naming both.
  const forced: [string, string, string][] = [
    [
      'git push --force origin main',
      '+\trefs/heads/main:refs/heads/main\tabc...def (forced update)',
      'Force-push `main` without a lease?',
    ],
    [
      'git push --force origin v1',
      '+\trefs/tags/v1:refs/tags/v1\tabc...def (forced update)',
      'Force-push the `v1` tag without a lease?',
    ],
    // act_on grants no leased force of a tag, so a lease asks for the bare one.
    [
      'git push --force-with-lease origin v1',
      '+\trefs/tags/v1:refs/tags/v1\tabc...def (forced update)',
      'Force-push the `v1` tag without a lease?',
    ],
  ];
  for (const [command, line, question] of forced) {
    test(`${command}: one grant of "${question}" runs it`, async ($, on) => {
      const git = remoteSide({ [command.replace(/^git push /, '')]: line.split('\n') });
      fakeWorld(on, pushing({ settings: { local: stops('push') }, git }));
      await say($, 'fix the parser');
      expect(denied(await bash($, command), asksFor(question))).toBe(true);
      await asked($, question);
      expect(ran(await bash($, command))).toBe(true);
    });
  }
  test('a push of a branch and a tag is granted as two pushes', async ($, on) => {
    const lines = [
      ' \trefs/heads/main:refs/heads/main\tabc..def',
      '*\trefs/tags/v1:refs/tags/v1\t[new tag]',
    ];
    const git = remoteSide({ 'origin main v1': lines });
    fakeWorld(on, pushing({ settings: { local: stops('push') }, git }));
    await say($, 'fix the parser');
    const r = await bash($, 'git push origin main v1');
    expect(denied(r, 'run it as one command for each')).toBe(true);
    expect(denied(r, '{"step":"push","branch":"main"}')).toBe(true);
    expect(denied(r, '{"step":"push-tag","version":"v1"}')).toBe(true);
  });
  test('a lease grant for the default branch runs a lease-forced push', async ($, on) => {
    const command = 'git push --force-with-lease origin main';
    const git = remoteSide({
      '--force-with-lease origin main': [
        '+\trefs/heads/main:refs/heads/main\tabc...def (forced update)',
      ],
    });
    fakeWorld(on, pushing({ settings: { local: stops('push') }, git }));
    await say($, 'fix the parser');
    await asked($, 'Force-push `main` to `origin` with a lease?');
    expect(ran(await bash($, command))).toBe(true);
  });
  test('a forced push granted for another branch does not force the default branch', async ($, on) => {
    const git = remoteSide({
      '--force origin main': ['+\trefs/heads/main:refs/heads/main\tabc...def (forced update)'],
    });
    fakeWorld(on, pushing({ settings: { local: stops('push') }, git }));
    await say($, 'fix the parser');
    await asked($, 'Force-push `fix/x` to `origin` without a lease?');
    const r = await bash($, 'git push --force origin main');
    expect(denied(r, '{"step":"force-push-bare","branch":"main"}')).toBe(true);
  });
  test('a grant to push the default branch runs it at once', async ($, on) => {
    const git = remoteSide({
      'origin main': [' \trefs/heads/main:refs/heads/main\tb65222b..9f4a349'],
    });
    fakeWorld(on, pushing({ settings: { local: stops('never stop') }, git }));
    await say($, 'fix the parser');
    await asked($, 'Push `main` to `origin`?');
    expect(ran(await bash($, 'git push origin main'))).toBe(true);
  });
  test('a push granted for another branch still asks before the default branch', async ($, on) => {
    const git = remoteSide({
      'origin main': [' \trefs/heads/main:refs/heads/main\tb65222b..9f4a349'],
    });
    fakeWorld(on, pushing({ settings: { local: stops('never stop') }, git }));
    await say($, 'fix the parser');
    await asked($, ASK.push);
    const r = await bash($, 'git push origin main');
    expect(denied(r, '{"step":"push","branch":"main"}')).toBe(true);
  });
  const named: [string, readonly string[], string][] = [
    [
      'git push origin main',
      [' \trefs/heads/main:refs/heads/main\tb65222b..9f4a349'],
      'Push to `main`?',
    ],
    ['git push origin v1', TAG, 'Push the `v1` tag?'],
  ];
  for (const [command, lines, question] of named) {
    for (const rung of ['push', 'never stop']) {
      test(`stopping before ${rung}, ${command} first asks for "${question}", and its grant runs it`, async ($, on) => {
        const git = remoteSide({ [command.replace(/^git push /, '')]: lines });
        fakeWorld(on, pushing({ settings: { local: stops(rung) }, git }));
        await say($, 'fix the parser');
        expect(denied(await bash($, command), asksFor(question))).toBe(true);
        await asked($, question);
        expect(ran(await bash($, command))).toBe(true);
      });
    }
  }
  test('a push to a feature branch still asks for the plain push', async ($, on) => {
    fakeWorld(on, pushing({ settings: { local: stops('push') } }));
    await say($, 'fix the parser');
    expect(denied(await bash($, 'git push'), asksFor(ASK.push))).toBe(true);
  });
  test('a push no grant can cover says what to change instead of asking', async ($, on) => {
    fakeWorld(on, pushing({ settings: { local: stops('push') } }));
    await say($, 'fix the parser');
    const r = await bash($, 'git push origin "$BRANCH"');
    expect(denied(r, 'Write the remote and branch out.')).toBe(true);
    expect(denied(r, 'mcp__review-cycle__act_on')).toBe(false);
  });
  test('the Review gate names the option when a push builds its lease at run time', async ($, on) => {
    fakeWorld(on, pushing({ settings: { local: stops('push') } }));
    await say($, 'fix the parser');
    const r = await bash(
      $,
      'git push --force-with-lease="fix/x:$(git rev-parse HEAD)" origin fix/x',
    );
    expect(denied(r, 'Write the option out.')).toBe(true);
    expect(denied(r, 'remote or branch')).toBe(false);
  });
  // The Review gate off, since a dry run that fails leaves coverage unchecked.
  test(
    'a push the user asked for that git partly rejects is judged by the refs it lands',
    { options: { enabled: false, publish: 'on' } },
    async ($, on) => {
      const lines = [
        `To ${REMOTE}`,
        ' \trefs/heads/main:refs/heads/main\tb65222b..9f4a349',
        '!\trefs/heads/other:refs/heads/other\t[rejected] (non-fast-forward)',
        'Done',
      ];
      const rest = remoteSide({});
      const git = (a: string) =>
        a.includes('push --dry-run') && a.includes(DRY_FLAGS)
          ? { exitCode: 1, stdout: lines.join('\n'), stderr: 'error: failed to push some refs\n' }
          : rest(a);
      fakeWorld(on, pushing({ git }));
      await asked($, ASK.push);
      const r = await bash($, 'git push origin main other');
      expect(denied(r, '{"step":"push","branch":"main"}')).toBe(true);
      expect(denied(r, '"branch":"other"')).toBe(false);
    },
  );
  test("a user's push never deletes the default branch, even named", async ($, on) => {
    const git = remoteSide({ 'origin :main': ['-\t:refs/heads/main\t[deleted]'] });
    fakeWorld(on, pushing({ git }));
    await asked($, 'Push to `main`?');
    const r = await bash($, 'git push origin :main');
    expect(denied(r, 'it deletes `main`, the default branch')).toBe(true);
    expect(denied(r, 'never does that for the user')).toBe(true);
  });
  test('a git step before a push the user asked for asks, since it can change where it goes', async ($, on) => {
    fakeWorld(on, pushing({ git: remoteSide({}) }));
    await say($, 'push it');
    const r = await bash($, 'git fetch && git push');
    expect(denied(r, '`git fetch` runs before it in the same command')).toBe(true);
  });
  test('a close that deletes its branch asks at any setting, and a plain close runs', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('never stop') }, git: github('fix/x') });
    await say($, 'fix the parser');
    const r = await bash($, 'gh pr close 5 -c superseded --delete-branch');
    expect(
      denied(r, "no answer lets it run as written: it deletes the pull request's branch"),
    ).toBe(true);
    expect(denied(r, 'has not asked')).toBe(false);
    expect(denied(r, 'then delete the branch with `git push origin --delete <branch>`')).toBe(true);
    expect(ran(await bash($, 'gh pr close 5 -c superseded'))).toBe(true);
  });
  test('a remote branch delete asks, and a grant to delete it runs it', async ($, on) => {
    const git = remoteSide({ 'origin --delete old': ['-\t:refs/heads/old\t[deleted]'] });
    fakeWorld(on, pushing({ settings: { local: stops('never stop') }, git }));
    await say($, 'fix the parser');
    const r = await bash($, 'git push origin --delete old');
    expect(denied(r, '"step":"delete"')).toBe(true);
    expect(denied(r, '`gh pr merge --delete-branch`')).toBe(true);
    await asked($, 'Delete `old` from `origin`?');
    expect(ran(await bash($, 'git push origin --delete old'))).toBe(true);
  });
  test("a delete granted on origin does not run on another remote's branch of that name", async ($, on) => {
    const origin = remoteSide({ 'origin --delete old': ['-\t:refs/heads/old\t[deleted]'] });
    const git = (a: string) => toUpstream(a) ?? origin(a);
    fakeWorld(on, pushing({ settings: { local: stops('never stop') }, git }));
    await say($, 'fix the parser');
    await asked($, 'Delete `old` from `origin`?');
    expect(ran(await bash($, 'git push upstream --delete old'))).toBe(false);
    expect(ran(await bash($, 'git push origin --delete old'))).toBe(true);
  });
  test('a delete granted on upstream runs there, and not on origin', async ($, on) => {
    const origin = remoteSide({ 'origin --delete old': ['-\t:refs/heads/old\t[deleted]'] });
    const git = (a: string) => toUpstream(a) ?? origin(a);
    fakeWorld(on, pushing({ settings: { local: stops('never stop') }, git }));
    await say($, 'fix the parser');
    await asked($, 'Delete `old` from `upstream`?');
    expect(ran(await bash($, 'git push origin --delete old'))).toBe(false);
    expect(ran(await bash($, 'git push upstream --delete old'))).toBe(true);
  });
  test("a grant whose remote's URLs cannot be read says so when it refuses", async ($, on) => {
    const origin = remoteSide({ 'origin --delete old': ['-\t:refs/heads/old\t[deleted]'] });
    const git = (a: string) =>
      a.startsWith('git remote get-url')
        ? { exitCode: 2, stderr: "error: No such remote 'origin'\n" }
        : origin(a);
    fakeWorld(on, pushing({ settings: { local: stops('never stop') }, git }));
    await say($, 'fix the parser');
    await asked($, 'Delete `old` from `origin`?');
    const r = await bash($, 'git push origin --delete old');
    expect(ran(r)).toBe(false);
    expect(denied(r, "A standing grant was not applied: reading origin's URLs failed")).toBe(true);
  });
  test("a pull request's push runs unnoted, but still asks before main", async ($, on) => {
    const w = fakeWorld(
      on,
      pushing({
        git: remoteSide({ 'origin main': [' \trefs/heads/main:refs/heads/main\t1..2'] }),
      }),
    );
    await asked($, 'Open a pull request?');
    const r = await bash($, 'git push -u origin HEAD');
    expect(ran(r)).toBe(true);
    expect(w.logs ?? []).toEqual([]);
    expect(has(contextOf(r), 'without')).toBe(false);
    expect(denied(await bash($, 'git push origin main'), 'the default branch')).toBe(true);
  });
  test('the setting lets a push through whatever the message says about it', async ($, on) => {
    fakeWorld(on, pushing({ settings: { local: stops('merge') } }));
    await say($, "don't push yet");
    expect(ran(await bash($, 'git push -u origin HEAD'))).toBe(true);
  });
  test("a script's push under a pull request request is still reported", async ($, on) => {
    fakeWorld(on, pushing({}));
    await say($, 'open a PR');
    const context = contextOf(await bash($, './release.sh'));
    expect(has(context, 'without the user asking for a push')).toBe(true);
  });
  test("the dry run carries the push's own -c options", async ($, on) => {
    const upstream = ' \trefs/heads/fix/x:refs/heads/main\t1..2';
    const w = fakeWorld(
      on,
      pushing({
        settings: { local: stops('never stop') },
        git: (a) =>
          a.startsWith('git -c push.default=upstream push') && a.includes('--dry-run')
            ? { stdout: [`To ${REMOTE}`, upstream, 'Done'].join('\n') }
            : remoteSide()(a),
      }),
    );
    await say($, 'fix the parser');
    const r = await bash($, 'git -c push.default=upstream push');
    expect(denied(r, 'the default branch')).toBe(true);
    const probe = w.calls.find((c) => c.argv.includes('--dry-run'));
    expect(probe?.init?.env?.GIT_TERMINAL_PROMPT).toBe('0');
  });
  // Measured on git 2.56: a later --no-verify and --no-quiet win, and an
  // option before the push's own `--` would take a flag as its value.
  const flags = DRY_FLAGS.split(' ');
  const probes: [string, string[]][] = [
    ['git push -q --verify origin main', ['-q', '--verify', 'origin', 'main', ...flags]],
    ['git push origin -- main', ['origin', ...flags, '--', 'main']],
    ['git push -o -- origin main', ['-o', '--', 'origin', 'main', ...flags]],
  ];
  for (const [command, words] of probes) {
    test(`the dry run of ${command} leads with --dry-run and ends its options with the flags`, async ($, on) => {
      const w = fakeWorld(on, pushing({ settings: { local: stops('never stop') } }));
      await say($, 'fix the parser');
      await bash($, command);
      const probe = w.calls.find((c) => c.argv.includes('--porcelain'));
      expect(probe?.argv).toEqual(['git', 'push', '--dry-run', ...words]);
    });
  }
  test('a push option with no value is refused before any dry run', async ($, on) => {
    const w = fakeWorld(on, pushing({ settings: { local: stops('never stop') } }));
    await say($, 'fix the parser');
    expect(denied(await bash($, 'git push origin main -o'), 'without a value')).toBe(true);
    expect(w.calls.some((c) => c.argv.includes('--porcelain'))).toBe(false);
  });
  test('a push after a step that can retarget it asks, without a dry run', async ($, on) => {
    const w = fakeWorld(on, pushing({ settings: { local: stops('never stop') } }));
    await say($, 'fix the parser');
    const r = await bash($, 'git checkout main && git push');
    expect(denied(r, '`git checkout` runs before it in the same command')).toBe(true);
    expect(w.calls.some((c) => c.argv.includes('--porcelain'))).toBe(false);
  });
  for (const flag of ['--force', '--force-with-lease'])
    test(
      `with the Review gate off, a ${flag} push after such a step is told to run alone, not to ask`,
      { options: { enabled: false, publish: 'on' } },
      async ($, on) => {
        fakeWorld(on, pushing({ settings: { local: stops('never stop') } }));
        await say($, 'fix the parser');
        const r = await bash($, `git checkout fix/y && git push ${flag} origin fix/y`);
        expect(denied(r, 'No answer lets it run as written')).toBe(true);
        expect(denied(r, 'act_on')).toBe(false);
      },
    );
  test('a quiet push is still judged', async ($, on) => {
    const main = ['=\trefs/heads/main:refs/heads/main\t[up to date]'];
    fakeWorld(
      on,
      pushing({
        settings: { local: stops('never stop') },
        git: remoteSide({ '-q origin main': main, 'origin main': main }),
      }),
    );
    await review($);
    await say($, 'fix the parser');
    expect(denied(await bash($, 'git push -q origin main'), 'the default branch')).toBe(true);
  });
  test('a commit dry run needs no request at a commit rung', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('commit') } });
    await say($, 'fix the parser');
    expect(ran(await bash($, 'git commit --dry-run -am x'))).toBe(true);
  });
  test("a remote whose default branch can't be read asks", async ($, on) => {
    fakeWorld(on, pushing({ settings: { local: stops('never stop') }, git: remoteSide({}, null) }));
    await say($, 'fix the parser');
    const r = await bash($, 'git push');
    expect(
      denied(r, `the default branch of ${REMOTE} could not be read (fatal: unable to access)`),
    ).toBe(true);
  });
  test('at the default setting, a refused push skips the always-ask reason', async ($, on) => {
    fakeWorld(on, pushing({}));
    await say($, 'fix the parser');
    const r = await bash($, 'git push origin main');
    expect(denied(r, 'has not asked for a push')).toBe(true);
    expect(denied(r, 'asks whatever the setting')).toBe(false);
  });
  test('a force push asks whatever the setting', async ($, on) => {
    fakeWorld(on, pushing({ settings: { local: stops('never stop') } }));
    await say($, 'fix the parser');
    expect(denied(await bash($, 'git push --force-with-lease'), 'force push')).toBe(true);
  });
  test('a pull request a newer message overtakes does not run, and logs nothing', async ($, on) => {
    let typed = false;
    const w = fakeWorld(on, {
      settings: { local: stops('never stop') },
      git: (a) => {
        if (!typed && a.startsWith('git for-each-ref')) {
          typed = true;
          void say($, "don't open a PR");
        }
        return null;
      },
    });
    await say($, 'fix the parser');
    expect(denied(await bash($, 'gh pr create --fill'), 'sent a new message')).toBe(true);
    expect(w.logs ?? []).toEqual([]);
  });
  test('a pull request at the rung is refused, with the question to ask', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('open PR') } });
    await say($, 'fix the parser');
    const r = await bash($, 'gh pr create --fill');
    expect(denied(r, 'has not asked for a pull request')).toBe(true);
    expect(denied(r, asksFor('Open a pull request?'))).toBe(true);
  });
  test('by default a pull request asks, and a request for one lets it run', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix the parser');
    expect(denied(await bash($, 'gh pr create --fill'), 'pull request')).toBe(true);
    await asked($, 'Open a pull request?');
    expect(ran(await bash($, 'gh pr create --fill'))).toBe(true);
    expect(w.logs ?? []).toEqual([]);
  });
  test('never stop lets a pull request run, logged', NOTICE, async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, { settings: { local: stops('never stop') } });
    await say($, 'fix the parser');
    expect(ran(await bash($, 'gh pr create --fill'))).toBe(true);
    await endTurn($);
    expect(w.logs?.[0]).toContain('ran without asking this turn');
    expect(w.logs?.[0]).toContain(': a pull request.');
  });
  test('outside a repository a newer message still stops a pull request', async ($, on) => {
    let typed = false;
    const w = fakeWorld(on, {
      settings: { local: stops('never stop') },
      git: (a) =>
        a.includes('--show-toplevel')
          ? { exitCode: 128, stderr: 'fatal: not a git repository' }
          : null,
      settingsRead: () => {
        if (typed) return;
        typed = true;
        void say($, 'actually, rename the helper first');
      },
    });
    await say($, 'fix the parser');
    const r = await bash($, 'gh -R o/r pr create --fill');
    expect(denied(r, 'sent a new message')).toBe(true);
    expect(w.logs ?? []).toEqual([]);
  });
  // The record says the step ran, not that it succeeded, so it stands either way.
  test('a pull request that failed is still recorded as run', NOTICE, async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, { settings: { local: stops('never stop') }, bashFails: true });
    await say($, 'fix the parser');
    await bash($, 'gh pr create --fill');
    expect(await unaskedSteps($)).toEqual(['pr']);
    await endTurn($);
    expect(w.logs).toHaveLength(1);
  });
  test('a permitted push that moved no ref is still recorded as run', NOTICE, async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, { settings: { local: stops('open PR') }, git: remoteSide() });
    await say($, 'fix the parser');
    expect(ran(await bash($, 'git push'))).toBe(true);
    await endTurn($);
    expect(w.logs).toEqual([RAN_PUSH]);
  });
  test('a failure while judging a pull request refuses it', async ($, on) => {
    fakeWorld(on, {
      settings: { local: stops('never stop') },
      reject: (a) => a.includes('--show-toplevel'),
    });
    await say($, 'fix the parser');
    expect(denied(await bash($, 'gh pr create --fill'), 'the gate failed')).toBe(true);
  });
  test('Monitor refuses a pull request', async ($, on) => {
    fakeWorld(on);
    const r = await $.tool.call({ tool: 'Monitor', command: 'gh pr create --fill' } as never);
    expect(denied(r, 'opens, merges, approves or comments on a pull request')).toBe(true);
    const merge = await $.tool.call({ tool: 'Monitor', command: 'gh pr merge 116' } as never);
    expect(denied(merge, 'Monitor runs commands the gate does not check')).toBe(true);
  });
  test('a merge asks at a merge rung and runs once asked for', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('merge') }, git: github('fix/x') });
    await say($, 'fix the parser');
    expect(denied(await bash($, 'gh pr merge 116 --squash'), 'has not asked for a merge')).toBe(
      true,
    );
    await asked($, 'Merge #116?');
    expect(ran(await bash($, 'gh pr merge 116 --squash --delete-branch'))).toBe(true);
  });
  test('a merge in another repository runs once the user names it there', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('merge') }, git: elsewhere });
    await asked($, 'Merge #53?');
    const linesmith = 'gh pr merge 53 -R oakoss/linesmith --squash';
    expect(denied(await bash($, linesmith), 'not this repository')).toBe(true);
    await asked($, 'Merge oakoss/linesmith#53?');
    const other = 'gh pr merge 53 -R oakoss/other --squash';
    expect(denied(await bash($, other), 'not this repository')).toBe(true);
    expect(ran(await bash($, linesmith))).toBe(true);
  });
  test('a merge below the rung runs, recorded', async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, { settings: { local: stops('release') }, git: github('fix/x') });
    await say($, 'fix the parser');
    const r = await bash($, 'gh pr merge 116');
    expect(ran(r)).toBe(true);
    expect(has(contextOf(r), 'without asking')).toBe(false);
    expect(await unaskedSteps($)).toEqual(['merge']);
    const view = w.calls.find((c) => c.argv.slice(0, 3).join(' ') === 'gh pr view');
    expect(view?.argv).toEqual([
      'gh',
      'pr',
      'view',
      '116',
      '--json',
      'url,isCrossRepository,headRefName',
      '--jq',
      String.raw`"\(.isCrossRepository) \(.url) \(.headRefName)"`,
    ]);
    expect(view?.init?.timeoutMs).toBe(5000);
  });
  test("merging oakum's version pull request is a release", async ($, on) => {
    fakeWorld(on, {
      settings: { local: stops('release') },
      git: github('oakum/version-packages'),
    });
    await say($, 'fix the parser');
    expect(denied(await bash($, 'gh pr merge 62'), 'has not asked for a release')).toBe(true);
    await asked($, 'Release #62?');
    expect(ran(await bash($, 'gh pr merge 62'))).toBe(true);
  });
  test('a saved "never stop" reads as release, so the version pull request still asks', async ($, on) => {
    fakeWorld(on, {
      settings: { local: stops('never stop') },
      git: github('oakum/version-packages'),
    });
    await say($, 'fix the parser');
    expect(denied(await bash($, 'gh pr merge 62 --auto'), 'has not asked for a release')).toBe(
      true,
    );
    expect(ran(await bash($, 'gh pr merge 116'))).toBe(false);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.stopBefore.stopBefore).toBe('release');
    expect(status.stopBefore.retired).toBe('"never stop" read as "release"');
  });
  test('a current rung names no retired one in the status', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('release') }, git: github('fix/x') });
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.stopBefore.retired).toBeUndefined();
  });
  test('a yes to its merge question does not release the version pull request', async ($, on) => {
    fakeWorld(on, {
      settings: { local: stops('merge') },
      git: github('oakum/version-packages'),
    });
    await asked($, 'Merge #62?');
    expect(denied(await bash($, 'gh pr merge 62'), 'has not asked for a release')).toBe(true);
    await asked($, 'Release #62?');
    expect(ran(await bash($, 'gh pr merge 62'))).toBe(true);
  });
  test('a refused gh stack push names the question to ask', async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    await say($, 'should we push the stack?');
    const refused = await bash($, 'gh stack push');
    expect(denied(refused, 'has not asked for a forced push')).toBe(true);
    expect(denied(refused, asksFor('Force-push the stack with a lease?'))).toBe(true);
  });
  test('a merge whose pull request cannot be looked up asks where a release would', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('release') }, git: github('fail') });
    await say($, 'fix the parser');
    expect(
      denied(await bash($, 'gh pr merge'), 'looking up the pull request it merges failed'),
    ).toBe(true);
    expect(denied(await bash($, 'gh pr merge "$PR"'), 'built at run time')).toBe(true);
    expect(
      denied(
        await bash($, 'env -C ../other gh pr merge 62'),
        'something outside the words the gate looks up picks where it merges',
      ),
    ).toBe(true);
    expect(
      denied(await bash($, 'gh pr merge 62 && echo merged'), 'Run the merge as its own command'),
    ).toBe(true);
    const moved = await bash($, 'cd ../probe && gh stack merge 1 --yes --squash');
    expect(denied(moved, '`gh stack merge` takes no `--repo`')).toBe(true);
    expect(denied(moved, 'give the user the command to run there themselves')).toBe(true);
  });
  test('a lookup that never answers is tried again for longer, then says to run it again', async ($, on) => {
    const w = fakeWorld(on, {
      settings: { local: stops('release') },
      git: github('fix/x'),
      reject: (a) => a.startsWith('gh pr view'),
      rejectWith: 'aborted: still running after 5000ms',
    });
    await asked($, 'Merge #62?');
    const r = await bash($, 'gh pr merge 62');
    expect(denied(r, 'looking up the pull request it merges failed')).toBe(true);
    expect(denied(r, 'GitHub did not answer in time')).toBe(true);
    expect(denied(r, 'Run the same command again')).toBe(true);
    expect(denied(r, "it may merge oakum's version pull request, which releases")).toBe(true);
    const views = w.calls.filter((c) => c.argv.slice(0, 3).join(' ') === 'gh pr view');
    // The merge lookup for the grant, retried; then the release lookup the
    // setting alone needs.
    expect(views.map((c) => c.init?.timeoutMs)).toEqual([5000, 10_000, 5000]);
  });
  test('a granted merge GitHub never answers for is run again, not asked as a release', async ($, on) => {
    fakeWorld(on, {
      settings: { local: stops('merge') },
      git: github('fix/x'),
      // Only the lookup that tells a merge from a release; the merge's target is read.
      reject: (a) => a.startsWith('gh pr view') && a.includes('isCrossRepository'),
      rejectWith: 'aborted: still running after 5000ms',
    });
    await asked($, 'Merge #62?');
    const r = await bash($, 'gh pr merge 62');
    expect(denied(r, 'Run the same command again')).toBe(true);
    expect(denied(r, 'give the user the gh command that does the same')).toBe(true);
    expect(denied(r, 'merge-release')).toBe(false);
  });
  test('run again after a slow lookup, the version pull request still needs a release', async ($, on) => {
    let tries = 0;
    fakeWorld(on, {
      settings: { local: stops('merge') },
      git: github('oakum/version-packages'),
      reject: (a) => a.startsWith('gh pr view') && a.includes('isCrossRepository') && tries++ === 0,
      rejectWith: 'aborted: still running after 5000ms',
    });
    await asked($, 'Merge #62?');
    const first = await bash($, 'gh pr merge 62');
    expect(denied(first, 'Run the same command again')).toBe(true);
    const again = await bash($, 'gh pr merge 62');
    expect(denied(again, 'has not asked for a release')).toBe(true);
    expect(ran(first) || ran(again)).toBe(false);
  });
  test('run again after a slow lookup, an unasked merge of the version pull request still needs a release', async ($, on) => {
    let tries = 0;
    fakeWorld(on, {
      settings: { local: stops('release') },
      git: github('oakum/version-packages'),
      reject: (a) => a.startsWith('gh pr view') && a.includes('isCrossRepository') && tries++ === 0,
      rejectWith: 'aborted: still running after 5000ms',
    });
    await say($, 'fix the parser');
    const first = await bash($, 'gh pr merge 62');
    expect(denied(first, 'Run the same command again')).toBe(true);
    const again = await bash($, 'gh pr merge 62');
    expect(denied(again, 'has not asked for a release')).toBe(true);
    expect(ran(first) || ran(again)).toBe(false);
  });
  test('a lookup that answers on its second try lets the merge run', async ($, on) => {
    let tries = 0;
    fakeWorld(on, {
      settings: { local: stops('release') },
      git: github('fix/x'),
      reject: (a) => a.startsWith('gh pr view') && tries++ === 0,
    });
    await asked($, 'Merge #62?');
    expect(ran(await bash($, 'gh pr merge 62'))).toBe(true);
  });
  test('a merge piped into tail is judged as the merge alone', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('release') }, git: github('fix/x') });
    await say($, 'merge 62');
    expect(ran(await bash($, 'gh pr merge 62 --squash --delete-branch 2>&1 | tail -4'))).toBe(true);
    const r = await bash($, 'gh pr merge 62 --squash | grep -v warning');
    expect(denied(r, 'other steps in the same command')).toBe(true);
  });
  test('a slow lookup on a merge the user did not ask for is run again, not asked as a release', async ($, on) => {
    const w = fakeWorld(on, {
      settings: { local: stops('release') },
      git: github('fix/x'),
      reject: (a) => a.startsWith('gh pr view'),
    });
    await say($, 'fix the parser');
    const r = await bash($, 'gh pr merge 62');
    expect(denied(r, 'looking up the pull request it merges failed')).toBe(true);
    expect(denied(r, 'GitHub did not answer in time')).toBe(true);
    expect(denied(r, "it may merge oakum's version pull request, which releases")).toBe(true);
    expect(denied(r, 'merge-release')).toBe(false);
    const views = w.calls.filter((c) => c.argv.slice(0, 3).join(' ') === 'gh pr view');
    expect(views.map((c) => c.init?.timeoutMs)).toEqual([5000]);
  });
  test('a lookup that cannot start is not retried or taken as slow', async ($, on) => {
    const w = fakeWorld(on, {
      settings: { local: stops('release') },
      git: github('fix/x'),
      reject: (a) => a.startsWith('gh pr view'),
      rejectWith: 'spawn gh ENOENT',
    });
    await say($, 'merge 62');
    const r = await bash($, 'gh pr merge 62');
    expect(denied(r, 'looking up the pull request it merges failed')).toBe(true);
    expect(denied(r, 'GitHub did not answer in time')).toBe(false);
    const views = w.calls.filter((c) => c.argv.slice(0, 3).join(' ') === 'gh pr view');
    expect(views).toHaveLength(1);
  });
  test('a lookup that fails outright asks the user, not to run it again', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('release') }, git: github('fail') });
    await say($, 'merge 62');
    const r = await bash($, 'gh pr merge 62');
    expect(denied(r, 'looking up the pull request it merges failed')).toBe(true);
    expect(denied(r, 'GitHub did not answer in time')).toBe(false);
  });
  test('--admin is handed to the user, even when the merge was asked for', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('never stop') }, git: github('fix/x') });
    await say($, 'merge it');
    const r = await bash($, 'gh pr merge 116 --admin=true');
    expect(denied(r, 'past branch protection')).toBe(true);
    expect(denied(r, 'Give the user the command to run themselves')).toBe(true);
  });
  test('an approval and a merge are asked for apart', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('merge') }, git: github('fix/x') });
    await asked($, 'Approve #116?');
    expect(denied(await bash($, 'gh pr merge 116'), 'has not asked for a merge')).toBe(true);
    expect(ran(await bash($, 'gh pr review 116 -a'))).toBe(true);
    await asked($, 'Merge #116?');
    expect(denied(await bash($, 'gh pr review 116 --approve=true'), 'an approval')).toBe(true);
  });
  test('an approval below the rung runs, recorded as one', async ($, on) => {
    fakeStore(on);
    fakeWorld(on, { settings: { local: stops('release') }, git: github('fix/x') });
    await say($, 'fix the parser');
    const r = await bash($, 'gh pr review 116 -ab LGTM');
    expect(ran(r)).toBe(true);
    expect(has(contextOf(r), 'without asking')).toBe(false);
    expect(await unaskedSteps($)).toEqual(['approve']);
  });
  test('a comment runs unasked below the rung a pull request does, recorded', async ($, on) => {
    fakeStore(on);
    fakeWorld(on, { settings: { local: stops('merge') }, git: github('fix/x') });
    await say($, 'fix the parser');
    for (const command of [
      'gh pr comment 116 --body done',
      'gh pr review 116 -c -b ok',
      'gh issue comment 9 --body ok',
    ]) {
      const r = await bash($, command);
      expect(ran(r)).toBe(true);
      expect(has(contextOf(r), 'without asking')).toBe(false);
    }
    expect(await unaskedSteps($)).toEqual(['comment', 'comment', 'comment']);
  });
  test('a comment at the rung is refused, naming the pull request it lands on', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('open PR') }, git: github('fix/x') });
    await say($, 'fix the parser');
    const comment = await bash($, 'gh pr comment 116 --body done');
    expect(denied(comment, 'the user has not asked for a comment on GitHub')).toBe(true);
    expect(denied(comment, 'the question "Comment on #116?"')).toBe(true);
    expect(denied(comment, '{"step":"comment","pulls":["116"]}, then run')).toBe(true);
    const issue = await bash($, 'gh issue comment 9 --body ok');
    expect(denied(issue, '{"step":"comment","pulls":["9"]}, then run')).toBe(true);
    await asked($, 'Comment on #116?');
    expect(ran(await bash($, 'gh pr comment 116 --body done'))).toBe(true);
  });
  test('taking back what someone wrote asks, while a comment or review runs unasked', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('merge') }, git: github('fix/x') });
    await say($, 'fix the parser');
    for (const command of [
      ...[
        'dismissPullRequestReview',
        'deletePullRequestReview',
        'deleteIssueComment',
        'minimizeComment',
        'unresolveReviewThread',
      ].map((name) => `gh api graphql -f query='mutation { ${name}(input:{}) { x } }'`),
      'gh api -X PUT repos/{owner}/{repo}/pulls/116/reviews/7/dismissals -f message=x',
      'gh api -X DELETE repos/{owner}/{repo}/issues/comments/5',
      'gh pr comment 116 --delete-last',
      'gh issue comment 9 --delete-last --yes',
    ]) {
      expect(denied(await bash($, command), 'dismisses, deletes, hides or reopens')).toBe(true);
    }
    expect(ran(await bash($, 'gh pr comment 116 --body done'))).toBe(true);
    expect(ran(await bash($, 'gh pr review 116 --request-changes -b fix'))).toBe(true);
  });
  test('a grant to comment neither covers nor is spent by taking back what someone wrote', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('open PR') }, git: github('fix/x') });
    await say($, 'fix the parser');
    await asked($, 'Comment on #116?');
    const dismissal =
      'gh api -X PUT repos/{owner}/{repo}/pulls/116/reviews/7/dismissals -f message=x';
    expect(denied(await bash($, dismissal), 'dismisses, deletes, hides or reopens')).toBe(true);
    expect(denied(await bash($, 'gh pr comment 116 --delete-last'), 'dismisses')).toBe(true);
    expect(ran(await bash($, 'gh pr comment 116 --body done'))).toBe(true);
  });
  test('a comment the gate cannot place says so rather than name a sample', async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    await say($, 'fix the parser');
    const issue = await mcp($, 'mcp__github__add_issue_comment', {
      owner: 'o',
      repo: 'r',
      issue_number: 446,
      body: 'x',
    });
    expect(denied(issue, '{"step":"comment","pulls":["446"]}')).toBe(true);
    const node = await bash($, `gh api graphql -f query='mutation { addComment(input:{}) { x } }'`);
    expect(denied(node, 'cannot tell which pull request or issue it lands on')).toBe(true);
    expect(denied(node, '116')).toBe(false);
    await asked($, 'Comment on #446?');
    const again = { owner: 'o', repo: 'r', issue_number: 446, body: 'x' };
    expect(ran(await mcp($, 'mcp__github__add_issue_comment', again))).toBe(true);
  });
  test('the hard steps still ask past every rung', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('release') }, git: github('fix/x') });
    await say($, 'fix the parser');
    expect(ran(await bash($, 'gh pr comment 116 --body done'))).toBe(true);
    expect(denied(await bash($, 'gh release create v1 --notes x'), 'a release')).toBe(true);
    expect(denied(await bash($, 'gh pr merge 116 --admin'), '--admin')).toBe(true);
    expect(denied(await bash($, 'git push --force origin fix/x'), 'force')).toBe(true);
    expect(denied(await bash($, 'git push origin --delete old'), 'deletes')).toBe(true);
  });
  test('a gh alias is refused, asked for or not, and gh is never asked for its aliases', async ($, on) => {
    const w = fakeWorld(on, { settings: { local: stops('never stop') }, git: github('fix/x') });
    await say($, 'merge it');
    const r = await bash($, 'gh m 116');
    expect(denied(r, '`gh m` is a gh alias or extension')).toBe(true);
    expect(denied(r, 'Run the gh command itself, written out')).toBe(true);
    expect(denied(await bash($, 'gh pr m 116'), '`gh pr m` is a gh alias')).toBe(true);
    expect(ran(await bash($, 'gh pr view 116'))).toBe(true);
    expect(w.calls.some((c) => c.argv.join(' ') === 'gh alias list')).toBe(false);
  });
  test('gh stack submit asks for its pull requests and its lease at once, and one yes runs it', async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    await say($, 'fix the parser');
    const r = await bash($, 'gh stack submit --auto');
    expect(denied(r, 'also pushes every active branch of the stack with --force-with-lease')).toBe(
      true,
    );
    const question = 'Force-push the stack with a lease and open its pull requests?';
    expect(denied(r, asksFor(question))).toBe(true);
    await asked($, question);
    expect(ran(await bash($, 'gh stack submit --auto'))).toBe(true);
  });
  test('a yes to submit the stack is not spent on a bare pull request', async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    await asked($, 'Force-push the stack with a lease and open its pull requests?');
    expect(denied(await bash($, 'gh pr create --fill'), 'has not asked for a pull request')).toBe(
      true,
    );
    expect(ran(await bash($, 'gh stack submit --auto'))).toBe(true);
  });
  test('a stack push or submit that reported an error is spent anyway', async ($, on) => {
    const w = fakeWorld(on, { git: github('fix/x'), bashFails: true });
    await asked($, 'Force-push the stack with a lease and open its pull requests?');
    expect(await bash($, 'gh stack submit --auto')).toMatchObject({ isError: true });
    await asked($, ASK.stackLease);
    expect(await bash($, 'gh stack push')).toMatchObject({ isError: true });
    w.bashFails = false;
    expect(ran(await bash($, 'gh stack submit --auto'))).toBe(false);
    expect(ran(await bash($, 'gh stack push'))).toBe(false);
  });
  test("one yes to ship a stack's new layers runs its push, their pull requests and the submit", async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    await endTurn(
      $,
      'answer',
      'This also opens pull requests for `three` and `four`.\nShip `three` and `four` too?',
    );
    await say($, 'yes');
    const granted = await $.tool.call({
      tool: 'mcp__review-cycle__act_on',
      step: 'stack-submit',
      branches: ['three', 'four'],
      quote: 'yes',
    });
    expect((granted as { result?: string }).result).toContain('granted by');
    expect(ran(await bash($, 'gh stack push'))).toBe(true);
    expect(ran(await bash($, createFor('three')))).toBe(true);
    expect(ran(await bash($, createFor('four')))).toBe(true);
    expect(denied(await bash($, createFor('five')), 'has not asked for a pull request')).toBe(true);
    expect(ran(await bash($, 'gh stack submit --auto'))).toBe(true);
    expect(denied(await bash($, createFor('three')), 'has not asked for a pull request')).toBe(
      true,
    );
  });
  test("a ship's grant pushes the stack once, and still runs its submit", async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    await shipLayers($);
    expect(ran(await bash($, 'gh stack push'))).toBe(true);
    const again = await bash($, 'gh stack push');
    expect(denied(again, "the stack push the user's yes to ship covered has run")).toBe(true);
    const r = await $.tool.call({ tool: 'mcp__review-cycle__status' });
    const status = JSON.parse((r as { result: string }).result);
    expect(status.consent.standing).toEqual([expect.objectContaining({ pushed: true })]);
    const twice = await $.tool.call({
      tool: 'mcp__review-cycle__act_on',
      step: 'stack-submit',
      branches: ['three', 'four'],
      quote: 'yes',
    });
    expect((twice as { result: string }).result).toContain('its stack push has run');
    expect(ran(await bash($, 'gh stack submit --auto'))).toBe(true);
  });
  test("a layer's pull request run beside another command is told to run alone", async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    await shipLayers($);
    const beside = await bash($, `git status && ${createFor('three')}`);
    expect(denied(beside, 'If it opens the pull request of `three`, `four`')).toBe(true);
    expect(denied(beside, 'as its own command')).toBe(true);
    const ready = await bash($, 'gh pr ready 5');
    expect(denied(ready, 'the question "Mark the pull request ready for review?"')).toBe(true);
    expect(denied(ready, '"step":"pr"')).toBe(true);
    expect(denied(ready, 'If it opens the pull request of')).toBe(false);
    expect(ran(await bash($, createFor('three')))).toBe(true);
  });
  test("gh stack link does not fit a ship's grant", async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    await shipLayers($);
    expect(ran(await bash($, 'gh stack link three four'))).toBe(false);
    expect(ran(await bash($, 'gh stack submit --auto'))).toBe(true);
  });
  test('a stack push grant still has gh stack submit ask for its pull requests', async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    await asked($, ASK.stackLease);
    const r = await bash($, 'gh stack submit --auto');
    expect(denied(r, 'also pushes every active branch')).toBe(true);
    // gh stack link pushes plainly, so it is never asked a lease.
    const link = await bash($, 'gh stack link feat/a feat/b');
    expect(denied(link, 'has not asked for a pull request')).toBe(true);
    expect(denied(link, 'also pushes every active branch')).toBe(false);
    await asked($, 'Force-push the stack with a lease and open its pull requests?');
    expect(ran(await bash($, 'gh stack submit --auto'))).toBe(true);
  });
  test('where the setting allows a push its lease cannot bound, gh stack submit still asks for both; gh stack link never for a lease', async ($, on) => {
    // This clone tracks no stack, so the lease bound cannot be read.
    fakeWorld(on, { settings: { local: stops('open PR') }, git: github('fix/x') });
    await say($, 'fix the parser');
    const r = await bash($, 'gh stack submit --auto');
    expect(denied(r, 'also pushes every active branch')).toBe(true);
    const link = await bash($, 'gh stack link feat/a feat/b');
    expect(denied(link, 'has not asked for a pull request')).toBe(true);
    expect(denied(link, 'also pushes every active branch')).toBe(false);
  });
  test('gh stack is read: moving around runs, a stack push asks for its lease', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('never stop') }, git: github('fix/x') });
    await say($, 'push the stack');
    expect(ran(await bash($, 'gh stack view --json'))).toBe(true);
    expect(ran(await bash($, 'gh stack up'))).toBe(true);
    const r = await bash($, 'gh stack push');
    expect(denied(r, 'pushes every active branch of the stack with --force-with-lease')).toBe(true);
    expect(denied(await bash($, 'gh stack modify'), 'is interactive')).toBe(true);
    expect(denied(await bash($, 'gh stack merge 4 --yes --squash'), 'below it')).toBe(true);
  });
  test('"force push the stack" lets a stack push run', async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    await say($, 'fix the parser');
    expect(ran(await bash($, 'gh stack push'))).toBe(false);
    await asked($, ASK.stackLease);
    expect(ran(await bash($, 'gh stack push'))).toBe(true);
  });
  test('gh stack link pushes its branches: the default one needs naming', async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    await asked($, 'Force-push the stack with a lease and open its pull requests?');
    const link = await bash($, 'gh stack link main feat/a');
    expect(denied(link, '`main`, the default branch')).toBe(true);
    expect(denied(link, 'The gate never does that for the user.')).toBe(true);
    expect(denied(link, '`!` before it at their prompt runs it')).toBe(true);
    expect(denied(link, 'mcp__review-cycle__act_on')).toBe(false);
    expect(ran(await bash($, 'gh stack link feat/a feat/b'))).toBe(true);
    expect(denied(await bash($, 'cd .. && gh stack link feat/a'), 'Run it on its own')).toBe(true);
  });
  test('gh stack link with only a pull request granted still asks for its push', async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    await asked($, 'Open a pull request?');
    expect(
      denied(await bash($, 'gh stack link main feat/a'), 'The gate never does that for the user.'),
    ).toBe(true);
    expect(denied(await bash($, 'gh stack link feat/a feat/b'), 'has not asked for a push')).toBe(
      true,
    );
  });
  test('a stack merge reads GitHub, and merges only what the user named', async ($, on) => {
    const stack = JSON.stringify([
      {
        number: 4,
        pull_requests: [
          { number: 1, merged_at: '2026-10-18T15:02:11Z' },
          { number: 2, merged_at: null },
          { number: 3, merged_at: null },
        ],
      },
    ]);
    // #3 is no stack's number, so the gate asks for the stack holding it.
    const answers = (a: string): Partial<Run> | null =>
      a === 'gh api repos/{owner}/{repo}/stacks/3'
        ? { exitCode: 1, stderr: 'gh: Not Found (HTTP 404)\n' }
        : a === 'gh api -X GET repos/{owner}/{repo}/stacks -f pull_request=3'
          ? { stdout: stack }
          : github('two')(a);
    const w = fakeWorld(on, { settings: { local: stops('push') }, git: answers });
    await asked($, 'Merge #3?');
    const refused = await bash($, 'gh stack merge 3 --yes --squash');
    expect(denied(refused, 'merges #2, #3 together')).toBe(true);
    expect(denied(refused, asksFor('Merge #2 and #3?'))).toBe(true);
    await asked($, 'Merge #2 and #3?');
    expect(ran(await bash($, 'gh stack merge 3 --yes --squash'))).toBe(true);
    const looked = w.calls.map((c) => c.argv.join(' ')).filter((a) => a.startsWith('gh '));
    // Each layer is bound by the number GitHub resolves, as `gh pr merge` is.
    expect(looked.some((a) => a.startsWith('gh pr view 2 '))).toBe(true);
    expect(looked.some((a) => a.startsWith('gh pr view 3 '))).toBe(true);
  });
  test('a stack merge whose repository cannot be read says so, not that the user named too little', async ($, on) => {
    const stack = JSON.stringify({
      number: 4,
      pull_requests: [
        { number: 2, merged_at: null },
        { number: 3, merged_at: null },
      ],
    });
    let repoRead: Partial<Run> = { exitCode: 1, stderr: 'boom' };
    const answers = (a: string): Partial<Run> | null =>
      a === 'gh api repos/{owner}/{repo}/stacks/4'
        ? { stdout: stack }
        : a.startsWith('gh repo view') && a.includes('.url')
          ? repoRead
          : github('two')(a);
    fakeWorld(on, {
      settings: { local: stops('push') },
      git: answers,
      reject: (a) => repoRead.exitCode === undefined && a.startsWith('gh repo view'),
      rejectWith: 'aborted: still running after 5000ms',
    });
    await asked($, 'Merge up to o/r#3?');
    const failed = await bash($, 'gh stack merge 4 --yes --squash');
    expect(denied(failed, 'could not read which repository this is')).toBe(true);
    expect(denied(failed, 'gh auth status')).toBe(true);
    expect(denied(failed, 'has not named them all')).toBe(false);
    expect(denied(failed, 'which releases')).toBe(false);
    repoRead = {};
    const slow = await bash($, 'gh stack merge 4 --yes --squash');
    expect(denied(slow, 'GitHub did not answer in time')).toBe(true);
    expect(denied(slow, "it may merge oakum's version pull request, which releases")).toBe(true);
    expect(ran(failed) || ran(slow)).toBe(false);
  });
  test('an unread repository is blamed only when the layers the user named could cover the stack', async ($, on) => {
    const stack = JSON.stringify({
      number: 4,
      pull_requests: [
        { number: 2, merged_at: null },
        { number: 3, merged_at: null },
      ],
    });
    const answers = (a: string): Partial<Run> | null =>
      a === 'gh api repos/{owner}/{repo}/stacks/4'
        ? { stdout: stack }
        : a.startsWith('gh repo view') && a.includes('.url')
          ? { exitCode: 1, stderr: 'boom' }
          : github('two')(a);
    fakeWorld(on, { settings: { local: stops('push') }, git: answers });
    await asked($, 'Merge o/r#2?');
    const r = await bash($, 'gh stack merge 4 --yes --squash');
    expect(denied(r, 'has not named them all')).toBe(true);
    expect(denied(r, 'could not read which repository this is')).toBe(false);
    await asked($, 'Merge o/r#2 and o/r#3?');
    const all = await bash($, 'gh stack merge 4 --yes --squash');
    expect(denied(all, 'could not read which repository this is')).toBe(true);
    expect(denied(all, 'has not named them all')).toBe(false);
  });
  test('a stack push the setting lets through runs while it overwrites only what this agent pushed', async ($, on) => {
    const MINE = 'a'.repeat(40);
    const THEIRS_TIP = 'b'.repeat(40);
    const catalog = JSON.stringify({
      schemaVersion: 1,
      stacks: [
        {
          number: 4,
          trunk: { branch: 'main' },
          branches: [{ branch: 'spike/two', pullRequest: { number: 2 } }],
        },
      ],
    });
    let onRemote = MINE;
    const answers = (a: string): Partial<Run> | null => {
      if (a === 'git symbolic-ref --quiet --short HEAD') return { stdout: 'spike/two\n' };
      if (a.startsWith('git config --get ')) return { exitCode: 1 };
      if (a === 'git remote') return { stdout: 'origin\n' };
      if (a.startsWith('git remote get-url ')) return { stdout: 'git@github.com:o/r.git\n' };
      if (a === 'git ls-remote --heads origin') {
        return { stdout: `${onRemote}\trefs/heads/spike/two\n` };
      }
      return github('spike/two')(a);
    };
    const w = fakeWorld(on, {
      settings: { local: stops('open PR') },
      git: answers,
      files: { '/repo/.git/gh-stack': catalog },
      shell(this: World, command: string) {
        if (command !== 'gh stack push') return;
        this.refs = { 'refs/remotes/origin/spike/two': MINE };
        this.reflogs = { 'refs/remotes/origin/spike/two': [`${MINE} update by push`] };
      },
    });
    await say($, 'fix the parser');
    expect(denied(await bash($, 'gh stack push'), 'never saw this agent push')).toBe(true);
    // A forced push the user asked for runs, and the gate records what it pushed.
    await asked($, ASK.stackLease);
    expect(ran(await bash($, 'gh stack push'))).toBe(true);
    expect(ran(await bash($, 'gh stack push'))).toBe(true);
    // Someone else pushed to the branch since.
    onRemote = THEIRS_TIP;
    expect(
      denied(await bash($, 'gh stack push'), 'which the gate did not see this agent push'),
    ).toBe(true);
    const listing = w.calls.find((c) => c.argv.join(' ') === 'git ls-remote --heads origin');
    expect(listing?.env?.GIT_TERMINAL_PROMPT).toBe('0');
  });
  test('a plain git push of a stack layer is sent to gh stack push', async ($, on) => {
    const catalog = JSON.stringify({
      schemaVersion: 1,
      stacks: [
        {
          trunk: { branch: 'main' },
          branches: [
            { branch: 'spike/one', pullRequest: { number: 1, merged: true } },
            { branch: 'spike/two', pullRequest: { number: 2 } },
          ],
        },
      ],
    });
    const remote = remoteSide({
      'origin spike/two': [newBranch('spike/two')],
      'origin spike/one': [newBranch('spike/one')],
      'origin fix/x': [newBranch('fix/x')],
      'origin :old spike/two': ['-\t:refs/heads/old\t[deleted]', newBranch('spike/two')],
      '--delete origin spike/two': ['-\t:refs/heads/spike/two\t[deleted]'],
      '--force origin spike/two': [
        '+\trefs/heads/spike/two:refs/heads/spike/two\ta...b (forced update)',
      ],
    });
    const w = fakeWorld(on, {
      settings: { local: stops('never stop') },
      files: { '/repo/.git/gh-stack': catalog },
      git: (a) => {
        if (a.startsWith('git config --get ')) return { exitCode: 1 };
        if (a === 'git remote') return { stdout: 'origin\n' };
        // The steer matches the push URL; the fetch URL differs so reading it would miss.
        if (a === 'git remote get-url --all origin') return { stdout: 'https://mirror.test/o/r\n' };
        if (a === 'git remote get-url --push --all origin') return { stdout: `${REMOTE}\n` };
        return remote(a);
      },
    });
    await asked($, ASK.push);
    expect(
      denied(
        await bash($, 'git push origin spike/two'),
        '`spike/two` is a layer of a gh-stack stack',
      ),
    ).toBe(true);
    // One dry run serves every check of the push.
    expect(w.calls.filter((c) => c.argv.includes('--dry-run'))).toHaveLength(1);
    // A merged layer, and a branch in no stack, push as any branch does.
    expect(ran(await bash($, 'git push origin spike/one'))).toBe(true);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
    // A delete is judged as any push is, not steered to a command that cannot delete.
    await asked($, 'Delete `spike/two` from `origin`?');
    expect(ran(await bash($, 'git push --delete origin spike/two'))).toBe(true);
    // A refusal of its own comes before the steer.
    expect(denied(await bash($, 'git push --force origin spike/two'), 'without a lease')).toBe(
      true,
    );
  });
  test('without a stack catalog, a push gets no extra dry run for it', async ($, on) => {
    const w = fakeWorld(on, { git: remoteSide() });
    await asked($, ASK.push);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
    // The one dry run is the default-branch check's.
    expect(w.calls.filter((c) => c.argv.includes('--dry-run'))).toHaveLength(1);
  });
  test('a push followed by a fetch records the commit the push set', async ($, on) => {
    const MINE = 'a'.repeat(40);
    const FETCHED = 'b'.repeat(40);
    fakeWorld(on, {
      refs: {},
      shell(this: World) {
        this.refs = { 'refs/remotes/origin/spike/two': FETCHED };
        this.reflogs = {
          'refs/remotes/origin/spike/two': [
            `${FETCHED} fetch: fast-forward`,
            `${MINE} update by push`,
          ],
        };
      },
    });
    let kept: any = null;
    on('state.set', ($$: unknown, e: { key: string; value: unknown }, next: any) => {
      if (e.key === 'publish') kept = e.value;
      return next(e);
    });
    await startSession($);
    await say($, 'push it');
    await bash($, './push-then-fetch.sh');
    await settle();
    expect(kept?.value.pushed).toEqual([['/repo/.git\torigin/spike/two', MINE]]);
  });
  test('the pushes the gate saw are kept, and read back after a reload', async ($, on) => {
    const MINE = 'a'.repeat(40);
    fakeWorld(on, {
      refs: {},
      shell(this: World) {
        this.refs = { 'refs/remotes/origin/spike/two': MINE };
        this.reflogs = { 'refs/remotes/origin/spike/two': [`${MINE} update by push`] };
      },
    });
    let kept: any = null;
    on('state.set', ($$: unknown, e: { key: string; value: unknown }, next: any) => {
      if (e.key === 'publish') kept = e.value;
      return next(e);
    });
    await startSession($);
    await asked($, ASK.push);
    await bash($, 'git push origin spike/two');
    await settle();
    expect(kept?.value.pushed).toEqual([['/repo/.git\torigin/spike/two', MINE]]);
  });
  test('a branch list cut short refuses a stack push rather than read a layer as new', async ($, on) => {
    const catalog = JSON.stringify({
      schemaVersion: 1,
      stacks: [{ trunk: { branch: 'main' }, branches: [{ branch: 'spike/two' }] }],
    });
    const cut = { stdout: `${'a'.repeat(40)}\trefs/heads/aaa\n`, isStdoutTruncated: true };
    fakeWorld(on, {
      settings: { local: stops('open PR') },
      files: { '/repo/.git/gh-stack': catalog },
      git: (a) => {
        if (a === 'git symbolic-ref --quiet --short HEAD') return { stdout: 'spike/two\n' };
        if (a.startsWith('git config --get ')) return { exitCode: 1 };
        if (a === 'git remote') return { stdout: 'origin\n' };
        if (a.startsWith('git remote get-url ')) return { stdout: 'git@github.com:o/r.git\n' };
        if (a === 'git ls-remote --heads origin') return cut;
        return github('spike/two')(a);
      },
    });
    await say($, 'fix the parser');
    expect(denied(await bash($, 'gh stack push'), 'more than 4 MiB')).toBe(true);
  });
  test('a kept push lets a stack push run after a reload', async ($, on) => {
    const MINE = 'a'.repeat(40);
    const catalog = JSON.stringify({
      schemaVersion: 1,
      stacks: [{ trunk: { branch: 'main' }, branches: [{ branch: 'spike/two' }] }],
    });
    fakeWorld(on, {
      settings: { local: stops('open PR') },
      files: { '/repo/.git/gh-stack': catalog },
      git: (a) =>
        a === 'git symbolic-ref --quiet --short HEAD'
          ? { stdout: 'spike/two\n' }
          : a.startsWith('git config --get ')
            ? { exitCode: 1 }
            : a === 'git remote'
              ? { stdout: 'origin\n' }
              : a.startsWith('git remote get-url ')
                ? { stdout: 'git@github.com:o/r.git\n' }
                : a === 'git ls-remote --heads origin'
                  ? { stdout: `${MINE}\trefs/heads/spike/two\n` }
                  : github('spike/two')(a),
    });
    reloadInto(on, keptRecord({ pushed: [['/repo/.git\torigin/spike/two', MINE]] }));
    await startSession($);
    await say($, 'fix the parser');
    expect(ran(await bash($, 'gh stack push'))).toBe(true);
  });
  test('a stack number is read as a stack, and only a 404 reads it as a pull request', async ($, on) => {
    const stack = JSON.stringify({
      number: 4,
      pull_requests: [
        { number: 2, merged_at: null },
        { number: 3, merged_at: null },
      ],
    });
    const answers = (a: string): Partial<Run> | null =>
      a === 'gh api repos/{owner}/{repo}/stacks/4'
        ? { stdout: stack }
        : a === 'gh api repos/{owner}/{repo}/stacks/5'
          ? { exitCode: 1, stderr: 'gh: Server Error (HTTP 500)\n' }
          : a.includes('pull_request=')
            ? { stdout: `[${stack}]` }
            : github('two')(a);
    const w = fakeWorld(on, { settings: { local: stops('push') }, git: answers });
    await asked($, 'Merge #2 and #3?');
    expect(ran(await bash($, 'gh stack merge 4 --yes'))).toBe(true);
    expect(denied(await bash($, 'gh stack merge 5 --yes'), '(HTTP 500)')).toBe(true);
    expect(w.calls.some((c) => c.argv.join(' ').includes('pull_request='))).toBe(false);
  });
  test('yes to "Merge the stack?" or "Merge up to #N?" merges the stack, and nothing else', async ($, on) => {
    const stack = JSON.stringify({
      number: 4,
      pull_requests: [
        { number: 2, merged_at: null },
        { number: 3, merged_at: null },
      ],
    });
    const answers = (a: string): Partial<Run> | null =>
      a === 'gh api repos/{owner}/{repo}/stacks/4'
        ? { stdout: stack }
        : a === 'gh api repos/{owner}/{repo}/stacks/3'
          ? { exitCode: 1, stderr: 'gh: Not Found (HTTP 404)\n' }
          : a.includes('pull_request=3')
            ? { stdout: `[${stack}]` }
            : github('two')(a);
    fakeWorld(on, { settings: { local: stops('push') }, git: answers });
    await asked($, 'Merge the stack?');
    expect(ran(await bash($, 'gh stack merge 4 --yes'))).toBe(true);
    expect(denied(await bash($, 'gh pr merge 7'), '')).toBe(true);
    await asked($, 'Merge up to #3?');
    expect(ran(await bash($, 'gh stack merge 3 --yes'))).toBe(true);
    await asked($, 'Merge up to #2?');
    expect(denied(await bash($, 'gh stack merge 3 --yes'), 'merges #2, #3 together')).toBe(true);
  });
  test('a merge yes naming another pull request does not reach the version pull request', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('merge') }, git: github('oakum/version-packages') });
    await asked($, 'Merge #131?');
    const other = 'it merges #130, and the user asked to merge #131';
    expect(denied(await bash($, 'gh pr merge 130'), other)).toBe(true);
  });
  test("a yes to a question in the agent's own words grants nothing until act_on quotes it", async ($, on) => {
    fakeWorld(on, { settings: { local: stops('merge') }, git: github('fix/x') });
    await endTurn($, 'answer', 'They touch different files. Should I squash-merge #3, then #4?');
    await say($, 'Ok, lets do that');
    expect(denied(await bash($, 'gh pr merge 3 --squash'), 'has not asked for a merge')).toBe(true);
    const quote = 'Ok, lets do that';
    const r = await $.tool.call({
      tool: 'mcp__review-cycle__act_on',
      step: 'merge',
      pulls: ['3', '4'],
      method: 'squash',
      quote,
    } as never);
    expect((r as { result: string }).result).toContain('granted by');
    expect(ran(await bash($, 'gh pr merge 3 --squash'))).toBe(true);
  });
  test('a yes to a question the reply did not end on grants nothing', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('merge') }, git: github('fix/x') });
    await endTurn($, 'answer', 'Should I squash-merge #3? It touches one file.');
    await say($, 'yes');
    const r = await $.tool.call({
      tool: 'mcp__review-cycle__act_on',
      step: 'merge',
      pulls: ['3'],
      method: 'squash',
      quote: 'yes',
    } as never);
    expect((r as { result: string }).result).toContain('nothing granted');
  });
  test('a grant to squash-merge several pull requests merges each, and no other', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('merge') }, git: github('fix/x') });
    await asked($, 'Squash-merge #3 and #4?');
    const other = 'it merges #5, and the user asked to merge #3, #4';
    expect(denied(await bash($, 'gh pr merge 5 --squash'), other)).toBe(true);
    expect(ran(await bash($, 'gh pr merge 3 --squash'))).toBe(true);
    expect(ran(await bash($, 'gh pr merge 4 --squash'))).toBe(true);
  });
  test('a GitHub MCP merge is judged as gh pr merge, under any server name', async ($, on) => {
    const w = fakeWorld(on, { settings: { local: stops('merge') }, git: github('fix/x') });
    await say($, 'fix the parser');
    const pr = { owner: 'o', repo: 'r', pullNumber: 116, commit_message: 'long text' };
    const r = await mcp($, 'mcp__github__merge_pull_request', pr);
    expect(denied(r, 'has not asked for a merge')).toBe(true);
    expect(
      denied(r, 'mcp__github__merge_pull_request {"owner":"o","repo":"r","pullNumber":116}'),
    ).toBe(true);
    const other = 'mcp__gh__work__merge_pull_request';
    expect(denied(await mcp($, other, pr), 'has not asked for a merge')).toBe(true);
    await asked($, 'Merge #116?');
    expect(denied(await mcp($, other, pr), 'review-cycle')).toBe(false);
    const view = w.calls.find((c) => c.argv.slice(0, 3).join(' ') === 'gh pr view');
    expect(view?.argv.slice(3, 6)).toEqual(['116', '--repo', 'o/r']);
  });
  test('a GitHub MCP review approves only with APPROVE', async ($, on) => {
    fakeStore(on);
    fakeWorld(on, { settings: { local: stops('release') } });
    await say($, 'fix the parser');
    const review = { owner: 'o', repo: 'r', pullNumber: 116, method: 'create' };
    const r = await mcp($, 'mcp__github__pull_request_review_write', {
      ...review,
      event: 'APPROVE',
    });
    expect(has(contextOf(r), 'without asking')).toBe(false);
    const comment = { ...review, event: 'COMMENT' };
    await mcp($, 'mcp__github__pull_request_review_write', comment);
    await mcp($, 'mcp__github__add_issue_comment', { issue_number: 9 });
    expect(await unaskedSteps($)).toEqual(['approve', 'comment', 'comment']);
  });
  test("updating a pull request's branch asks when its head is the default branch", async ($, on) => {
    fakeWorld(on, { settings: { local: stops('open PR') }, git: github('main') });
    await say($, 'fix the parser');
    const pr = { owner: 'o', repo: 'r', pullNumber: 7 };
    const r = await mcp($, 'mcp__github__update_pull_request_branch', pr);
    expect(denied(r, 'it pushes to `main`, the default branch')).toBe(true);
  });
  test("updating a feature pull request's branch runs below the rung, recorded", async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, { settings: { local: stops('open PR') }, git: github('fix/x') });
    await say($, 'fix the parser');
    const pr = { owner: 'o', repo: 'r', pullNumber: 7 };
    const r = await mcp($, 'mcp__github__update_pull_request_branch', pr);
    expect(has(contextOf(r), 'without asking')).toBe(false);
    expect(await unaskedSteps($)).toEqual(['push']);
    const view = w.calls.find((c) => c.argv.slice(0, 3).join(' ') === 'gh pr view');
    expect(view?.argv.slice(3, 6)).toEqual(['7', '--repo', 'o/r']);
    const repo = w.calls.find((c) => c.argv.slice(0, 3).join(' ') === 'gh repo view');
    expect(repo?.argv[3]).toBe('github.com/o/r');
  });
  test("a pull request's branch update asks when its head cannot be looked up", async ($, on) => {
    fakeWorld(on, { settings: { local: stops('open PR') }, git: github('fail') });
    await say($, 'fix the parser');
    const pr = { owner: 'o', repo: 'r', pullNumber: 7 };
    const r = await mcp($, 'mcp__github__update_pull_request_branch', pr);
    expect(denied(r, 'looking up the pull request it updates failed')).toBe(true);
  });
  test("a fork pull request's branch update asks whatever the setting", async ($, on) => {
    fakeWorld(on, {
      settings: { local: stops('never stop') },
      git: github('develop', 'main', true),
    });
    await say($, 'fix the parser');
    const r = await bash($, 'gh pr update-branch 7');
    expect(denied(r, "it updates a branch in the pull request's fork")).toBe(true);
  });
  test('gh pr update-branch is a push to the pull request branch', async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, { settings: { local: stops('open PR') }, git: github('fix/x') });
    await say($, 'fix the parser');
    const r = await bash($, 'gh pr update-branch 7 -R o/r');
    expect(ran(r)).toBe(true);
    expect(await unaskedSteps($)).toEqual(['push']);
    const view = w.calls.find((c) => c.argv.slice(0, 3).join(' ') === 'gh pr view');
    expect(view?.argv.slice(3, 6)).toEqual(['7', '--repo', 'o/r']);
    const rebase = await bash($, 'gh pr update-branch 7 --rebase');
    expect(denied(rebase, 'no answer lets it run as written')).toBe(true);
    expect(denied(rebase, 'or run it without `--rebase` if a merge of the base will do')).toBe(
      true,
    );
    const moved = await bash($, 'cd ../x && gh pr update-branch 7');
    expect(denied(moved, 'the pull request it updates cannot be looked up')).toBe(true);
    expect(denied(moved, 'Run it on its own, with `--repo`')).toBe(true);
  });
  test("a pull request named by URL is checked against its own repository's default", async ($, on) => {
    const w = fakeWorld(on, {
      settings: { local: stops('open PR') },
      git: github('release', 'release', false, 'ghe.example.com/o2/r2'),
    });
    await say($, 'fix the parser');
    const r = await bash($, 'gh pr update-branch https://ghe.example.com/o2/r2/pull/7');
    expect(denied(r, 'it pushes to `release`, the default branch')).toBe(true);
    const repo = w.calls.find((c) => c.argv.slice(0, 3).join(' ') === 'gh repo view');
    expect(repo?.argv[3]).toBe('ghe.example.com/o2/r2');
  });
  test('a GraphQL update of a pull request branch sends the agent to a command naming it', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('never stop') } });
    await say($, 'push it');
    const rebase = await bash($, UPDATE.replace('METHOD', 'REBASE'));
    expect(denied(rebase, 'no answer lets it run as written')).toBe(true);
    expect(denied(rebase, 'Give the user `gh pr update-branch <number> --rebase`')).toBe(true);
    const merge = await bash($, UPDATE.replace('METHOD', 'MERGE'));
    expect(denied(merge, 'Run `gh pr update-branch <number>` instead')).toBe(true);
  });
  test('a file committed on GitHub is refused at every setting and request', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('never stop') }, git: github('fix/x') });
    await say($, 'push it to main');
    const files = { owner: 'o', repo: 'r', files: [], message: 'm', branch: 'main' };
    for (const r of [
      await mcp($, 'mcp__github__push_files', files),
      await mcp($, 'mcp__github__create_or_update_file', files),
      await bash($, 'gh api -X PUT repos/o/r/contents/a.md -f branch=main -f message=m'),
    ]) {
      expect(denied(r, 'it commits files on GitHub directly, so no reviewer sees')).toBe(true);
      expect(denied(r, 'push it with git')).toBe(true);
    }
  });
  test('a GitHub MCP branch is a push, and asks on the default branch', async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, { settings: { local: stops('open PR') }, git: github('fix/x') });
    await say($, 'fix the parser');
    const at = { owner: 'o', repo: 'r' };
    const r = await mcp($, 'mcp__github__create_branch', { ...at, branch: 'fix/x' });
    expect(denied(r, 'review-cycle')).toBe(false);
    expect(await unaskedSteps($)).toEqual(['push']);
    const view = w.calls.find((c) => c.argv.slice(0, 3).join(' ') === 'gh repo view');
    expect(view?.argv.slice(3)).toEqual([
      'o/r',
      '--json',
      'defaultBranchRef',
      '--jq',
      '.defaultBranchRef.name',
    ]);
    const main = await mcp($, 'mcp__github__create_branch', { ...at, branch: 'main' });
    expect(denied(main, 'it pushes to `main`, the default branch')).toBe(true);
    await asked($, ASK.push);
    const unnamed = await mcp($, 'mcp__github__create_branch', { ...at, branch: 'main' });
    expect(denied(unnamed, '{"step":"push","branch":"main"}')).toBe(true);
    await asked($, 'Push to `main`?');
    expect(ran(await mcp($, 'mcp__github__create_branch', { ...at, branch: 'main' }))).toBe(true);
  });
  for (const rung of ['push', 'open PR']) {
    test(`stopping before ${rung}, a GitHub push to the default branch or a tag first asks the question naming it`, async ($, on) => {
      fakeWorld(on, { settings: { local: stops(rung) }, git: github('fix/x') });
      const main = 'gh api -X PATCH repos/o/r/git/refs/heads/main -f sha=abc';
      const tag = 'gh api -X POST repos/o/r/git/refs -f ref=refs/tags/v1 -f sha=abc';
      const pushes: [() => Promise<unknown>, string][] = [
        [() => bash($, main), 'Push to `main`?'],
        [() => bash($, tag), 'Push the `v1` tag?'],
      ];
      for (const [push, question] of pushes) {
        await say($, 'fix the parser');
        expect(denied(await push(), asksFor(question))).toBe(true);
        await asked($, question);
        expect(ran(await push())).toBe(true);
      }
    });
  }
  test('deleting a tag, which no answer covers, asks no question', async ($, on) => {
    const git = remoteSide({ 'origin :v1': ['-\t:refs/tags/v1\t[deleted]'] });
    fakeWorld(
      on,
      pushing({ settings: { local: stops('push') }, git: (a) => git(a) ?? github('fix/x')(a) }),
    );
    for (const command of ['git push origin :v1', 'gh api -X DELETE repos/o/r/git/refs/tags/v1']) {
      await say($, 'fix the parser');
      const r = await bash($, command);
      expect(denied(r, 'the gate never does that for the user')).toBe(true);
      expect(denied(r, 'mcp__review-cycle__act_on')).toBe(false);
      await say($, 'push the v1 tag');
      expect(ran(await bash($, command))).toBe(false);
    }
  });
  test("a GitHub push whose grant's remote URLs cannot be read says so when it refuses", async ($, on) => {
    fakeWorld(on, {
      settings: { local: stops('push') },
      git: (a) =>
        a.startsWith('git remote get-url')
          ? { exitCode: 2, stderr: "error: No such remote 'origin'\n" }
          : github('fix/x')(a),
    });
    await say($, 'fix the parser');
    await asked($, 'Push to `main`?');
    const r = await bash($, 'gh api -X PATCH repos/o/r/git/refs/heads/main -f sha=abc');
    expect(ran(r)).toBe(false);
    expect(denied(r, "A standing grant was not applied: reading origin's URLs failed")).toBe(true);
  });
  test('a refused push whose target lookup throws is still refused', async ($, on) => {
    fakeWorld(on, {
      settings: { local: stops('push') },
      git: github('fix/x'),
      reject: (a) => a.startsWith('gh repo view') || a.includes('push --dry-run'),
    });
    await say($, 'fix the parser');
    const push = await bash($, 'gh api -X PATCH repos/o/r/git/refs/heads/main -f sha=abc');
    expect(denied(push, asksFor('Push to `main`?'))).toBe(true);
    // The review check reads the targets first, and its failure refuses the push.
    const git = await bash($, 'git push origin main');
    expect(denied(git, 'the gate failed while checking this command')).toBe(true);
  });
  test('a forced update of a tag through GitHub needs a bare force, not a tag push', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('push') }, git: github('fix/x') });
    const moved = 'gh api -X PATCH repos/o/r/git/refs/tags/v1 -f sha=abc -F force=true';
    await say($, 'fix the parser');
    const r = await bash($, moved);
    expect(denied(r, asksFor('Push the `v1` tag?'))).toBe(false);
    await say($, 'push the v1 tag');
    expect(denied(await bash($, moved), 'bare force')).toBe(true);
  });
  test('a forced update of a tag through GitHub asks one question that covers it', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('push') }, git: github('fix/x') });
    const moved = 'gh api -X PATCH repos/o/r/git/refs/tags/v1 -f sha=abc -F force=true';
    await say($, 'fix the parser');
    const question = 'Force-push the `v1` tag without a lease?';
    expect(denied(await bash($, moved), asksFor(question))).toBe(true);
    await asked($, question);
    expect(ran(await bash($, moved))).toBe(true);
  });
  test('a branch delete through GitHub asks to delete that branch, and a yes runs it', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('never stop') }, git: github('fix/x') });
    await say($, 'fix the parser');
    const del = 'gh api -X DELETE repos/o/r/git/refs/heads/old';
    const r = await bash($, del);
    expect(denied(r, '{"step":"delete","branch":"old"}')).toBe(true);
    expect(denied(r, '"step":"push"')).toBe(false);
    await asked($, 'Delete `old` from `origin`?');
    expect(ran(await bash($, del))).toBe(true);
    const other = await bash($, 'gh api -X DELETE repos/other/r/git/refs/heads/old');
    expect(denied(other, 'in `other/r`, which a delete question names only on `origin`')).toBe(
      true,
    );
    expect(denied(other, '"step":"delete"')).toBe(false);
  });
  test("a delete granted on origin does not run in another repository's branch of that name", async ($, on) => {
    fakeWorld(on, { settings: { local: stops('never stop') }, git: github('fix/x') });
    await say($, 'fix the parser');
    await asked($, 'Delete `old` from `origin`?');
    expect(ran(await bash($, 'gh api -X DELETE repos/other/r/git/refs/heads/old'))).toBe(false);
    expect(ran(await bash($, 'gh api -X DELETE repos/o/r/git/refs/heads/old'))).toBe(true);
  });
  test("with gh defaulting to upstream, a delete granted on origin runs in origin's repository", async ($, on) => {
    const gh = github('fix/x', 'main', false, 'github.com/up/r');
    const git = (a: string) =>
      a === 'git remote get-url --push --all origin'
        ? { stdout: 'git@github.com:o/r.git\n' }
        : gh(a);
    fakeWorld(on, { settings: { local: stops('never stop') }, git });
    await say($, 'fix the parser');
    await asked($, 'Delete `old` from `origin`?');
    const placeholder = 'gh api -X DELETE repos/{owner}/{repo}/git/refs/heads/old';
    expect(ran(await bash($, placeholder))).toBe(false);
    expect(ran(await bash($, 'gh api -X DELETE repos/up/r/git/refs/heads/old'))).toBe(false);
    expect(ran(await bash($, 'gh api -X DELETE repos/o/r/git/refs/heads/old'))).toBe(true);
  });
  test('on GitHub Enterprise, a delete granted on origin runs in its repository', async ($, on) => {
    const gh = github('fix/x', 'main', false, 'ghe.example.com/o/r');
    fakeWorld(on, { settings: { local: stops('never stop') }, git: gh });
    await say($, 'fix the parser');
    await asked($, 'Delete `old` from `origin`?');
    const placeholder = 'gh api -X DELETE repos/{owner}/{repo}/git/refs/heads/old';
    expect(ran(await bash($, placeholder))).toBe(true);
  });
  test('a GitLab subgroup remote matches the URL its push goes to', async ($, on) => {
    fakeWorld(on, pushing({ settings: { local: stops('never stop') }, git: gitlabOrigin }));
    await say($, 'fix the parser');
    await asked($, 'Delete `old` from `origin`?');
    expect(ran(await bash($, 'git push origin --delete old'))).toBe(true);
  });
  test('a branch delete whose repository cannot be read says so', async ($, on) => {
    const gh = github('fix/x');
    const git = (a: string) =>
      a.startsWith('gh repo view') && a.includes('.url') ? { exitCode: 1, stderr: 'boom' } : gh(a);
    fakeWorld(on, { settings: { local: stops('never stop') }, git });
    await say($, 'fix the parser');
    const r = await bash($, 'gh api -X DELETE repos/o/r/git/refs/heads/old');
    expect(denied(r, 'could not read which repository this is')).toBe(true);
    expect(denied(r, 'gh auth status')).toBe(true);
    expect(denied(r, 'names only on `origin`')).toBe(false);
  });
  test('a branch delete whose repository GitHub is slow to name says to run it again', async ($, on) => {
    fakeWorld(on, {
      settings: { local: stops('never stop') },
      git: github('fix/x'),
      reject: (a) => a.startsWith('gh repo view') && a.includes('.url'),
      rejectWith: 'aborted: still running after 5000ms',
    });
    await say($, 'fix the parser');
    const r = await bash($, 'gh api -X DELETE repos/o/r/git/refs/heads/old');
    expect(denied(r, 'could not read which repository this is')).toBe(true);
    expect(denied(r, 'Run the same command again')).toBe(true);
    expect(denied(r, 'gh auth status')).toBe(false);
  });
  test('a branch delete whose repository URL cannot be parsed is not taken as slow', async ($, on) => {
    const gh = github('fix/x');
    const git = (a: string) =>
      a.startsWith('gh repo view') && a.includes('.url') ? { stdout: 'not a url\n' } : gh(a);
    fakeWorld(on, { settings: { local: stops('never stop') }, git });
    await say($, 'fix the parser');
    const r = await bash($, 'gh api -X DELETE repos/o/r/git/refs/heads/old');
    expect(denied(r, 'could not read which repository this is')).toBe(true);
    expect(denied(r, 'gh auth status')).toBe(true);
    expect(denied(r, 'GitHub did not answer in time')).toBe(false);
  });
  test('a GitHub write that names no branch says to name one instead of asking', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('push') }, git: github('fix/x') });
    await say($, 'fix the parser');
    const r = await bash($, 'gh api repos/{owner}/{repo}/merges -f head=x -f base="$B"');
    expect(denied(r, 'Write the branch and repository out in the call')).toBe(true);
    expect(denied(r, 'mcp__review-cycle__act_on')).toBe(false);
    expect(denied(r, 'has not asked')).toBe(false);
  });
  test('a requested pull request lets no GitHub API push through', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('push') }, git: github('fix/x') });
    await say($, 'open a PR');
    const r = await bash($, 'gh api -X PATCH repos/o/r/git/refs/heads/fix/x -f sha=abc');
    expect(denied(r, 'has not asked for a push')).toBe(true);
    expect(denied(await bash($, 'gh pr update-branch 7 -R o/r'), 'has not asked for a push')).toBe(
      true,
    );
  });
  test('a GitHub MCP push asks at the default setting', async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    await say($, 'fix the parser');
    const r = await mcp($, 'mcp__github__create_branch', { branch: 'fix/x' });
    expect(denied(r, 'no answer lets it run as written: it does not name its repository')).toBe(
      true,
    );
    const named = { owner: 'o', repo: 'r', branch: 'fix/x' };
    const asks = await mcp($, 'mcp__github__create_branch', named);
    expect(denied(asks, 'has not asked for a push')).toBe(true);
    expect(denied(asks, asksFor(ASK.push))).toBe(true);
  });
  test('a package publish is the release step', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('release') } });
    await say($, 'fix the parser');
    expect(denied(await bash($, 'pnpm -r publish'), 'has not asked for a release')).toBe(true);
    expect(denied(await bash($, 'pnpm exec oakum release'), 'a release')).toBe(true);
    expect(ran(await bash($, 'npm publish --dry-run'))).toBe(true);
    await asked($, 'Release #62?');
    expect(ran(await bash($, 'pnpm -r publish'))).toBe(true);
  });
  test('a publish asks at every rung; a subagent is refused', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('release') } });
    await say($, 'fix the parser');
    expect(denied(await bash($, 'cargo publish'), 'has not asked for a release')).toBe(true);
    const sub = await bash($, 'npm publish', { agentId: 'sub-1' });
    expect(denied(sub, 'subagents do not commit, push, open, merge')).toBe(true);
  });
  test('marking a pull request ready is the pull request step', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('open PR') } });
    await say($, 'fix the parser');
    expect(denied(await bash($, 'gh pr ready 119'), 'has not asked for a pull request')).toBe(true);
    const draft = { owner: 'o', repo: 'r', pullNumber: 119, draft: false };
    const mcpReady = await mcp($, 'mcp__github__update_pull_request', draft);
    expect(denied(mcpReady, 'has not asked for a pull request')).toBe(true);
    expect(ran(await bash($, 'gh pr ready 119 --undo'))).toBe(true);
    await asked($, 'Mark the pull request ready for review?');
    expect(ran(await bash($, 'gh pr ready 119'))).toBe(true);
  });
  test('a yes to mark one ready runs it once, not for two pull requests in one command', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('open PR') } });
    await asked($, 'Mark the pull request ready for review?');
    const two = await bash($, 'gh pr ready 5 && gh pr ready 6');
    expect(denied(two, 'Run each as its own command')).toBe(true);
    expect(ran(await bash($, 'gh pr ready 5'))).toBe(true);
    expect(ran(await bash($, 'gh pr ready 6'))).toBe(false);
  });
  test('a yes to opening a pull request does not mark one ready, and two grants do not join', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('open PR') } });
    await asked($, 'Open a pull request?');
    const ready = await bash($, 'gh pr ready 119');
    expect(denied(ready, 'has not asked for a pull request')).toBe(true);
    await asked($, 'Mark the pull request ready for review?');
    const both = await bash($, 'gh pr ready 119 && gh pr create --fill');
    expect(denied(both, 'has not asked for a pull request')).toBe(true);
    expect(ran(await bash($, 'gh pr ready 119'))).toBe(true);
    expect(ran(await bash($, 'gh pr create --fill'))).toBe(true);
  });
  test('a subagent naming gh as data runs', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('never stop') } });
    await say($, 'fix the parser');
    const sub = { agentId: 'sub-1' };
    expect(ran(await bash($, 'for c in none gh docs; do echo "$c"; done', sub))).toBe(true);
    expect(ran(await bash($, 'which gh go', sub))).toBe(true);
    expect(ran(await bash($, 'select x in a gh b; do break; done', sub))).toBe(true);
    const merge = await bash($, '[ -x /usr/local/bin/gh ] && gh pr merge 5', sub);
    expect(denied(merge, 'subagents do not commit, push, open, merge')).toBe(true);
  });
  test('a subagent’s gh call the gate cannot read is told how to write it out', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('never stop') } });
    await say($, 'fix the parser');
    const sub = { agentId: 'sub-1' };
    const unread = await bash($, 'gh api "$p" --jq .number', sub);
    expect(denied(unread, 'built at run time')).toBe(true);
    expect(denied(unread, 'a read can name `--method GET`')).toBe(true);
    expect(denied(unread, 'subagents do not')).toBe(false);
    expect(ran(await bash($, 'gh api repos/o/r/pulls/1', sub))).toBe(true);
    const beside = await bash($, 'gh api "$p"; gh pr merge 5', sub);
    expect(denied(beside, 'subagents do not commit, push, open, merge')).toBe(true);
  });
  test('a GitHub MCP write from a subagent is refused', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('never stop') } });
    await say($, 'ship it');
    const r = await mcp($, 'mcp__github__create_pull_request', {}, { agentId: 'sub-1' });
    expect(denied(r, 'subagents do not commit, push, open, merge')).toBe(true);
  });
  const unreadDefaults: [Partial<Run> | 'reject', string][] = [
    [{ exitCode: 1, stderr: 'HTTP 404' }, 'looking up the default branch failed (HTTP 404)'],
    [{ stdout: '\n' }, 'looking up the default branch printed nothing'],
    ['reject', 'looking up the default branch failed'],
  ];
  for (const [answer, why] of unreadDefaults) {
    test(`a GitHub push asks when ${why}`, async ($, on) => {
      fakeWorld(on, {
        settings: { local: stops('never stop') },
        git: (a) => (a.startsWith('gh repo view') && answer !== 'reject' ? answer : null),
        reject: (a) => answer === 'reject' && a.startsWith('gh repo view'),
      });
      await say($, 'fix the parser');
      const push = { owner: 'o', repo: 'r', branch: 'fix/x' };
      expect(denied(await mcp($, 'mcp__github__create_branch', push), why)).toBe(true);
    });
  }
  test('a forced ref update needs a bare force, not a push request', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('never stop') }, git: github('fix/x') });
    await asked($, ASK.push);
    const force = 'gh api -X PATCH repos/o/r/git/refs/heads/main -F force=true -f sha=abc';
    const r = await bash($, force);
    expect(denied(r, 'has not asked for a bare force')).toBe(true);
    const question = 'Force-push `main` without a lease?';
    expect(denied(r, asksFor(question))).toBe(true);
    await asked($, 'Force-push `fix/x` to `origin` without a lease?');
    expect(denied(await bash($, force), asksFor(question))).toBe(true);
    await asked($, question);
    expect(ran(await bash($, force))).toBe(true);
  });
  test('a GitHub MCP merge without a number asks where a release could follow', async ($, on) => {
    const w = fakeWorld(on, { settings: { local: stops('release') }, git: github('fix/x') });
    await say($, 'fix the parser');
    const r = await mcp($, 'mcp__github__merge_pull_request', { pullNumber: 5 });
    expect(denied(r, 'does not name the pull request by number and repository')).toBe(true);
    expect(w.calls.some((c) => c.argv.join(' ').startsWith('gh pr view'))).toBe(false);
  });
  test('a GitHub MCP call a newer message overtakes does not run', async ($, on) => {
    let typed = false;
    const w = fakeWorld(on, {
      settings: { local: stops('never stop') },
      settingsRead: () => {
        if (typed) return;
        typed = true;
        void say($, "actually, don't open it yet");
      },
    });
    await say($, 'fix the parser');
    const r = await mcp($, 'mcp__github__create_pull_request', {});
    expect(denied(r, 'sent a new message')).toBe(true);
    expect(w.logs ?? []).toEqual([]);
  });
  test('a gh api push to a feature branch runs below the rung, recorded', async ($, on) => {
    fakeStore(on);
    fakeWorld(on, { settings: { local: stops('open PR') }, git: github('fix/x') });
    await say($, 'fix the parser');
    const r = await bash($, 'gh api -X PATCH repos/o/r/git/refs/heads/fix/x -f sha=abc');
    expect(ran(r)).toBe(true);
    expect(await unaskedSteps($)).toEqual(['push']);
  });
  test('gh api writes are judged by endpoint', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('merge') }, git: github('fix/x') });
    await say($, 'fix the parser');
    expect(
      denied(
        await bash($, 'gh api -X PUT repos/{owner}/{repo}/pulls/116/merge'),
        'has not asked for a merge',
      ),
    ).toBe(true);
    expect(
      denied(
        await bash($, 'gh api -X PATCH repos/{owner}/{repo}/git/refs/heads/main -f sha=abc'),
        'it pushes to `main`, the default branch',
      ),
    ).toBe(true);
    expect(denied(await bash($, 'gh api graphql -f query="$Q"'), 'Write the query out')).toBe(true);
    expect(ran(await bash($, 'gh api repos/{owner}/{repo}/pulls/116'))).toBe(true);
  });
  test('the project file cannot stop later than the user', async ($, on) => {
    fakeWorld(on, { settings: { project: stops('never stop') } });
    await say($, 'fix the parser');
    expect(denied(await bash($, 'git push'), 'has not asked for a push')).toBe(true);
  });
  test('settings that cannot be read stop before every step', async ($, on) => {
    fakeWorld(on, { settings: { project: 'throw', local: stops('never stop') } });
    await say($, 'fix the parser');
    const r = await bash($, 'git push');
    expect(denied(r, 'could not read .claude/settings.json: ')).toBe(true);
    expect(denied(r, 'settings unreadable, so the gate stops before every step')).toBe(true);
    expect(denied(r, 'has not asked for a push')).toBe(true);
  });
  test('an unreadable local file is named as the one that failed', async ($, on) => {
    fakeWorld(on, { settings: { local: 'throw' } });
    await say($, 'fix the parser');
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.stopBefore.unreadable).toContain('.claude/settings.local.json: ');
    expect(status.stopBefore.from).toBe('unreadable settings');
    expect(
      denied(await bash($, 'gh pr create'), 'could not read .claude/settings.local.json'),
    ).toBe(true);
  });
  test('a subagent is refused at every rung', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('never stop') } });
    await say($, 'ship it');
    const r = await bash($, 'gh pr create --fill', { agentId: 'sub-1' });
    expect(denied(r, 'subagents do not commit, push, open, merge')).toBe(true);
  });
  test('the status tool reports what may run and why', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('open PR') } });
    await say($, 'fix the parser');
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.stopBefore).toEqual({
      stopBefore: 'open PR',
      source: 'local',
      from: '.claude/settings.local.json',
      mandate: null,
    });
    expect([status.mayPush, status.mayOpenPr, status.mayRelease]).toEqual([true, false, false]);
    expect(status).not.toHaveProperty('mayCommit');
  });
  test('a saved "commit" rung reads as push', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('commit') } });
    await say($, 'fix the parser');
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect([status.stopBefore.stopBefore, status.mayPush]).toEqual(['push', false]);
  });
  test('only the user changes it', async ($, on) => {
    fakeWorld(on);
    const change = {
      key: 'review-cycle.stopBefore',
      value: 'never stop',
      previous: 'push',
      provider: { plugin: 'review-cycle', tier: 'user' as const },
    };
    const byPlugin = await $.config.set({ ...change, origin: { kind: 'plugin', name: 'other' } });
    expect(byPlugin).toEqual({ deny: expect.stringContaining('only by the user') });
    expect(await $.config.set({ ...change, origin: { kind: 'composer' } })).toEqual({
      value: 'never stop',
    });
  });
});

describe('reviewer containment', () => {
  test("a reviewer's command that changes the repository is reported", async ($, on) => {
    const w = fakeWorld(on);
    // As `--show-scope -z` prints it: scope, then key and value, each ended by NUL.
    let config = 'local\0core.bare\nfalse\0local\0x.demo\none\ntwo\0';
    let global = 'global\0user.name\nme\0';
    let staged = 'a'.repeat(40);
    let branch = 'refs/heads/main\n';
    w.git = (a) => {
      if (a === 'git config --list --show-scope -z') return { stdout: `${global}${config}` };
      if (a.includes('git ls-files -s')) return { stdout: staged };
      if (a === 'git symbolic-ref -q HEAD') return { stdout: branch };
      return null;
    };
    w.shell = (c) => {
      if (c.startsWith('sed')) w.work['a.ts'] = 'two';
      if (c.startsWith('git config user.email')) config += 'local\0user.email\nx@y\0';
      if (c.startsWith('git add')) staged = 'b'.repeat(40);
      if (c.startsWith('git switch')) branch = 'refs/heads/scratch\n';
      if (c.startsWith('git reset')) w.head = 'd'.repeat(40);
      if (c.startsWith('git config --global')) global = 'global\0user.name\nyou\0';
      if (c.startsWith('git config x.demo')) config = config.replace('two', 'three');
    };
    const leg = await legUnderWay($);
    const first = await bash($, "sed -i '' s/one/two/ a.ts", { agentId: leg });
    expect(ran(first)).toBe(true);
    expect(has(first.context ?? [], 'the working tree of the repository under review')).toBe(true);
    // The gate's own note on the same call survives beside the reviewer's.
    expect(has(first.context ?? [], "could not read the user's shell aliases")).toBe(true);
    const clean = await bash($, 'cp -r . /tmp/copy', { agentId: leg });
    expect(ran(clean) && (clean.context ?? []).length === 0).toBe(true);
    for (const c of [
      'git config --global user.name you',
      'git config user.email x@y',
      'git config x.demo one',
      'git add a.ts',
      'git switch -c scratch',
    ]) {
      await bash($, c, { agentId: leg });
    }
    await bash($, 'git reset --soft HEAD~1', { agentId: leg });
    expect(await reviewerChanges($)).toEqual([
      "review-cycle:code-reviewer: the working tree changed while `sed -i '' s/one/two/ a.ts` ran, by it or by another agent",
      'review-cycle:code-reviewer: the local git config changed while `git config user.email x@y` ran, by it or by another agent',
      'review-cycle:code-reviewer: the local git config changed while `git config x.demo one` ran, by it or by another agent',
      'review-cycle:code-reviewer: the staged content changed while `git add a.ts` ran, by it or by another agent',
      'review-cycle:code-reviewer: HEAD changed while `git switch -c scratch` ran, by it or by another agent',
      'review-cycle:code-reviewer: HEAD changed while `git reset --soft HEAD~1` ran, by it or by another agent',
    ]);
  });
  test("the main session's commands are not compared", async ($, on) => {
    const w = fakeWorld(on);
    w.shell = () => {
      w.work['a.ts'] = 'two';
    };
    const r = await bash($, 'echo hi > a.ts');
    expect(ran(r) && !has(r.context ?? [], 'of the repository under review changed')).toBe(true);
    expect(await reviewerChanges($)).toEqual([]);
  });
  test('a working tree that cannot be built leaves the other parts compared', async ($, on) => {
    const w = fakeWorld(on);
    const leg = await legUnderWay($);
    let config = 'local\0core.bare\nfalse\0';
    w.git = (a) => (a === 'git config --list --show-scope -z' ? { stdout: config } : null);
    w.fail = (a) => a === 'git add -A';
    w.shell = () => {
      config += 'local\0user.email\nx@y\0';
    };
    await bash($, 'git config user.email x@y', { agentId: leg });
    expect(await reviewerChanges($)).toEqual([
      'review-cycle:code-reviewer: the local git config changed while `git config user.email x@y` ran, by it or by another agent',
      'review-cycle:code-reviewer: could not check the working tree (git add -A failed: fatal: injected) while `git config user.email x@y` ran',
    ]);
  });
  test('an unreadable part is said, and the readable parts are still compared', async ($, on) => {
    const w = fakeWorld(on);
    const leg = await legUnderWay($);
    let reads = 0;
    // Readable before the command, unreadable after it.
    w.fail = (a) => a === 'git rev-parse --verify -q HEAD' && ++reads > 1;
    w.shell = () => {
      w.work['a.ts'] = 'two';
    };
    const r = await bash($, 'ls', { agentId: leg });
    expect(has(r.context ?? [], 'could not check whether this command changed HEAD')).toBe(true);
    expect(await reviewerChanges($)).toEqual([
      'review-cycle:code-reviewer: the working tree changed while `ls` ran, by it or by another agent',
      'review-cycle:code-reviewer: could not check HEAD while `ls` ran',
    ]);
  });
  test('a leg capped mid-command keeps its could-not-check, marked over budget', async ($, on) => {
    const w = fakeWorld(on);
    const leg = await legUnderWay($);
    let isCapped = false;
    w.fail = (a) => isCapped && a === 'git add -A';
    w.shell = () => {
      w.timers?.[0]?.fire();
      isCapped = true;
    };
    await bash($, 'sleep 60', { agentId: leg });
    expect(await reviewerChanges($)).toEqual([
      'review-cycle:code-reviewer: could not check the working tree (git add -A failed: fatal: injected) while `sleep 60` ran, its leg over budget',
    ]);
  });
  test('an unreadable HEAD is said, not reported as a change', async ($, on) => {
    const w = fakeWorld(on);
    const leg = await legUnderWay($);
    w.fail = (a) => a === 'git rev-parse --verify -q HEAD';
    const r = await bash($, 'ls', { agentId: leg });
    expect(ran(r)).toBe(true);
    expect(has(r.context ?? [], 'could not check whether this command changed HEAD')).toBe(true);
  });
  test('a background command is said to be checked only until it returns, once a leg', async ($, on) => {
    fakeWorld(on);
    const leg = await legUnderWay($);
    const r = await bash($, 'pnpm test', { agentId: leg, run_in_background: true });
    expect(has(r.context ?? [], 'runs in the background')).toBe(true);
    const again = await bash($, 'pnpm lint', { agentId: leg, run_in_background: true });
    expect(has(again.context ?? [], 'runs in the background')).toBe(false);
    const other = await legUnderWay($);
    const first = await bash($, 'pnpm test', { agentId: other, run_in_background: true });
    expect(has(first.context ?? [], 'runs in the background')).toBe(true);
  });
  test('a detached or unborn HEAD is read, not said unreadable', async ($, on) => {
    const w = fakeWorld(on);
    const leg = await legUnderWay($);
    for (const [argv, why] of [
      ['git symbolic-ref -q HEAD', 'detached'],
      ['git rev-parse --verify -q HEAD', 'unborn'],
    ] as const) {
      w.git = (a) => (a === argv ? { exitCode: 1, stdout: '' } : null);
      const r = await bash($, `echo ${why}`, { agentId: leg });
      expect(ran(r) && !has(r.context ?? [], 'could not check')).toBe(true);
    }
    // Both reads exiting 1 is no state git has: a read that failed.
    w.git = (a) =>
      a.startsWith('git rev-parse --verify -q HEAD') || a === 'git symbolic-ref -q HEAD'
        ? { exitCode: 1, stdout: '' }
        : null;
    const r = await bash($, 'ls', { agentId: leg });
    expect(has(r.context ?? [], 'could not check whether this command changed HEAD')).toBe(true);
  });
  for (const [argv, part] of [
    ['ls-files -s', 'the staged content'],
    ['git config --list --show-scope', 'the local git config'],
  ] as const) {
    test(`unreadable ${part} is said`, async ($, on) => {
      const w = fakeWorld(on);
      const leg = await legUnderWay($);
      w.fail = (a) => a.includes(argv);
      const r = await bash($, 'ls', { agentId: leg });
      expect(has(r.context ?? [], `could not check whether this command changed ${part}`)).toBe(
        true,
      );
    });
  }
});
