import { execFileSync } from 'node:child_process';
import type * as childProcess from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { claudeReviewer } from '../../claude-review';
import { reviewPass } from '../../hooks/review/receipt';
import { reviewRequest } from '../../hooks/review/request';
import { subscriptionSession } from '../../scripts/claude-billing';

const cli = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (load) => {
  const real = await load<typeof childProcess>();
  return {
    ...real,
    spawnSync: (file: string, args: string[], options: object) =>
      file === 'git' ? real.spawnSync(file, args, options) : cli(file, args, options),
  };
});

const login = {
  loggedIn: true,
  apiProvider: 'firstParty',
  authMethod: 'claude.ai',
  subscriptionType: 'max',
  email: 'review@example.org',
  orgId: 'org',
  storedLoginOrganizationUuid: 'org',
  storedClaudeAiLogin: true,
  loginExpiresAt: '2099-01-01T00:00:00Z',
};
const statusScreen =
  'Version: 2.1.353\nEmail: review@example.org\nModel: sonnet (claude-sonnet-5-5)\nSetting sources: Command line arguments';
const usage = `${statusScreen}\nCurrent week (all models)\nUsage credits are off · /usage-credits to turn them on`;
const finding = {
  path: 'total.js',
  line: 1,
  severity: 'important',
  description: 'Subtracts the amount',
  evidence: 'total(1, 2) is -1',
  recommendation: 'Use addition',
};
const success = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  structured_output: { findings: [finding] },
};

function terminalProbe(initial: string, update: string, redraw: string, version = '2.1.353') {
  const helper = fileURLToPath(new URL('../../scripts/claude-usage.py', import.meta.url));
  const fake = `
import os, tty, time
tty.setraw(0)
def expect(data):
    for byte in data:
        assert os.read(0, 1) == bytes([byte])
print("Claude Code v${version} Safe mode: ❯", flush=True)
expect(b"/status\\r")
print("Setting sources: Command line arguments\\nesc to close", flush=True)
expect(b"\\x1b")
print("Settings dialog dismissed", flush=True)
expect(b"/usage\\r")
print(${JSON.stringify(initial)} + "\\nesc to close", flush=True)
print(${JSON.stringify(update)} + "\\nesc to close", flush=True)
while os.get_terminal_size().columns != 180:
    time.sleep(0.01)
print(${JSON.stringify(redraw)} + "\\nesc to close", flush=True)
time.sleep(3)
`;
  return execFileSync(
    '/usr/bin/python3',
    ['-I', helper, 'usage', '2.1.353', '/usr/bin/python3', '-I', '-c', fake],
    { encoding: 'utf8', timeout: 5000 },
  );
}

const loading = '✢ Loading usage data…';
const off = 'Usage credits are off · /usage-credits to turn them on';
const loaded = `Current week (all models)\n${off}`;

test('the terminal probe returns the refreshed screen without the cached credit setting', () => {
  const screen = terminalProbe(
    `${off}\nRefreshing usage…`,
    '',
    'Current week (all models)\nUsage credits are on',
  );
  expect(screen).toContain('Usage credits are on');
  expect(screen).not.toContain('Usage credits are off');
});

test('a cold usage dialog requires a completed load and a fresh redraw', () => {
  expect(terminalProbe(loading, loaded, loaded)).toContain(off);
});

test.each([
  [loaded, loaded, loaded],
  [`${loading}\nRefreshing usage…`, loaded, loaded],
  [loading, `${loaded}\n100% used`, loaded],
  [loading, `${loaded}\nRefreshing usage…`, loaded],
  [loading, 'Current week (all models)', loaded],
  [loading, 'Usage credits are on', loaded],
  [loading, 'Failed to fetch usage', loaded],
  [loading, 'Loading usage data…', loaded],
  [loading, loaded, `${loaded}\nLoading usage data…`],
  [loading, loaded, off],
])('refuses an inconclusive usage transition %#', (initial, update, redraw) => {
  expect(() => terminalProbe(initial, update, redraw)).toThrow(
    expect.objectContaining({ status: 1 }),
  );
});
const output = (value: unknown) => ({ status: 0, stdout: JSON.stringify(value) });
let repo: string;
function git(...args: string[]) {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
}
beforeEach(() => {
  cli.mockReset();
  repo = mkdtempSync(join(tmpdir(), 'claude fixture-'));
  git('init', '-q');
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(repo, { recursive: true, force: true });
});

async function review(runner = claudeReviewer(repo)) {
  const base = execFileSync('git', ['mktree'], { cwd: repo, encoding: 'utf8', input: '' }).trim();
  const path = join(repo, 'total.js');
  writeFileSync(path, 'const total = (a, b) => a - b;');
  git('add', 'total.js');
  const tree = git('write-tree').trim();
  const diff = git('diff', '--no-ext-diff', '--no-textconv', '--binary', base, tree, '--');
  writeFileSync(path, 'private local edit');
  const request = await reviewRequest({
    cycleId: 'isolated',
    iteration: 1,
    tier: 'full',
    pass: 'review',
    base,
    head: base,
    tree,
    scope: { uncommitted: true },
    diff,
    intent: 'Add the amounts',
    paths: ['total.js'],
    checks: ['pnpm test'],
    legs: [{ provider: 'claude', role: 'general', required: true }],
  });
  return reviewPass(request, 'coordinator').run('claude/general', runner);
}

test.each([
  { status: 0, stdout: statusScreen },
  { status: 0, stdout: usage.replace('are off', 'are on') },
  { status: 0, stdout: `${usage}\nRefreshing usage…` },
  { status: 0, stdout: usage.replace('Command line arguments', 'Managed settings') },
  { status: 0, stdout: usage.replace('2.1.353', 'unknown') },
  { status: 0, stdout: usage.replace(login.email, 'other@example.org') },
  { status: 0, stdout: `${usage}\n100% used` },
  { status: 1, stdout: usage },
  { error: { code: 'ETIMEDOUT' } },
])('skips an inconclusive usage or settings check', async (screen) => {
  cli.mockReturnValueOnce(output(login)).mockReturnValueOnce(screen);
  expect(await review()).toMatchObject({ outcome: 'skipped' });
  expect(cli).toHaveBeenCalledTimes(2);
  expect(cli.mock.calls[1]?.[1]).toContain('usage');
});

test('a different startup version stops before dialog commands and reports only the version', () => {
  expect(() => terminalProbe(loading, loaded, loaded, '2.1.354')).toThrow(
    expect.objectContaining({ status: 1, stdout: 'Version: 2.1.354\n' }),
  );
});

test.each([
  { status: 1, stdout: 'Version: 2.1.354\n' },
  { status: 0, stdout: usage.replace('2.1.353', '2.1.354') },
])('identifies both CLI versions without dispatching a review', async (screen) => {
  cli.mockReturnValueOnce(output(login)).mockReturnValueOnce(screen);
  expect(await review()).toMatchObject({
    outcome: 'skipped',
    reason: 'Claude Code 2.1.354 detected. Subscription controls verified only for 2.1.353.',
  });
  expect(cli).toHaveBeenCalledTimes(2);
});

test('first review verifies once, hits do not extend the day, and a new session starts cold', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const start = Date.now();
  const runner = claudeReviewer(repo);
  const day = 86_400_000;
  cli.mockImplementation((_file, args) => {
    if (args.includes('auth')) return output(login);
    if (args.includes('-p')) return output(success);
    return { status: 0, stdout: args.includes('usage') ? usage : statusScreen };
  });
  expect(cli).not.toHaveBeenCalled();
  expect(await review(runner)).toMatchObject({ verifiedAt: start });
  vi.setSystemTime(start + day - 1);
  expect(await review(runner)).toMatchObject({ verifiedAt: start });
  vi.setSystemTime(start + day);
  expect(await review(runner)).toMatchObject({ verifiedAt: start + day });
  expect(await review()).toMatchObject({ verifiedAt: start + day });
  expect(
    cli.mock.calls.filter(([file]) => file === '/usr/bin/python3').map(([, args]) => args[2]),
  ).toEqual(['usage', 'status', 'usage', 'usage']);
});

test('concurrent requests share one probe and reject a different login before dispatch', async () => {
  const session = subscriptionSession('claude');
  const options = { cwd: repo, env: {}, encoding: 'utf8', killSignal: 'SIGKILL' } as const;
  cli
    .mockReturnValueOnce(output(login))
    .mockReturnValueOnce(output(login))
    .mockReturnValueOnce({ status: 0, stdout: usage });
  const [a, b] = await Promise.all([session.verify(options), session.verify(options)]);
  expect(a).toBeDefined();
  expect(a).toBe(b);
  expect(cli).toHaveBeenCalledTimes(3);
  cli.mockReturnValueOnce(output({ ...login, orgId: 'new', storedLoginOrganizationUuid: 'new' }));
  if (!a) throw new Error('Missing proof');
  expect(session.current(a, options)).toBe(false);
});

test('quota exhaustion clears session verification before the next review', async () => {
  const runner = claudeReviewer(repo);
  simulateSubscription();
  cli.mockReturnValueOnce(output({ error: 'rate_limit' }));
  expect(await review(runner)).toMatchObject({ outcome: 'skipped' });
  cli.mockReturnValueOnce(output(login)).mockReturnValueOnce({ status: 0, stdout: statusScreen });
  expect(await review(runner)).toMatchObject({ outcome: 'skipped' });
  expect(cli.mock.calls.at(-1)?.[1]).toContain('usage');
});

test.each([
  { ...login, orgId: 'other' },
  { ...login, loginExpiresAt: '2020-01-01T00:00:00Z' },
  { ...login, apiKeySource: 'environment' },
  { ...login, apiProvider: 'bedrock' },
  { ...login, authMethod: 'api_key' },
  { ...login, loggedIn: false },
  {},
])('authentication alone never starts a model turn for %j', async (status) => {
  cli.mockReturnValueOnce(output(status));
  expect(await review()).toMatchObject({ outcome: 'skipped', required: true });
  expect(cli).toHaveBeenCalledTimes(1);
  expect(cli.mock.calls[0]?.[1]).toEqual([
    '--safe-mode',
    '--restricted',
    '--strict-mcp-config',
    '--settings',
    '{"fallbackModel":[],"switchModelsOnFlag":false}',
    '--model',
    'sonnet',
    'auth',
    'status',
    '--json',
  ]);
});

test.each([
  { status: 0, stdout: 'not json' },
  { status: 1, stdout: JSON.stringify(login) },
  { error: { code: 'ETIMEDOUT' } },
])('a failed authentication probe stops before the review', async (probe) => {
  cli.mockReturnValueOnce(probe);
  expect(await review()).toMatchObject({ outcome: 'skipped' });
  expect(cli).toHaveBeenCalledTimes(1);
  expect(existsSync(cli.mock.calls[0]?.[2].cwd)).toBe(false);
});

function simulateSubscription() {
  cli
    .mockReturnValueOnce(output(login))
    .mockReturnValueOnce({ status: 0, stdout: usage })
    .mockReturnValueOnce(output(login));
}

test('the simulated reviewer gets a read-only snapshot and returns the seeded defect', async () => {
  simulateSubscription();
  let copy = '';
  cli.mockImplementationOnce((file, args, options) => {
    copy = options.cwd;
    expect(file).toBe(cli.mock.calls[0]?.[0]);
    expect(args).toEqual(
      expect.arrayContaining([
        '--restricted',
        '--safe-mode',
        '--strict-mcp-config',
        '-p',
        '--no-session-persistence',
        '--disable-slash-commands',
      ]),
    );
    expect(args[args.indexOf('--tools') + 1]).toBe('Read');
    expect(args).not.toContain('--fallback-model');
    expect(Object.keys(options.env).toSorted()).toEqual([
      'CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK',
      'CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK',
      'CLAUDE_CODE_MAX_RETRIES',
      'HOME',
      'PATH',
      'USER',
    ]);
    expect(options.timeout).toBe(120_000);
    expect(JSON.parse(options.input).diff).toContain('a - b');
    const path = join(copy, 'total.js');
    expect(readFileSync(path, 'utf8')).toContain('a - b');
    expect(statSync(path).mode & 0o222).toBe(0);
    expect(statSync(copy).mode & 0o222).toBe(0);
    expect(existsSync(join(copy, '.git'))).toBe(false);
    return output(success);
  });
  expect(await review()).toMatchObject({
    outcome: 'completed',
    findings: [finding],
    treeMatches: true,
    grade: 'static-analysis-only',
  });
  expect(existsSync(copy)).toBe(false);
  expect(readFileSync(join(repo, 'total.js'), 'utf8')).toBe('private local edit');
});

test.each([
  [output({ ...success, is_error: true }), 'failed'],
  [output({ ...success, subtype: 'error_during_execution' }), 'failed'],
  [output({ ...success, is_error: undefined }), 'failed'],
  [{ status: 0, stdout: 'invalid' }, 'failed'],
  [output({ ...success, structured_output: undefined }), 'failed'],
  [output({ ...success, structured_output: { findings: [{}] } }), 'failed'],
  [{ ...output(success), status: 1 }, 'failed'],
  [{ error: { code: 'ETIMEDOUT' } }, 'timed-out'],
  [output({ error: 'rate_limit', is_error: true }), 'skipped'],
])('no credit or retry for %j', async (result, outcome) => {
  simulateSubscription();
  cli.mockReturnValueOnce(result);
  const receipt = await review();
  expect(receipt.outcome).toBe(outcome);
  expect(receipt).not.toHaveProperty('grade');
  expect(cli).toHaveBeenCalledTimes(4);
  expect(existsSync(cli.mock.calls[3]?.[2].cwd)).toBe(false);
});

test('a changed copy invalidates the report', async () => {
  simulateSubscription();
  cli.mockImplementationOnce((_file, _args, options) => {
    const path = join(options.cwd, 'total.js');
    chmodSync(path, 0o600);
    writeFileSync(path, 'changed');
    return output(success);
  });
  expect(await review()).toMatchObject({ outcome: 'failed', reason: 'Review copy changed' });
});
