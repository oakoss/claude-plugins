import { describe, expect, test } from 'claude-code/testing';

import {
  ASK,
  asked,
  bash,
  contextOf,
  denied,
  fakeWorld,
  github,
  has,
  legUnderWay,
  pushing,
  ran,
  remoteSide,
  review,
  say,
  settle,
  statusOf,
  type Run,
  type World,
} from './fixtures';

const BASE = 'b'.repeat(40);
const TIP = 'e'.repeat(40);

// A branch that left the default branch at BASE and commits b.ts, which no
// reviewer saw unless the test reviews it first.
function branch(on: unknown, dry: Record<string, readonly string[]> = {}): World {
  const remote = remoteSide(dry);
  const git = (a: string): Partial<Run> | null => {
    if (a.startsWith('git merge-base ')) return { stdout: `${BASE}\n` };
    if (a.startsWith('git for-each-ref --format=%(objectname) refs/remotes/*/main')) {
      return { stdout: `${BASE}\n` };
    }
    return remote(a);
  };
  return fakeWorld(
    on,
    pushing({
      head: BASE,
      commits: { [BASE]: { 'a.ts': 'one' } },
      work: { 'a.ts': 'one', 'b.ts': 'new' },
      git,
    }),
  );
}

function commit(w: World): void {
  w.commits[TIP] = { ...w.work };
  w.head = TIP;
}

const status = async ($: any) => statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));

describe('with both gates on', () => {
  test('a push both unreviewed and unasked is refused for review, with no question', async ($, on) => {
    commit(branch(on));
    await say($, 'fix the parser');
    const r = await bash($, 'git push origin fix/x');
    expect(denied(r, 'no reviewer saw')).toBe(true);
    expect(denied(r, 'has not asked for a push')).toBe(false);
    expect(denied(r, 'mcp__review-cycle__act_on')).toBe(false);
  });
});

describe('with the Publish gate off', () => {
  const off = { options: { publish: 'off' } };

  test('an unreviewed push is still refused for coverage', off, async ($, on) => {
    commit(branch(on));
    await say($, 'fix the parser');
    expect(denied(await bash($, 'git push origin fix/x'), 'no reviewer saw')).toBe(true);
  });
  test('a reviewed push runs unasked, with no note that it ran unasked', off, async ($, on) => {
    const w = branch(on);
    await review($);
    commit(w);
    await say($, 'fix the parser');
    const r = await bash($, 'git push origin fix/x');
    expect(ran(r)).toBe(true);
    expect(has(contextOf(r), 'without asking')).toBe(false);
  });
  test('a push to the default branch and a tag push run unasked', off, async ($, on) => {
    fakeWorld(
      on,
      pushing({
        git: remoteSide({
          'origin main': [' \trefs/heads/main:refs/heads/main\t1..2'],
          'origin v1': ['*\trefs/tags/v1:refs/tags/v1\t[new tag]'],
        }),
      }),
    );
    await say($, 'fix the parser');
    expect(ran(await bash($, 'git push origin main'))).toBe(true);
    expect(ran(await bash($, 'git push origin v1'))).toBe(true);
  });
  test('a force push and a remote delete still ask', off, async ($, on) => {
    fakeWorld(on, pushing({ git: remoteSide({}) }));
    await say($, 'fix the parser');
    expect(denied(await bash($, 'git push --force-with-lease'), 'force push')).toBe(true);
    expect(denied(await bash($, 'git push origin --delete old'), 'deletes')).toBe(true);
  });
  test('a release still asks, and --admin is still refused', off, async ($, on) => {
    fakeWorld(on, { git: github('oakum/version-packages') });
    await say($, 'fix the parser');
    expect(denied(await bash($, 'gh pr merge 62'), 'has not asked for a release')).toBe(true);
    expect(denied(await bash($, 'gh pr merge 62 --admin'), 'past branch protection')).toBe(true);
    await asked($, 'Release #62?');
    expect(ran(await bash($, 'gh pr merge 62'))).toBe(true);
  });
  test('a pull request, a merge and a comment run unasked, with no note', off, async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    await say($, 'fix the parser');
    for (const command of [
      'gh pr create --fill',
      'gh pr merge 116',
      'gh pr comment 116 --body done',
    ]) {
      const r = await bash($, command);
      expect(ran(r), command).toBe(true);
      expect(has(contextOf(r), 'without asking'), command).toBe(false);
    }
  });
  test('a push whose dry run shows a force or a delete still asks', off, async ($, on) => {
    fakeWorld(
      on,
      pushing({
        git: remoteSide({
          '': ['+\trefs/heads/fix/x:refs/heads/fix/x\tabc...def (forced update)'],
          origin: ['-\t:refs/heads/old\t[deleted]'],
        }),
      }),
    );
    await say($, 'fix the parser');
    expect(denied(await bash($, 'git push'), 'it force-updates `fix/x`')).toBe(true);
    expect(denied(await bash($, 'git push origin'), 'it deletes `old`')).toBe(true);
  });
  test('a tag written through GitHub runs, unless it is deleted', off, async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    await say($, 'fix the parser');
    const write = 'gh api repos/o/r/git/refs -f ref=refs/tags/v1 -f sha=abc';
    expect(ran(await bash($, write))).toBe(true);
    const gone = await bash($, 'gh api -X DELETE repos/o/r/git/refs/tags/v1');
    expect(ran(gone)).toBe(false);
  });
  test('a GraphQL ref mutation still asks, since the gate cannot read it', off, async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    await say($, 'fix the parser');
    const del = `gh api graphql -f query='mutation { deleteRef(input:{refId:"x"}) { clientMutationId } }'`;
    const r = await bash($, del);
    expect(ran(r)).toBe(false);
    expect(denied(r, 'the gate does not read which branch a GraphQL mutation writes')).toBe(true);
  });
  test('gh stack link runs on the default branch', off, async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    await say($, 'fix the parser');
    const r = await bash($, 'gh stack link main feat/a');
    expect(denied(r, 'Push to `main`?')).toBe(false);
    expect(ran(r)).toBe(true);
  });
  test("a subagent's commit and push run", off, async ($, on) => {
    fakeWorld(on, pushing({ git: remoteSide({}) }));
    await say($, 'fix the parser');
    expect(ran(await bash($, 'git commit -m x', { agentId: 'helper' }))).toBe(true);
    expect(ran(await bash($, 'git push', { agentId: 'helper' }))).toBe(true);
  });
  test('a subagent may open a pull request', off, async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    await say($, 'fix the parser');
    expect(ran(await bash($, 'gh pr create --fill', { agentId: 'helper' }))).toBe(true);
  });
  test('the status tool says which gate is off', off, async ($, on) => {
    fakeWorld(on);
    const s = await status($);
    expect(s.review).toMatchObject({ on: true });
    expect(s.publish).toMatchObject({ on: false });
    expect(s.publish.follows).toBeUndefined();
    expect(s.mayPush).toBe(true);
  });
});

describe('with the Review gate off and the Publish gate on', () => {
  const opts = { options: { enabled: false, publish: 'on' } };

  test('an unreviewed push the user asked for runs', opts, async ($, on) => {
    commit(branch(on));
    await asked($, ASK.push);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
  });
  test('a push the user did not ask for is still refused', opts, async ($, on) => {
    commit(branch(on));
    await say($, 'fix the parser');
    expect(denied(await bash($, 'git push origin fix/x'), 'has not asked for a push')).toBe(true);
  });
  test(
    'a review run while off is recorded, so coverage shrinks and the record keeps it',
    opts,
    async ($, on) => {
      fakeWorld(on);
      let kept: any = null;
      on('state.set', ($$: unknown, e: { key: string; value: unknown }, next: any) => {
        if (e.key === 'gate') kept = e.value;
        return next(e);
      });
      await say($, 'fix the parser');
      const before = await status($);
      expect(before.uncovered).toEqual([{ path: 'a.ts', state: 'never-reviewed' }]);
      await review($);
      const after = await status($);
      expect(after.uncovered).toEqual([]);
      await say($, 'and the lexer');
      await settle();
      expect(kept?.value.reviews).toHaveLength(1);
    },
  );
  test('a contents-API write is a push: refused unasked, run once asked', opts, async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    const write = 'gh api -X PUT repos/o/r/contents/a.md -f branch=fix/x -f message=m';
    await say($, 'fix the parser');
    const r = await bash($, write);
    expect(denied(r, 'has not asked for a push')).toBe(true);
    expect(denied(r, 'no reviewer sees')).toBe(false);
    await asked($, ASK.push);
    expect(ran(await bash($, write))).toBe(true);
  });
  test('a GraphQL commit asks, even after a push is granted', opts, async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    const query =
      'mutation { createCommitOnBranch(input:{branch:{repositoryNameWithOwner:"o/r", branchName:"fix/x"}}) { clientMutationId } }';
    const commit = `gh api graphql -f query='${query}'`;
    const why = 'the gate does not read which branch a GraphQL commit writes';
    await say($, 'fix the parser');
    const unasked = await bash($, commit);
    expect(denied(unasked, why)).toBe(true);
    expect(denied(unasked, 'publish it with `git push`')).toBe(true);
    await asked($, ASK.push);
    const granted = await bash($, commit);
    expect(ran(granted)).toBe(false);
    expect(denied(granted, why)).toBe(true);
    expect(denied(granted, 'publish it with `git push`')).toBe(true);
    expect(denied(granted, 'Write the')).toBe(false);
  });
  test('gh stack sync is not refused for review', opts, async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    await asked($, ASK.stackLease);
    expect(denied(await bash($, 'gh stack sync'), 'reviewer saw')).toBe(false);
  });
  test(
    'a commit and a push in one command are not refused for their shape',
    opts,
    async ($, on) => {
      fakeWorld(on, pushing({ git: remoteSide({}) }));
      await asked($, ASK.push);
      expect(denied(await bash($, 'git commit -m x && git push'), 'in one command')).toBe(false);
    },
  );
  test("a reviewer's command is not compared", opts, async ($, on) => {
    const w = fakeWorld(on);
    w.shell = () => {
      w.work['a.ts'] = 'two';
    };
    const leg = await legUnderWay($);
    const r = await bash($, "sed -i '' s/one/two/ a.ts", { agentId: leg });
    expect(has(contextOf(r), 'the repository under review')).toBe(false);
    const s = await status($);
    expect(s.reviewerChanges).toEqual([]);
  });
  test('a stack push to two remotes is refused without naming review', opts, async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    await asked($, ASK.stackLease);
    const r = await bash($, 'gh stack push --remote a --remote b');
    expect(denied(r, 'tell which remote its leased push overwrites')).toBe(true);
    expect(denied(r, 'reviewer saw')).toBe(false);
  });
  test('a reviewer may edit the repository it reviews', opts, async ($, on) => {
    fakeWorld(on);
    const leg = await legUnderWay($);
    const r = await ($ as any).tool.call({
      tool: 'Edit',
      file_path: '/repo/a.ts',
      old_string: 'a',
      new_string: 'b',
      agentId: leg,
    });
    expect(denied(r, 'do not edit the repository')).toBe(false);
  });
  test('the status tool says the Review gate is off', opts, async ($, on) => {
    fakeWorld(on);
    const s = await status($);
    expect(s.review).toMatchObject({ on: false, enforces: 'nothing' });
    expect(s.publish).toMatchObject({ on: true });
  });
});

describe('with the Review gate off and the Publish gate unset', () => {
  const opts = { options: { enabled: false } };

  test('the Publish gate follows it, so nothing is gated', opts, async ($, on) => {
    commit(branch(on));
    await say($, 'fix the parser');
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
    const r = await ($ as any).tool.call({ tool: 'mcp__review-cycle__status' });
    expect(r.result).toContain('both switched off');
  });
});

describe('with both gates off by name', () => {
  test('nothing is gated', { options: { enabled: false, publish: 'off' } }, async ($, on) => {
    fakeWorld(on, pushing({ git: remoteSide({}) }));
    await say($, 'fix the parser');
    expect(ran(await bash($, 'git push --force-with-lease'))).toBe(true);
  });
  test(
    'a session started then registers no status tool',
    { options: { enabled: false, publish: 'off' } },
    async ($, on) => {
      const w = fakeWorld(on);
      await ($ as any).session.start({ source: 'startup' });
      expect(w.registered).toContain('tier');
      expect(w.registered).not.toContain('status');
    },
  );
});

describe('with the Publish gate on by name', () => {
  test('on stands on its own', { options: { publish: 'on' } }, async ($, on) => {
    const w = branch(on);
    await review($);
    commit(w);
    await say($, 'fix the parser');
    expect(denied(await bash($, 'git push origin fix/x'), 'has not asked for a push')).toBe(true);
    const s = await status($);
    expect(s.publish).toMatchObject({ on: true });
    expect(s.publish.follows).toBeUndefined();
  });
  test('unset, it follows the Review gate', async ($, on) => {
    fakeWorld(on);
    const s = await status($);
    expect(s.publish).toMatchObject({ on: true, follows: 'Review gate' });
  });
});

describe('with the Publish gate unset or set outside its options', () => {
  // The engine fills in the default, follow, for both (measured on 2.1.334).
  const cases: Record<string, string | boolean>[] = [
    { enabled: false },
    { enabled: false, publish: 'yes' },
  ];
  for (const options of cases) {
    test(
      `it follows the Review gate off: ${JSON.stringify(options)}`,
      { options },
      async ($, on) => {
        commit(branch(on));
        await say($, 'fix the parser');
        expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
      },
    );
  }
});
