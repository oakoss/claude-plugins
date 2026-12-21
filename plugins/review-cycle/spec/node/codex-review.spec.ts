import { ChildProcess, execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  chmodSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { codexReviewer } from '../../codex-review';
import { reviewPass } from '../../hooks/review/receipt';
import { assignmentFor, legId, type Assignment } from '../../hooks/review/request';
import { ALL_LEGS } from '../../hooks/review/reviewers';
import { finding, seededReview } from './review-fixture';

const launch = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (load) => ({ ...(await load()), spawn: launch }));

const answer = {
  type: 'item.completed',
  item: { type: 'agent_message', text: JSON.stringify({ findings: [finding] }) },
};
const done = { type: 'turn.completed' };
const leg = { provider: 'codex', role: 'code-reviewer', required: true } as const;
const calls: { cwd: string; args: string[]; input: string }[] = [];
let repo: string;
let events: object[];
let started: (cwd: string) => void;
const killed = vi.fn();

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'codex fixture-'));
  execFileSync('git', ['init', '-q'], { cwd: repo });
  events = [answer, done];
  calls.length = 0;
  killed.mockClear();
  started = vi.fn();
  launch.mockReset().mockImplementation((command, args, options) => {
    expect(command).toBe('codex');
    expect(Object.keys(options.env).toSorted()).toEqual(['HOME', 'PATH']);
    const child = Object.assign(new ChildProcess(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill(signal: string) {
        killed(signal);
        child.emit('close', null, signal);
      },
    });
    child.stdin.on('data', (chunk: Buffer) => {
      calls.push({ cwd: options.cwd, args, input: chunk.toString() });
      started(options.cwd);
      if (events.length > 0)
        queueMicrotask(() => {
          child.stdout.end(events.map((event) => JSON.stringify(event)).join('\n'));
          child.emit('close', 0, null);
        });
    });
    return child;
  });
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(repo, { recursive: true, force: true });
});

async function review(signal?: AbortSignal) {
  const request = await seededReview(repo, [leg]);
  return reviewPass(request, 'coordinator').run(legId(leg), codexReviewer(repo, signal));
}

test('the host can require exactly one observed reviewer thread', async () => {
  const request = await seededReview(repo, [leg]);
  const observe = vi.fn();
  const run = () =>
    reviewPass(request, 'coordinator').run(legId(leg), codexReviewer(repo, undefined, observe));
  expect(await run()).toMatchObject({ outcome: 'failed', reason: 'Missing reviewer thread' });
  const thread = { type: 'thread.started', thread_id: 'reviewer' };
  events = [thread, thread, answer, done];
  expect(await run()).toMatchObject({ outcome: 'failed', reason: 'Invalid reviewer thread' });
  events = [thread, answer, done];
  expect(await run()).toMatchObject({ outcome: 'completed' });
  expect(observe).toHaveBeenCalledExactlyOnceWith('reviewer');
});

test('the Claude seed has the same findings, verification gaps and pinned input in Codex', async () => {
  started = (cwd) => {
    const path = join(cwd, 'tree/total.js');
    expect(readFileSync(path, 'utf8')).toContain('a - b');
    expect(statSync(path).mode & 0o222).toBe(0);
    expect(existsSync(join(cwd, 'tree/.git'))).toBe(false);
  };
  const receipt = await review();
  expect(receipt).toMatchObject({
    outcome: 'completed',
    treeMatches: true,
    findings: [finding],
    grade: 'static-analysis-only',
    checks: [{ command: 'pnpm test', status: 'unavailable', source: 'missing' }],
  });
  const call = calls.at(0)!;
  expect(call.args).toEqual(
    expect.arrayContaining([
      '--no-subagents',
      '--ignore-user-config',
      '--ephemeral',
      'approval_policy="never"',
      'web_search="disabled"',
    ]),
  );
  expect(call.args[call.args.indexOf('--sandbox') + 1]).toBe('read-only');
  for (const key of ['multi_agent_v2', 'apps', 'plugins', 'hooks', 'shell_tool', 'unified_exec'])
    expect(call.args[call.args.indexOf(key) - 1]).toBe('--disable');
  const input = JSON.parse(call.input.split('\n').at(-1)!);
  expect(input).toMatchObject({
    intent: 'Add the amounts',
    tier: 'full',
    pass: 'review',
    paths: ['total.js'],
  });
  expect(input.diff).toContain('a - b');
  expect(existsSync(call.cwd)).toBe(false);
  expect(readFileSync(join(repo, 'total.js'), 'utf8')).toBe('private local edit');
});

test('each role receives only its own brief and private tree, including criteria after the receipt', async () => {
  const legs: Assignment[] = [...ALL_LEGS, 'spec-conformance-analyzer' as const].map((role) => ({
    ...leg,
    role,
    question: `private-${role}`,
  }));
  const request = await seededReview(repo, legs);
  const pass = reviewPass(request, 'coordinator');
  await Promise.all(legs.map((item) => pass.run(legId(item), codexReviewer(repo))));
  expect(new Set(calls.map((c) => c.cwd)).size).toBe(legs.length);
  for (const item of legs) {
    const input = calls.find((c) => c.input.includes(`private-${item.role}`))?.input;
    const file = readFileSync(new URL(`../../agents/${item.role}.md`, import.meta.url), 'utf8');
    expect(input).toContain(file.split('\n---\n')[1]!.trim().split('\n')[0]);
    expect(input).not.toMatch(/^tools:|^model:|attempted-but-failed:|\*\*Containment\./m);
    expect(input?.match(/private-[a-z-]+/g)).toHaveLength(1);
    if (item.role === 'type-design-analyzer') expect(input).toContain('Type-Boundary Smells');
  }
  const task = assignmentFor(request, request.legs.at(0)!);
  await expect(
    codexReviewer(repo).run({ ...task, brief: 'agents/cleanup.md' as never }),
  ).rejects.toThrow('brief mismatch');
  expect(launch).toHaveBeenCalledTimes(legs.length);
});

test('cancellation before launch or during the turn gives no coverage', async () => {
  const controller = new AbortController();
  events = [];
  started = () => controller.abort();
  expect(await review(controller.signal)).toMatchObject({ outcome: 'cancelled' });
  expect(killed).toHaveBeenCalledWith('SIGKILL');
  expect(existsSync(calls.at(0)!.cwd)).toBe(false);
  expect(await review(controller.signal)).toMatchObject({ outcome: 'cancelled' });
  expect(launch).toHaveBeenCalledTimes(1);
});

test('the deadline terminates a silent reviewer', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  events = [];
  started = () => vi.advanceTimersByTime(120_000);
  expect(await review()).toMatchObject({ outcome: 'timed-out' });
  expect(killed).toHaveBeenCalledOnce();
});

test('a changed copy invalidates the report', async () => {
  started = (cwd) => {
    const path = join(cwd, 'tree/total.js');
    chmodSync(path, 0o600);
    writeFileSync(path, 'edited');
  };
  expect(await review()).toMatchObject({ outcome: 'failed', reason: 'Review copy changed' });
});

test('a failed turn discards any earlier answer', async () => {
  events = [answer, { type: 'turn.failed' }];
  expect(await review()).toMatchObject({ outcome: 'failed', reason: 'Codex turn failed' });
});

test('incomplete turns, tool activity and malformed findings cannot supply coverage', async () => {
  for (const stream of [
    [answer],
    [done],
    [{ type: 'item.started', item: { type: 'command_execution' } }, answer, done],
    [{ type: 'item.completed', item: { type: 'agent_message', text: '{"findings":[{}]}' } }, done],
  ]) {
    events = stream;
    expect(await review()).toMatchObject({ outcome: 'failed' });
  }
});
