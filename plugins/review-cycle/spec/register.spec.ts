import { describe, expect, test } from 'vitest';

import { readCommand } from '../hooks/base/shell/command';
import { baseState } from '../hooks/base/state';
import { register } from '../hooks/register';

// The test kit cannot load a plugin with options set, so the switch is
// exercised here by calling register with a recording `on`.

type Handler = (...args: unknown[]) => unknown;
type Next = (e: unknown) => Promise<unknown>;

// Every handler registered for each `event:matcher`, in registration order.
function load(
  enabled: boolean,
  stopBefore?: string,
  more: Record<string, unknown> = {},
): Map<string, Handler[]> {
  const hooks = new Map<string, Handler[]>();
  const on = (event: string, a: unknown, b?: unknown) => {
    const matcher = typeof a === 'function' ? undefined : (a as { tool?: string; key?: string });
    const handler = (typeof a === 'function' ? a : b) as Handler;
    const key = `${event}:${matcher?.tool ?? matcher?.key ?? ''}`;
    hooks.set(key, [...(hooks.get(key) ?? []), handler]);
    return { catch: (caught: Handler) => hooks.set(`${key}:catch`, [caught]) };
  };
  (register as unknown as (on: unknown, options: unknown) => void)(on, {
    enabled,
    stopBefore,
    ...more,
  });
  return hooks;
}

// Runs a tool call through every handler for it, first registered outermost.
function chain(handlers: Handler[], $: unknown, bottom: Next): Next {
  let next = bottom;
  for (const h of handlers.toReversed()) {
    const inner = next;
    next = (e) => Promise.resolve(h($, e, inner));
  }
  return next;
}

// The engine's order between one plugin's hooks is not specified, so both.
function bothOrders(handlers: Handler[], $: unknown, bottom: Next, e: unknown) {
  return Promise.all([chain(handlers, $, bottom)(e), chain(handlers.toReversed(), $, bottom)(e)]);
}

const SETTINGS = '/home/u/.claude/settings.json';
const ON = '{"enabledPlugins":{"review-cycle@oakoss":true}}';

// Enough of `$` for the Edit and Write hooks: the file reads as ON, and git
// finds no repository.
const $ = {
  fs: {
    exists: () => Promise.resolve(true),
    read: () => Promise.resolve(ON),
    stat: () => Promise.resolve({ kind: 'file', size: ON.length, mtimeMs: 0 }),
  },
  process: {
    run: () =>
      Promise.resolve({ exitCode: 128, stdout: '', stderr: 'fatal: not a git repository' }),
  },
};

const CALLS = [
  [
    'tool.call:Edit',
    { tool: 'Edit', file_path: SETTINGS, old_string: 'true', new_string: 'false' },
  ],
  ['tool.call:Write', { tool: 'Write', file_path: SETTINGS, content: ON.replace('true', 'false') }],
] as const;
const edited = () => Promise.resolve({ result: 'edited' });
const answered = () => Promise.resolve({});

describe('with the gate switched off', () => {
  test('nothing is gated, an edit or write to its own switch included', () => {
    const hooks = load(false);
    expect(hooks.has('tool.call:Edit')).toBe(false);
    expect(hooks.has('tool.call:Write')).toBe(false);
    expect(hooks.has('tool.call:Bash')).toBe(false);
    expect(hooks.has('prompt.submit:')).toBe(false);
  });
});

describe('each switch registers its own hooks', () => {
  test('the Review gate off keeps the settings guard and the leg record, and drops containment', () => {
    const hooks = load(false, undefined, { publish: 'on' });
    expect(hooks.get('tool.call:Edit')).toHaveLength(1);
    expect(hooks.get('tool.call:Write')).toHaveLength(1);
    expect(hooks.has('tool.call:NotebookEdit')).toBe(false);
    expect(hooks.has('agent.spawn:')).toBe(true);
    expect(hooks.has('tool.call:Bash')).toBe(true);
    expect(hooks.has('tool.call:mcp__review-cycle__act_on')).toBe(true);
  });
  test('the Publish gate off keeps the review hooks and act_on', () => {
    const hooks = load(true, undefined, { publish: 'off' });
    expect(hooks.get('tool.call:Edit')).toHaveLength(3);
    expect(hooks.has('agent.spawn:')).toBe(true);
    expect(hooks.has('tool.call:mcp__review-cycle__act_on')).toBe(true);
  });
  test('only the user changes the Publish gate', () => {
    expect(load(true).has('config.set:review-cycle.publish')).toBe(true);
  });
});

describe('the findings ledger with the gate off', () => {
  test('its tools and the scratch tools are served and registered, and nothing of the gate starts', async () => {
    const hooks = load(false);
    expect(hooks.has('tool.call:mcp__review-cycle__ledger')).toBe(true);
    expect(hooks.has('tool.call:mcp__review-cycle__ledger_record')).toBe(true);
    expect(hooks.has('tool.call:mcp__review-cycle__scratch')).toBe(true);
    expect(hooks.has('tool.call:mcp__review-cycle__sweep')).toBe(true);
    expect(hooks.has('tool.call:mcp__review-cycle__tier')).toBe(true);
    const registered: string[] = [];
    const runs: unknown[] = [];
    const $$ = {
      tool: { register: (t: { name: string }) => Promise.resolve(void registered.push(t.name)) },
      process: { run: (...a: unknown[]) => Promise.resolve(void runs.push(a)) },
      clock: { after: () => ({ cancel: () => null }) },
      ui: { toast: () => null },
    };
    const [start] = hooks.get('session.start:') ?? [];
    const out = await start?.($$, { source: 'startup' }, (e: unknown) => Promise.resolve({ e }));
    expect(out).toEqual({ e: { source: 'startup' } });
    expect(registered).toEqual([
      'ledger',
      'ledger_record',
      'scratch',
      'sweep',
      'codex_log',
      'codex_command',
      'tier',
      'summary',
    ]);
    expect(runs).toEqual([]);
  });
});

describe('with the gate on', () => {
  test('reviewer containment, the switch guard and the hint line all hook Edit and Write', () => {
    const hooks = load(true);
    expect(hooks.get('tool.call:Edit')).toHaveLength(3);
    expect(hooks.get('tool.call:Write')).toHaveLength(3);
  });
  test('the stop-before value from the options reaches the gate', async () => {
    const logs: string[] = [];
    const $$ = {
      ...$,
      env: { get: () => Promise.resolve(null) },
      plugin: { name: 'review-cycle', root: '/plugins/review-cycle' },
      fs: { ...$.fs, list: () => Promise.reject(new Error('none')) },
      session: { cwd: () => Promise.resolve('/tmp'), root: () => Promise.resolve('/tmp') },
      settings: { read: () => Promise.resolve({}) },
      ui: { log: (text: string) => void logs.push(text) },
    };
    const e = { tool: 'Bash', command: 'gh pr create --fill' };
    const runs = Object.assign(() => edited(), { signal: { aborted: false } });
    const turnEnd = { answer: 'done', reason: 'answer' };
    // Outside a repository nothing is journaled, so the turn's end names the
    // step as unkept with the notice on or off; gate.test.ts covers the notice.
    const unkept =
      'review-cycle: ran without asking this turn and could not keep the record of: a pull request (not in a git repository, which the record is kept by).';
    // `never stop` is a retired rung (ladder.ts RETIRED).
    for (const hooks of [load(true, 'never stop', { unaskedNotice: true }), load(true, 'merge')]) {
      logs.length = 0;
      const [bashHook] = hooks.get('tool.call:Bash') ?? [];
      const told = (await bashHook?.($$, e, runs)) as { result: string; context?: string[] };
      expect(told.result).toBe('edited');
      expect(told.context?.join('\n') ?? '').not.toContain('without asking');
      expect(logs).toEqual([]);
      const [ended] = hooks.get('turn.complete:') ?? [];
      await ended?.($$, turnEnd, answered);
      expect(logs).toEqual([unkept]);
    }
    const [unset] = load(true).get('tool.call:Bash') ?? [];
    expect(await unset?.($$, e, runs)).toEqual({
      deny: expect.stringContaining('has not asked for a pull request'),
    });
  });
  test('a marketplace removal is judged by the marketplace review-cycle came from', async () => {
    const $$ = {
      ...$,
      env: { get: () => Promise.resolve(null) },
      plugin: { name: 'review-cycle', root: '/u/.claude/plugins/cache/oakoss/review-cycle/0.32.0' },
      fs: { ...$.fs, list: () => Promise.reject(new Error('none')) },
      session: { cwd: () => Promise.resolve('/tmp'), root: () => Promise.resolve('/tmp') },
      settings: { read: () => Promise.resolve({}) },
      ui: { log: () => null },
    };
    const runs = Object.assign(() => edited(), { signal: { aborted: false } });
    const [bash] = load(true).get('tool.call:Bash') ?? [];
    const run = (command: string) => bash?.($$, { tool: 'Bash', command }, runs);
    expect(await run('claude plugin marketplace remove other')).toMatchObject({ result: 'edited' });
    expect(await run('claude plugin marketplace remove oakoss')).toEqual({
      deny: expect.stringContaining('only by the user'),
    });
  });
  test('an edit or write to its own switch is refused, whichever hook runs first', async () => {
    const hooks = load(true);
    for (const [key, e] of CALLS) {
      const results = await bothOrders(hooks.get(key) ?? [], $, edited, e);
      for (const r of results) {
        expect(r, key).toEqual({ deny: expect.stringContaining('only by the user') });
      }
    }
  });
});

// Deep enough to overflow the settings check, which the handler must not run again.
const deep = (command: string) => `${'('.repeat(2000)}${command}${')'.repeat(2000)}`;

function failed(e: unknown) {
  const [caught] = load(true).get('tool.call:Bash:catch') ?? [];
  const next = Object.assign(() => edited(), {
    called: false,
    error: { kind: 'error', message: 'Maximum call stack size exceeded' },
  });
  return caught?.($, e, next);
}

describe('when the Bash check throws', () => {
  // A worker thread's larger stack would let the handler read it unnoticed.
  test('the command overflows the settings check', () => {
    expect(() => readCommand(deep('ls')).touchesGate).toThrow(RangeError);
  });
  test('a commit is refused', async () => {
    expect(await failed({ tool: 'Bash', command: deep('git commit -m x') })).toEqual({
      deny: expect.stringContaining('the gate failed'),
    });
  });
  test.each([
    'claude plugin uninstall review-cycle@oakoss',
    'claude plugin disable review-cycle@oakoss',
    `echo '{"enabledPlugins":{"review-cycle@oakoss":false}}' > .claude/settings.local.json`,
    'echo {} &> ~/.claude/settings.json',
    './scripts/apply.sh .claude/settings.local.json',
    './scripts/sync-settings.sh "$CLAUDE_CONFIG_DIR"',
  ])('%s, which may switch the gate off, is refused', async (command) => {
    expect(await failed({ tool: 'Bash', command: deep(command) })).toEqual({
      deny: expect.stringContaining('the gate failed'),
    });
  });
  test.each([
    'cpu --all',
    'cpm oakoss',
    'x && cpd -a',
    'deep2',
    'c plugin uninstall --all',
    'cpl uninstall --all',
    'ls; c plugin disable -a',
    'c --version; d -a',
    'cpl list; e -a',
    'd -a',
    'e -a',
  ])('%s, an alias that may switch the gate off, is refused', async (command) => {
    const kept = baseState.shellAliases;
    baseState.shellAliases = new Map([
      ['cpu', 'claude plugin uninstall'],
      ['cpm', 'claude plugin marketplace remove'],
      ['cpd', 'claude plugin disable'],
      ['deep2', 'cpu --all'],
      ['c', 'claude'],
      ['cpl', 'claude plugin'],
      ['d', 'c plugin disable'],
      ['e', 'cpl disable'],
      ['ll', 'ls -l'],
      ['ls', 'ls -G'],
    ]);
    try {
      expect(await failed({ tool: 'Bash', command: deep(command) })).toEqual({
        deny: expect.stringContaining('the gate failed'),
      });
      for (const harmless of ['ll', 'ls src']) {
        expect(await failed({ tool: 'Bash', command: deep(harmless) })).toEqual({
          result: 'edited',
          context: [expect.stringContaining('could not watch this command')],
        });
      }
    } finally {
      baseState.shellAliases = kept;
    }
  });
  test('a plain command runs with a note', async () => {
    expect(await failed({ tool: 'Bash', command: deep('ls') })).toEqual({
      result: 'edited',
      context: [expect.stringContaining('could not watch this command')],
    });
  });
  test('a command whose reading throws again is refused', async () => {
    const kept = baseState.shellAliases;
    baseState.shellAliases = new ThrowingAliases();
    try {
      expect(await failed({ tool: 'Bash', command: 'ls' })).toEqual({
        deny: expect.stringContaining('the gate failed'),
      });
    } finally {
      baseState.shellAliases = kept;
    }
  });
});

// Stands in for a reader bug, since no command text makes the reader throw.
class ThrowingAliases extends Map<string, string> {
  override get(): string | undefined {
    throw new Error('alias read failed');
  }
  override has(): boolean {
    throw new Error('alias read failed');
  }
}
