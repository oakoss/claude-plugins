import { describe, expect, test } from 'claude-code/testing';

import { ASK, asked, fakeWorld, say } from './fixtures';
import { ALL_LEGS } from './review/reviewers';

describe('the off switch', () => {
  // Only a module that names each key as a literal can guard it, so each is tried.
  for (const key of [
    'enabled',
    'publish',
    'stopBefore',
    'prUpdates',
    'nudge',
    'unaskedNotice',
    'sendToTm',
  ])
    test(`only the user can change ${key}`, async ($, on) => {
      fakeWorld(on);
      const change = {
        key: `review-cycle.${key}`,
        value: false,
        previous: true,
        provider: { plugin: 'review-cycle', tier: 'user' as const },
      };
      const byPlugin = await $.config.set({ ...change, origin: { kind: 'plugin', name: 'other' } });
      expect(byPlugin).toEqual({ deny: expect.stringContaining('only by the user') });
      const byUser = await $.config.set({ ...change, origin: { kind: 'composer' } });
      expect(byUser).toEqual({ value: false });
    });
});

// git's answers for a diff of a.ts with `added` and `deleted` lines.
const counted = (added: number, deleted: number) => (a: string) => {
  if (a.includes('--numstat -M')) return { stdout: `${added}\t${deleted}\ta.ts\0` };
  if (a.includes('check-attr')) return { stdout: 'a.ts\0linguist-generated\0unspecified\0' };
  return null;
};
const tier = async ($: any, input: object = {}) =>
  JSON.parse(
    ((await $.tool.call({ tool: 'mcp__review-cycle__tier', ...input })) as { result: string })
      .result,
  );

describe('the tier tool', () => {
  test('reads the paths no reviewer saw, light at 25 changed lines of code', async ($, on) => {
    fakeWorld(on, { git: counted(20, 5) });
    expect(await tier($)).toMatchObject({
      tier: 'light',
      reason: '25 changed lines of code',
      lines: 25,
    });
  });
  test('names the legs a full review spawns, each with its reason', async ($, on) => {
    fakeWorld(on, { git: counted(20, 6) });
    const t = await tier($);
    expect(t.legs.map((p: { leg: string }) => p.leg)).toEqual([...ALL_LEGS]);
  });
  const EVERY_LEG = ALL_LEGS.map((leg) => ({ leg, reason: 'no tier read' }));
  test('a failed read names every leg, for the full review it means', async ($, on) => {
    fakeWorld(on, { fail: (a) => a.includes('--numstat') });
    const t = await tier($);
    expect(t.tier).toBe(null);
    expect(t.legs).toEqual(EVERY_LEG);
  });
  test('nothing in scope names every leg', async ($, on) => {
    fakeWorld(on, { git: (a) => (a.includes('--name-only') ? { stdout: '' } : null) });
    const t = await tier($);
    expect(t).toEqual({ tier: null, empty: 'nothing changed in scope', legs: EVERY_LEG });
  });
  test('input that is not a string names every leg', async ($, on) => {
    fakeWorld(on, {});
    const t = await tier($, { base: 1 });
    expect(t).toEqual({
      tier: null,
      error: 'base and dir are strings when given',
      legs: EVERY_LEG,
    });
  });
  test('is full one line past the limit', async ($, on) => {
    fakeWorld(on, { git: counted(20, 6) });
    const t = await tier($);
    expect(t.tier).toBe('full');
  });
  test('names the failed read rather than tiering light', async ($, on) => {
    fakeWorld(on, { fail: (a) => a.includes('--numstat') });
    const t = await tier($);
    expect(t.tier).toBe(null);
    expect(t.error).toContain('git diff-tree --numstat failed');
  });
  test('reads everything since the merge base of a ref it is given', async ($, on) => {
    const seen: string[] = [];
    const answers = counted(30, 0);
    fakeWorld(on, {
      git: (a) => {
        seen.push(a);
        return a.startsWith('git merge-base') ? { stdout: 'b'.repeat(40) } : answers(a);
      },
    });
    const t = await tier($, { base: 'origin/main' });
    expect(t.tier).toBe('full');
    expect(seen).toContain(`git merge-base --end-of-options origin/main HEAD`);
    expect(seen.some((a) => a.includes(`diff-tree -r -z --numstat -M ${'b'.repeat(40)}`))).toBe(
      true,
    );
  });
});

describe('the status tool', () => {
  test('reports uncovered paths and the push the user asked for', async ($, on) => {
    fakeWorld(on);
    await asked($, ASK.push);
    const r = await $.tool.call({ tool: 'mcp__review-cycle__status' });
    const status = JSON.parse((r as { result: string }).result);
    expect(status.uncovered).toEqual([{ path: 'a.ts', state: 'never-reviewed' }]);
    expect(status.consent.standing).toEqual([expect.objectContaining({ step: 'push' })]);
    expect(status.error).toBe(null);
    expect(status.snapshot).toMatch(/^[0-9a-f]{64}$/);
  });
  test('a snapshot listing too long to read costs only the snapshot', async ($, on) => {
    const cut = { exitCode: 0, stdout: '', isStdoutTruncated: true };
    fakeWorld(on, { git: (a) => (a.includes(' --raw ') ? cut : null) });
    const r = await $.tool.call({ tool: 'mcp__review-cycle__status' });
    const status = JSON.parse((r as { result: string }).result);
    expect(status.snapshot).toBe(null);
    expect(status.snapshotError).toContain('more than 4 MiB');
    expect(status.error).toBe(null);
    expect(status.uncovered).toEqual([{ path: 'a.ts', state: 'never-reviewed' }]);
  });
  test('leaves the rollup out unless asked for it', async ($, on) => {
    fakeWorld(on);
    const read = async (input: object) =>
      JSON.parse(
        ((await $.tool.call({ tool: 'mcp__review-cycle__status', ...input })) as { result: string })
          .result,
      );
    const brief = await read({});
    expect([brief.rounds, brief.cycles, brief.legSpend]).toEqual([undefined, undefined, undefined]);
    expect(brief.uncovered).toEqual([{ path: 'a.ts', state: 'never-reviewed' }]);
    const full = await read({ rollup: true });
    expect(full.legSpend).toEqual([]);
    expect(full).toHaveProperty('rounds');
    expect(full).toHaveProperty('cycles');
  });
  test('reports no grant for a message without one', async ($, on) => {
    fakeWorld(on);
    await say($, 'fix the parser');
    const r = await $.tool.call({ tool: 'mcp__review-cycle__status' });
    expect(JSON.parse((r as { result: string }).result).consent.standing).toEqual([]);
  });
});
