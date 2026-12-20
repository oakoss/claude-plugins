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

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { claudeReviewer } from '../../claude-review';
import { reviewPass } from '../../hooks/review/receipt';
import { reviewRequest } from '../../hooks/review/request';
import * as billing from '../../scripts/claude-billing';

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
};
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
  vi.restoreAllMocks();
  rmSync(repo, { recursive: true, force: true });
});

async function review() {
  const base = git('write-tree').trim();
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
  return reviewPass(request, 'coordinator').run('claude/general', claudeReviewer(repo));
}

test.each([
  login,
  { ...login, extraUsageEnabled: false, subscriptionOnly: true },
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
  vi.spyOn(billing, 'billingBlock').mockReturnValue(null);
  cli.mockReturnValueOnce(output(login));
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
  expect(cli).toHaveBeenCalledTimes(2);
  expect(existsSync(cli.mock.calls[1]?.[2].cwd)).toBe(false);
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
