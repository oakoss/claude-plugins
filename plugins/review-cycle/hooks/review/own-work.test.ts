import { describe, expect, test } from 'claude-code/testing';

import {
  endTurn,
  fakeStore,
  fakeWorld,
  review,
  say,
  settle,
  statusOf,
  treeId,
  type World,
} from '../fixtures';

const ROUND_1 = { 'a.ts': 'one', 'gone.ts': 'x' };
// Round 2 adds lines 2 and 3 to a.ts and c.ts, and deletes gone.ts.
const ROUND_2 = { 'a.ts': 'one\ntwo\nthree', 'c.ts': 'new' };
const DIFF = [
  '--- a/a.ts',
  '+++ b/a.ts',
  '@@ -1,0 +2,2 @@',
  '+two',
  '+three',
  '--- /dev/null',
  '+++ b/c.ts',
  '@@ -0,0 +1 @@',
  '+new',
  '--- a/gone.ts',
  '+++ /dev/null',
  '@@ -1 +0,0 @@',
  '-x',
].join('\n');

// git as the tool calls it: the diff only with its prefixes pinned, as a
// user's diff.noprefix would otherwise drop them; each tree's own file list.
function world(on: any, setup: Partial<World> = {}): World {
  const w: World = fakeWorld(on, {
    work: { ...ROUND_1 },
    git: (a: string) => {
      if (a.includes('diff -U0')) {
        return { stdout: a.includes('--dst-prefix=b/') ? DIFF : DIFF.replaceAll(/[ab]\//g, '') };
      }
      const listed = /ls-tree -r -z --name-only (\S+)$/.exec(a);
      if (listed) {
        const files = Object.keys(w.trees.get(listed[1] ?? '') ?? {});
        return { stdout: files.map((f) => `${f}\0`).join('') };
      }
      return null;
    },
    ...setup,
  });
  return w;
}

async function twoRounds($: any, on: any, setup: Partial<World> = {}) {
  const w = world(on, setup);
  await review($);
  const since = treeId(w, ROUND_1);
  w.work = { ...ROUND_2 };
  await review($);
  return since;
}

const counted = async ($: any, since: unknown, findings: object[], confirmation?: unknown) =>
  statusOf(
    await $.tool.call({
      tool: 'mcp__review-cycle__status',
      since,
      findings,
      ...(confirmation === undefined ? {} : { confirmation }),
    }),
  ).ownWork;

// Phase 9 sweeps before the summary, and the sweep ends the round.
const PREMISE_ASK = 'it needs `Premise:` naming the assumption the held fixes shared';
const CONVERGED =
  'Tier: full\nIterations: 3 (converged)\nCost: iteration 1: 1 min\nFindings fixed inline: 0\nFindings deferred: 0';
const summarized = async ($: any) =>
  (
    (await $.tool.call({ tool: 'mcp__review-cycle__summary', text: CONVERGED })) as {
      result: string;
    }
  ).result;
const sweep = ($: any) => $.tool.call({ tool: 'mcp__review-cycle__sweep' });
const held = [
  { path: 'a.ts', line: 2 },
  { path: 'a.ts', line: 3 },
];

describe("a round's findings from the cycle's own fixes", () => {
  test('most of them hold the round', async ($, on) => {
    const since = await twoRounds($, on);
    const own = await counted($, since, [
      { path: '/repo/a.ts', line: 2 },
      { path: './a.ts', line: 3 },
      { path: 'a.ts', line: 1 },
    ]);
    expect(own).toMatchObject({ fromFixes: 2, findings: 3, hold: true });
  });

  test('a held round shows on the prompt hint line through the sweep, until the person answers', async ($, on) => {
    let tail: string | undefined;
    on('ui.render', { component: 'PromptHint' }, (($$: any, e: { props: { tail?: string } }) => {
      tail = e.props.tail;
      const { Text } = $$.ui.resolve(e);
      return h(Text, {}, 'hint');
    }) as any);
    const line = async () => {
      tail = undefined;
      const props = { isDraft: false, isWorking: false, hint: '' };
      await $.ui.mount({
        plugin: 'review-cycle',
        surface: 'terminal',
        component: 'PromptHint',
        props,
      });
      return tail;
    };
    const since = await twoRounds($, on);
    await counted($, since, [
      { path: '/repo/a.ts', line: 2 },
      { path: './a.ts', line: 3 },
      { path: 'a.ts', line: 1 },
    ]);
    await $.tool.call({ tool: 'mcp__review-cycle__sweep' });
    await endTurn($);
    expect(await line()).toBe('review-cycle: findings held for your call');
    await say($, 'apply them');
    expect(await line()).not.toBe('review-cycle: findings held for your call');
  });

  test("a file the fixes added is read from the latest round's tree", async ($, on) => {
    const since = await twoRounds($, on);
    expect(await counted($, since, [{ path: 'c.ts', line: 1 }])).toMatchObject({
      fromFixes: 1,
    });
  });

  test('a finding that a fix deleting a file was wrong counts as the fixes’', async ($, on) => {
    const since = await twoRounds($, on);
    const own = await counted($, since, [{ path: 'gone.ts', fixWrong: true }, { path: 'a.ts' }]);
    expect(own).toMatchObject({ fromFixes: 1, findings: 2, hold: false });
  });

  test('a confirmation pass does not hold', async ($, on) => {
    const since = await twoRounds($, on);
    expect(await counted($, since, [{ path: 'a.ts', line: 2 }], true)).toMatchObject({
      hold: false,
    });
  });

  test('a cycle that held asks its summary for a Premise after the sweep, though it ends converged', async ($, on) => {
    const since = await twoRounds($, on);
    await counted($, since, held);
    expect(await counted($, since, [], true)).toMatchObject({ hold: false });
    await sweep($);
    expect(await summarized($)).toContain(PREMISE_ASK);
  });

  test('the hold outlasts a sweep and a re-review after it', async ($, on) => {
    const since = await twoRounds($, on);
    await counted($, since, held);
    await sweep($);
    await review($);
    await sweep($);
    expect(await summarized($)).toContain(PREMISE_ASK);
  });

  test('a cycle that never held is asked for no Premise', async ($, on) => {
    const since = await twoRounds($, on);
    await counted($, since, [{ path: 'b.ts', line: 9 }]);
    await sweep($);
    expect(await summarized($)).not.toContain('Premise');
  });

  test('a hold counted after the sweep, before the summary, still asks for a Premise', async ($, on) => {
    const since = await twoRounds($, on);
    await sweep($);
    expect(await counted($, since, held)).toMatchObject({ hold: true });
    expect(await summarized($)).toContain(PREMISE_ASK);
  });

  test('a held round is kept once it is counted', async ($, on) => {
    let kept: any = null;
    on('state.set', ($$: unknown, e: { key: string; value: unknown }, next: any) => {
      if (e.key === 'gate') kept = e.value;
      return next(e);
    });
    const since = await twoRounds($, on);
    await ($ as any).session.start({ source: 'startup' });
    await settle();
    kept = null;
    expect(await counted($, since, held)).toMatchObject({ hold: true });
    await settle();
    expect(kept?.value).toMatchObject({ held: true, round: { counted: true } });
  });

  test('findings counted after a kept summary, outside any cycle, hold nothing for the next', async ($, on) => {
    fakeStore(on);
    const since = await twoRounds($, on);
    await sweep($);
    await summarized($);
    expect(await counted($, since, held)).toMatchObject({ hold: true });
    await review($);
    await sweep($);
    expect(await summarized($)).not.toContain('Premise');
  });

  test('a kept summary ends the hold for the next cycle', async ($, on) => {
    fakeStore(on);
    const since = await twoRounds($, on);
    await counted($, since, held);
    await sweep($);
    expect(await summarized($)).toContain(PREMISE_ASK);
    await summarized($);
    await review($);
    await sweep($);
    expect(await summarized($)).not.toContain('Premise');
  });

  test('round 1, diffed against itself, holds nothing', async ($, on) => {
    const w = world(on, {
      git: (a: string) =>
        a.includes('diff -U0')
          ? { stdout: '' }
          : a.includes('ls-tree -r -z')
            ? { stdout: 'a.ts\0' }
            : null,
    });
    await review($);
    const since = treeId(w, ROUND_1);
    expect(await counted($, since, [{ path: 'a.ts', line: 1 }])).toMatchObject({
      fromFixes: 0,
      hold: false,
    });
  });

  for (const [path, said] of [
    ['sub/a.ts', 'not files of the reviewed tree: sub/a.ts.'],
    ['./', 'not files of the reviewed tree: .'],
    ['gone.ts', 'not files of the reviewed tree: gone.ts.'],
  ]) {
    test(`${path} is named, not counted as the original work`, async ($, on) => {
      const since = await twoRounds($, on);
      const own = await counted($, since, [{ path, line: 1 }]);
      expect(own.error).toContain(said);
    });
  }

  for (const [what, since, said] of [
    ['a tree no reviewer was given', 'f'.repeat(40), 'no reviewer this session was given'],
    ['no since at all', undefined, "since must be the cycle's first spawn tree"],
  ]) {
    test(`${what} is refused`, async ($, on) => {
      await twoRounds($, on);
      const own = await counted($, since, [{ path: 'a.ts', line: 2 }]);
      expect(own.error).toContain(said);
    });
  }

  test('a confirmation flag that is not true or false is refused', async ($, on) => {
    const since = await twoRounds($, on);
    expect(await counted($, since, [{ path: 'a.ts', line: 2 }], 'true')).toEqual({
      error: 'confirmation must be true or false',
    });
  });

  for (const [which, step] of [
    ['diff -U0', 'git diff'],
    ['ls-tree', 'git ls-tree'],
  ] as const) {
    test(`${which} failing is named, not counted as none`, async ($, on) => {
      const base = world(on);
      const answer = base.git;
      base.git = (a: string) =>
        a.includes(which) ? { exitCode: 128, stderr: 'fatal: bad object' } : (answer?.(a) ?? null);
      await review($);
      const since = treeId(base, ROUND_1);
      base.work = { ...ROUND_2 };
      await review($);
      expect(await counted($, since, [{ path: 'a.ts', line: 2 }])).toEqual({
        error: `${step} failed: fatal: bad object`,
      });
    });
  }

  test('a status call without findings counts nothing', async ($, on) => {
    await twoRounds($, on);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.ownWork).toBeUndefined();
  });
});
