import { describe, expect, test } from 'claude-code/testing';

import {
  ASK,
  asked,
  bash,
  denied,
  fakeStore,
  fakeWorld,
  pushing,
  ran,
  remoteSide,
  review,
  settle,
  startSession,
  statusOf,
  treeId,
  type World,
} from '../fixtures';
import { hashOf } from './ledger/ledger';

const BASE = `reviews:${hashOf('/repo')}@`;

function storedFor(w: World, paths = ['a.ts']) {
  const tree = treeId(w, w.work);
  return { type: 'review-cycle:code-reviewer', trees: [tree, tree], reviewedPaths: paths };
}

// The status tool's paths no reviewer saw in their current form.
async function uncovered($: any): Promise<{ path: string; state: string }[]> {
  return statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' })).uncovered;
}

describe('reviews kept across sessions', () => {
  test('a counted review is kept for this worktree', async ($, on) => {
    fakeWorld(on);
    const store = fakeStore(on);
    await review($);
    await settle();
    const kept = [...store].filter(([k]) => k.startsWith(BASE));
    expect(kept.map(([, v]) => (v as { reviewedPaths: string[] }).reviewedPaths)).toEqual([
      ['a.ts'],
    ]);
  });
  test("a new session's coverage rests on a kept review", async ($, on) => {
    const w = fakeWorld(on);
    const store = fakeStore(on);
    store.set(`${BASE}1-old`, storedFor(w));
    await startSession($);
    const check = w.calls.find((c) => c.argv.join(' ') === 'git cat-file --batch-check');
    expect(check?.env?.GIT_NO_LAZY_FETCH).toBe('1');
    expect(await uncovered($)).toEqual([]);
  });
  test('a move into another worktree takes back the reviews kept for it', async ($, on) => {
    const w = fakeWorld(on);
    const store = fakeStore(on);
    await startSession($);
    store.set(`reviews:${hashOf('/wt')}@1-old`, storedFor(w));
    expect(await uncovered($)).not.toEqual([]);
    w.root = '/wt';
    expect(await uncovered($)).toEqual([]);
  });
  test('kept reviews do not count as the next push’s rounds', async ($, on) => {
    const w = fakeWorld(on);
    const store = fakeStore(on);
    store.set(`${BASE}1-old`, storedFor(w));
    await startSession($);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.reviews).toBe(1);
    expect(status.roundsSinceCommit).toBe(0);
  });
  test("a kept review on the pushed branch counts toward none of its push's rounds", async ($, on) => {
    const side = remoteSide();
    const w = fakeWorld(
      on,
      pushing({
        git: (a) =>
          a === 'git symbolic-ref --quiet --short HEAD' ? { stdout: 'fix/x\n' } : side(a),
      }),
    );
    const store = fakeStore(on);
    store.set(`${BASE}1-old`, { ...storedFor(w), branch: 'fix/x' });
    await startSession($);
    w.work = { 'a.ts': 'two' };
    await review($);
    await asked($, ASK.push);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
    const pushed = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status', branch: true }));
    expect(pushed.branch.rounds).toBe(1);
  });
  test('a kept review whose tree git no longer holds covers nothing', async ($, on) => {
    const w = fakeWorld(on, {
      git: (a) => (a === 'git cat-file --batch-check' ? { stdout: '' } : null),
    });
    const store = fakeStore(on);
    store.set(`${BASE}1-old`, storedFor(w));
    await startSession($);
    expect(await uncovered($)).toEqual([{ path: 'a.ts', state: 'never-reviewed' }]);
  });
  test('a git failure while checking kept reviews says so', async ($, on) => {
    const w = fakeWorld(on, {
      git: (a) =>
        a === 'git cat-file --batch-check' ? { exitCode: 128, stderr: 'fatal: bad repo' } : null,
    });
    const toasts: string[] = [];
    on('ui.toast', ($$: unknown, e: { text: string }) => {
      toasts.push(e.text);
      return { value: undefined };
    });
    const store = fakeStore(on);
    store.set(`${BASE}1-old`, storedFor(w));
    await startSession($);
    expect(toasts.some((t) => t.includes('fatal: bad repo'))).toBe(true);
  });
  test('a warning from git is shown, and the reviews it found still count', async ($, on) => {
    const w: World = fakeWorld(on, {
      git: (a) =>
        a === 'git cat-file --batch-check'
          ? {
              stdout: `${treeId(w, w.work)} tree 1\n`,
              stderr: 'error: unable to normalize alternate object path: /gone\n',
            }
          : null,
    });
    const toasts: string[] = [];
    on('ui.toast', ($$: unknown, e: { text: string }) => {
      toasts.push(e.text);
      return { value: undefined };
    });
    const store = fakeStore(on);
    store.set(`${BASE}1-old`, storedFor(w));
    await startSession($);
    expect(toasts.some((t) => t.includes('unable to normalize alternate'))).toBe(true);
    expect(await uncovered($)).toEqual([]);
  });
  test('a kept review that names a commit, not a tree, covers nothing', async ($, on) => {
    const w: World = fakeWorld(on, {
      git: (a) =>
        a === 'git cat-file --batch-check' ? { stdout: `${treeId(w, w.work)} commit 1\n` } : null,
    });
    const store = fakeStore(on);
    store.set(`${BASE}1-old`, storedFor(w));
    await startSession($);
    expect(await uncovered($)).toEqual([{ path: 'a.ts', state: 'never-reviewed' }]);
  });
  test('an entry that names no object id is set aside, and the rest still count', async ($, on) => {
    const w = fakeWorld(on);
    const store = fakeStore(on);
    store.set(`${BASE}1-bad`, { ...storedFor(w), trees: ['HEAD', 'HEAD'] });
    store.set(`${BASE}2-good`, storedFor(w));
    await startSession($);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.reviews).toBe(1);
  });
  test("another worktree's kept reviews do not count", async ($, on) => {
    const w = fakeWorld(on);
    const store = fakeStore(on);
    store.set(`reviews:${hashOf('/elsewhere')}@1-old`, storedFor(w));
    await startSession($);
    expect(await uncovered($)).toEqual([{ path: 'a.ts', state: 'never-reviewed' }]);
  });
  test('an edited file is not covered by a kept review of its older content', async ($, on) => {
    const w = fakeWorld(on);
    const store = fakeStore(on);
    store.set(`${BASE}1-old`, storedFor(w));
    w.work = { 'a.ts': 'two' };
    await startSession($);
    expect(await uncovered($)).toEqual([{ path: 'a.ts', state: 'edited-after-review' }]);
  });
});

describe('the kept reviews are written only by the gate', () => {
  const STORE = '/Users/tester/.claude/plugins/store/review-cycle_oakoss-a44edf87b62a.json';
  test('an Edit of the store is refused', async ($, on) => {
    fakeWorld(on, { files: { [STORE]: '{}' } });
    const r = await $.tool.call({
      tool: 'Edit',
      file_path: STORE,
      old_string: '{}',
      new_string: '{"x":1}',
    });
    expect(denied(r, 'written only by the gate')).toBe(true);
  });
  test('a Write of the store is refused', async ($, on) => {
    fakeWorld(on);
    const r = await $.tool.call({ tool: 'Write', file_path: STORE, content: '{}' });
    expect(denied(r, 'written only by the gate')).toBe(true);
  });
  test('a Bash command that writes the store is refused', async ($, on) => {
    fakeWorld(on);
    expect(denied(await bash($, `cp /tmp/x.json ${STORE}`), 'written only by the gate')).toBe(true);
  });
  test("writes to a project's own plugins/store, or another plugin's store, run", async ($, on) => {
    fakeWorld(on);
    expect(ran(await bash($, 'rm src/plugins/store.ts'))).toBe(true);
    expect(ran(await bash($, 'echo x > src/plugins/store/index.ts'))).toBe(true);
    expect(ran(await bash($, 'rm ~/.claude/plugins/store/pr-watch_x.json'))).toBe(true);
  });
  test('a write reaching the store through cd is refused', async ($, on) => {
    fakeWorld(on);
    const r = await bash($, 'cd ~/.claude/plugins/store && rm review-cycle_x.json');
    expect(denied(r, 'written only by the gate')).toBe(true);
  });
  test('reading the store runs', async ($, on) => {
    fakeWorld(on);
    expect(ran(await bash($, `cat ${STORE}`))).toBe(true);
  });
});
