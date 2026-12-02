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
    expect(denied(r, "doesn't ask for a push")).toBe(false);
    expect(denied(r, 'mcp__review-cycle__offer')).toBe(false);
  });
});

describe('with the Publish gate off', () => {
  const off = { options: { publishGate: false } };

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
    expect(denied(await bash($, 'gh pr merge 62'), "doesn't ask for a release")).toBe(true);
    expect(denied(await bash($, 'gh pr merge 62 --admin'), 'past branch protection')).toBe(true);
    await asked($, 'Release #62?');
    expect(ran(await bash($, 'gh pr merge 62'))).toBe(true);
  });
  test('a pull request, a merge and a comment run unasked', off, async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    await say($, 'fix the parser');
    expect(ran(await bash($, 'gh pr create --fill'))).toBe(true);
    expect(ran(await bash($, 'gh pr merge 116'))).toBe(true);
    expect(ran(await bash($, 'gh pr comment 116 --body done'))).toBe(true);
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
  const opts = { options: { enabled: false, publishGate: true } };

  test('an unreviewed push the user asked for runs', opts, async ($, on) => {
    commit(branch(on));
    await asked($, ASK.push);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
  });
  test('a push the user did not ask for is still refused', opts, async ($, on) => {
    commit(branch(on));
    await say($, 'fix the parser');
    expect(denied(await bash($, 'git push origin fix/x'), "doesn't ask for a push")).toBe(true);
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
  test('nothing is gated', { options: { enabled: false, publishGate: false } }, async ($, on) => {
    fakeWorld(on, pushing({ git: remoteSide({}) }));
    await say($, 'fix the parser');
    expect(ran(await bash($, 'git push --force-with-lease'))).toBe(true);
  });
});

describe('with the Publish gate on by name', () => {
  test(
    'it stands on its own, as it does unset',
    { options: { publishGate: true } },
    async ($, on) => {
      const w = branch(on);
      await review($);
      commit(w);
      await say($, 'fix the parser');
      expect(denied(await bash($, 'git push origin fix/x'), "doesn't ask for a push")).toBe(true);
      const s = await status($);
      expect(s.publish).toMatchObject({ on: true });
      expect(s.publish.follows).toBeUndefined();
    },
  );
  test('unset, it follows the Review gate', async ($, on) => {
    fakeWorld(on);
    const s = await status($);
    expect(s.publish).toMatchObject({ on: true, follows: 'Review gate' });
  });
});
