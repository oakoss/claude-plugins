import { describe, expect, test } from 'claude-code/testing';

import { fakeStore, fakeWorld, pending } from '../fixtures';
import { entryId } from './ledger/ledger';

const ON = { options: { sendToTm: true } };
const TM = { '/repo/.config/tm.toml': 'x' };
const BLOCK = [
  'Tier: light',
  'Issue: CPL-1',
  'Iterations: 1 (converged)',
  'Convergence: iteration 1 only',
  'Findings fixed inline: 1',
  '  - a.ts:1 — misses the empty case (codex, above, iteration 1)',
  '',
  'Findings deferred: 0',
].join('\n');

const summarize = async ($: any, text = BLOCK) =>
  ((await $.tool.call({ tool: 'mcp__review-cycle__summary', text })) as { result: string }).result;
const sentTo = (w: ReturnType<typeof fakeWorld>) =>
  w.calls
    .filter((c) => c.argv[0] === 'tm')
    .map((c) =>
      (c.init?.stdin ?? '')
        .trimEnd()
        .split('\n')
        .map((l) => JSON.parse(l)),
    );
const answers =
  (...results: { exitCode?: number; stderr?: string }[]) =>
  (a: string) =>
    a.startsWith('tm ') ? (results.shift() ?? {}) : null;

const record = ($: any, path: string, finding: string) =>
  $.tool.call({
    tool: 'mcp__review-cycle__ledger_record',
    entries: [{ path, kind: 'question', finding, reason: 'unread', source: 'codex' }],
  });

describe('a finished review sent to tm', () => {
  test(
    'goes once, with what the ledger took, and the next one starts afresh',
    ON,
    async ($, on) => {
      fakeStore(on);
      const w = fakeWorld(on, { files: TM, git: answers() });
      await $.tool.call({
        tool: 'mcp__review-cycle__ledger_record',
        entries: [
          { path: 'a.ts', kind: 'rebutted', finding: 'leaks', reason: 'measured', source: 'codex' },
        ],
      } as any);
      expect(await summarize($)).toContain('review-cycle sent 2 findings to tm on CPL-1.');
      expect(await summarize($)).toContain('review-cycle sent 1 finding to tm on CPL-1.');
      const [first, second] = sentTo(w);
      expect(first?.map((l) => [l._type, l.state])).toEqual([
        ['review', undefined],
        ['finding', 'fixed'],
        ['finding', 'rebutted'],
      ]);
      expect(first?.[0]).toMatchObject({
        issue: 'CPL-1',
        commit: w.head,
        at: expect.stringMatching(/^2026-09-26T12:/),
      });
      expect(second).toHaveLength(2);
      expect(second?.[0].id).not.toBe(first?.[0].id);
      const call = w.calls.find((c) => c.argv[0] === 'tm');
      expect(call?.init?.timeoutMs).toBeLessThan(5000);
      expect([call?.argv, call?.init?.cwd]).toEqual([['tm', 'import', '--findings', '-'], '/repo']);
    },
  );

  test('is written as this Claude session, not as the user', ON, async ($, on) => {
    fakeStore(on);
    on('session.id', () => ({ value: 'session-1' }));
    const w = fakeWorld(on, { files: TM, git: answers() });
    await summarize($);
    const call = w.calls.find((c) => c.argv[0] === 'tm');
    expect(call?.env?.CLAUDE_CODE_SESSION_ID).toBe('session-1');
  });

  test('goes only when the user turned it on', async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, { files: TM, git: answers() });
    expect(await summarize($)).not.toContain('to tm');
    expect(sentTo(w)).toEqual([]);
  });

  test('goes nowhere, without a word, from a repository with no tm', ON, async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, { git: answers() });
    expect(await summarize($)).not.toContain('to tm');
    expect(sentTo(w)).toEqual([]);
  });

  test(
    'waits for the pass that keeps the cycle, and keeps the ledger’s part for it',
    ON,
    async ($, on) => {
      fakeStore(on);
      const w = fakeWorld(on, { files: TM, git: answers() });
      await $.tool.call({
        tool: 'mcp__review-cycle__ledger_record',
        entries: [
          {
            path: 'a.ts',
            kind: 'question',
            finding: 'does it?',
            reason: 'unread',
            source: 'codex',
          },
        ],
      } as any);
      const partial = BLOCK.replace('Tier: light\n', '');
      expect(await summarize($, partial)).toContain('did not keep this cycle yet');
      expect(sentTo(w)).toEqual([]);
      expect(await summarize($, partial)).toContain('review-cycle sent 2 findings to tm');
    },
  );

  test('a cycle the store refuses is not sent', ON, async ($, on) => {
    fakeStore(on, { refuse: 'full' });
    const w = fakeWorld(on, { files: TM, git: answers() });
    await summarize($);
    expect(sentTo(w)).toEqual([]);
  });

  test('an Issue tm does not know is left off', ON, async ($, on) => {
    fakeStore(on);
    const unknown = { exitCode: 1, stderr: 'tm: no Issue is CPL-1\n' };
    const w = fakeWorld(on, { files: TM, git: answers(unknown) });
    expect(await summarize($)).toContain(
      'review-cycle sent 1 finding to tm, on no Issue (tm: no Issue is CPL-1).',
    );
    expect(sentTo(w).map((l) => l[0].issue)).toEqual(['CPL-1', undefined]);
  });

  test('a tm that fails or is missing leaves the review kept, and says so', ON, async ($, on) => {
    const store = fakeStore(on);
    const old = { exitCode: 2, stderr: "error: unexpected argument '--findings'\n" };
    const w = fakeWorld(on, { files: TM, git: answers(old) });
    expect(await summarize($)).toContain(
      "review-cycle sent no findings to tm: error: unexpected argument '--findings'",
    );
    w.reject = (a) => a.startsWith('tm ');
    expect(await summarize($)).toMatch(
      /review-cycle may not have sent its findings to tm: .*timed out/,
    );
    // Neither is asked again.
    expect(sentTo(w)).toHaveLength(2);
    expect([...store.keys()].filter((k) => k.startsWith('cycles:'))).toHaveLength(2);
  });

  test('any other refusal is told, not sent on no Issue', ON, async ($, on) => {
    fakeStore(on);
    const locked = { exitCode: 1, stderr: 'tm: database is locked\n' };
    const w = fakeWorld(on, { files: TM, git: answers(locked, { exitCode: 3 }) });
    expect(await summarize($)).toContain('sent no findings to tm: tm: database is locked');
    expect(await summarize($)).toContain('sent no findings to tm: tm exited 3');
    expect(sentTo(w)).toHaveLength(2);
  });

  test('what was left out is counted, sent beside others or alone', ON, async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, { files: TM, git: answers() });
    const bad = '  - the design — too wide (codex, above, iteration 1)';
    expect(await summarize($, BLOCK.replace('\n\n', `\n${bad}\n\n`))).toContain(
      'review-cycle sent 1 finding to tm on CPL-1. 1 left out:',
    );
    expect(await summarize($, BLOCK.replace(/ {2}- a\.ts.*/, bad))).toContain(
      'review-cycle sent no findings to tm. 1 left out:',
    );
    expect(sentTo(w)).toHaveLength(1);
  });

  test('every record of the cycle goes, but none the ledger refused', ON, async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, { files: TM, git: answers() });
    await record($, 'a.ts', 'one');
    await record($, 'gone.ts', 'refused');
    await record($, 'a.ts', 'two');
    await summarize($);
    expect(
      sentTo(w)[0]
        ?.slice(2)
        .map((l) => l.text),
    ).toEqual(['one', 'two']);
  });

  test('an entry resolved again in the same cycle is not sent', ON, async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, { files: TM, git: answers() });
    await record($, 'a.ts', 'one');
    await record($, 'a.ts', 'two');
    await $.tool.call({
      tool: 'mcp__review-cycle__ledger_record',
      resolve: [entryId('a.ts', 'one')],
    } as any);
    await summarize($);
    expect(
      sentTo(w)[0]
        ?.slice(2)
        .map((l) => l.text),
    ).toEqual(['two']);
  });

  test(
    'a first look at the repository that fails keeps and sends nothing, and the next pass does',
    ON,
    async ($, on) => {
      const store = fakeStore(on);
      const w = fakeWorld(on, { root: '/repo', files: TM, git: answers() });
      await record($, 'a.ts', 'one');
      w.root = '/moved';
      w.fail = (a) => a.includes('--show-toplevel');
      expect(await summarize($)).toContain('may not have kept this cycle');
      expect(sentTo(w)).toEqual([]);
      w.root = '/repo';
      w.fail = () => false;
      expect(await summarize($)).toContain('review-cycle sent 2 findings to tm');
      expect([...store.keys()].filter((k) => k.startsWith('cycles:'))).toHaveLength(1);
    },
  );

  test('what another worktree recorded stays out of the review after a move', ON, async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, {
      root: '/repo',
      files: { ...TM, '/wt/.config/tm.toml': 'x' },
      git: answers(),
    });
    await record($, 'a.ts', 'left behind');
    w.root = '/wt';
    await summarize($);
    expect(sentTo(w)[0]?.map((l) => l.text)).toEqual([undefined, 'misses the empty case']);
  });

  test('a look for tm that never answers still gives the summary', ON, async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, { files: TM, git: answers() });
    const looked = new Promise<void>((resolve) => {
      w.fsHangs = resolve;
    });
    const answer = summarize($);
    await looked;
    // The wait is armed just after the look.
    for (let i = 0; i < 50; i++) await Promise.resolve();
    for (const t of w.timers ?? []) if (t.ms === 5000) t.fire();
    expect(await answer).toContain('may not have sent its findings to tm: looking for');
  });

  test('a session id that never comes still sends', ON, async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, { files: TM, git: answers() });
    let ask: (() => void) | undefined;
    const asked = new Promise<void>((resolve) => {
      ask = resolve;
    });
    on('session.id', () => {
      ask?.();
      return pending();
    });
    const answer = summarize($);
    await asked;
    for (let i = 0; i < 50; i++) await Promise.resolve();
    for (const t of w.timers ?? []) if (t.ms === 5000) t.fire();
    expect(await answer).toContain('review-cycle sent 1 finding to tm on CPL-1.');
  });
});
