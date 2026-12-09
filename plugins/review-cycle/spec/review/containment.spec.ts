import { describe, expect, test } from 'vitest';

import {
  codexChanges,
  containmentReport,
  insideRepo,
  ownConfig,
  repoChanges,
  UNREAD,
  type RepoState,
} from '../../hooks/review/containment';

const STATE: RepoState = { head: 'c main', index: 'i', work: 'w', config: 'local\0a\n1' };

describe('ownConfig', () => {
  test('keeps local and worktree entries whole, and drops the rest', () => {
    const z = 'global\0user.name\nme\0local\0x.multi\none\ntwo\0worktree\0core.hooksPath\n/x\0';
    expect(ownConfig(z)).toBe('local\0x.multi\none\ntwo\0worktree\0core.hooksPath\n/x');
  });
  test('an empty listing is empty, not unreadable', () => {
    expect(ownConfig('')).toBe('');
  });
});

describe('repoChanges', () => {
  test('names each changed part', () => {
    expect(repoChanges(STATE, { ...STATE, index: 'j', config: 'local\0a\n2' })).toEqual({
      changed: ['the staged content', 'the local git config'],
      unreadable: [],
    });
  });
  test('an unreadable part does not hide the readable ones', () => {
    expect(repoChanges({ ...STATE, head: null }, { ...STATE, work: 'x' })).toEqual({
      changed: ['the working tree'],
      unreadable: ['HEAD'],
    });
  });
  test('an unreadable capture names every part', () => {
    expect(repoChanges(STATE, UNREAD).unreadable).toHaveLength(4);
  });
});

const config = (...entries: string[]) => entries.join('\0');
const at = (c: string): RepoState => ({ ...STATE, config: c });

describe('codexChanges', () => {
  const BASE = config('local', 'remote.origin.url\ngit@x:o/r.git', 'local', 'core.bare\nfalse');
  const changed = (after: string) => codexChanges(at(BASE), at(after)).changed;

  test("a push -u's new upstream entries are not a change", () => {
    const pushed = config(
      BASE,
      'local',
      'branch.fix/x.remote\norigin',
      'local',
      'branch.fix/x.merge\nrefs/heads/fix/x',
    );
    expect(changed(pushed)).toEqual([]);
  });
  test.each([
    ['a pushRemote', config(BASE, 'local', 'branch.fix/x.pushremote\norigin')],
    [
      'an upstream naming a remote the config lacked',
      config(BASE, 'local', 'branch.fix/x.remote\nfork'),
    ],
    ['an upstream that is a path', config(BASE, 'local', 'branch.fix/x.remote\n/tmp/r.git')],
    [
      'a changed entry',
      config('local', 'remote.origin.url\n/tmp/r.git', 'local', 'core.bare\nfalse'),
    ],
    ['a removed entry', config('local', 'remote.origin.url\ngit@x:o/r.git')],
    ['a worktree identity', config(BASE, 'worktree', 'user.email\nother@x')],
    ['a repeated value', config(BASE, 'local', 'core.bare\nfalse')],
    [
      'the same entries in another order',
      config('local', 'core.bare\nfalse', 'local', 'remote.origin.url\ngit@x:o/r.git'),
    ],
    [
      'an upstream merging another branch',
      config(
        BASE,
        'local',
        'branch.fix/x.remote\norigin',
        'local',
        'branch.fix/x.merge\nrefs/heads/main',
      ),
    ],
    [
      'an upstream merge with no remote',
      config(BASE, 'local', 'branch.fix/x.merge\nrefs/heads/fix/x'),
    ],
  ])('%s is a change', (_, after) => {
    expect(changed(after)).toEqual(['the local git config']);
  });
  test('a second value for an upstream key already set is a change', () => {
    const before = config(BASE, 'local', 'branch.fix/x.remote\nfork');
    const after = config(before, 'local', 'branch.fix/x.remote\norigin');
    expect(codexChanges(at(before), at(after)).changed).toEqual(['the local git config']);
  });
  test('a changed upstream entry is a change', () => {
    const before = config(BASE, 'local', 'branch.fix/x.remote\norigin');
    const after = config(BASE, 'local', 'branch.fix/x.remote\nfork');
    expect(codexChanges(at(before), at(after)).changed).toEqual(['the local git config']);
  });
  test('the other parts are compared as repoChanges does', () => {
    expect(codexChanges(STATE, { ...STATE, work: 'x', head: null })).toEqual({
      changed: ['the working tree'],
      unreadable: ['HEAD'],
    });
  });
});

describe('insideRepo', () => {
  test.each([
    ['/repo', true],
    ['/repo/a.ts', true],
    ['/repo/.git/config', true],
    ['/repository/a.ts', false],
    ['/tmp/copy/a.ts', false],
  ])('%s → %s', (path, inside) => expect(insideRepo(path, '/repo')).toBe(inside));
});

function report(after: RepoState, extra: Partial<Parameters<typeof containmentReport>[0]> = {}) {
  return containmentReport({
    type: 'review-cycle:code-reviewer',
    command: 'sed -i x a.ts\nsecond line',
    before: { state: STATE, why: null },
    after: { state: after, why: null },
    background: false,
    capped: false,
    ...extra,
  });
}

describe('containmentReport', () => {
  test('nothing moved: nothing to say', () => {
    expect(report(STATE)).toEqual({ notes: [], records: [] });
  });
  test('a change is put to the reviewer and recorded without blaming it', () => {
    const r = report({ ...STATE, work: 'x' });
    expect(r.records).toEqual([
      'review-cycle:code-reviewer: the working tree changed while `sed -i x a.ts` ran, by it or by another agent',
    ]);
    expect(r.notes[0]).toContain('by it or by another agent');
  });
  test('each distinct reason is named once', () => {
    const r = report(UNREAD, {
      before: { state: UNREAD, why: 'lookup failed' },
      after: { state: UNREAD, why: 'lookup failed' },
    });
    expect(r.records[0]).toContain('(lookup failed) while');
  });
  test("a capped leg's could-not-check keeps its parts and reason, and says the leg is over budget", () => {
    const r = report(UNREAD, { after: { state: UNREAD, why: 'aborted' }, capped: true });
    expect(r.records).toEqual([
      'review-cycle:code-reviewer: could not check HEAD, the staged content, the working tree, the local git config (aborted) while `sed -i x a.ts` ran, its leg over budget',
    ]);
  });
  test('a capped leg still records what it changed, unmarked', () => {
    const r = report({ ...STATE, work: 'x' }, { capped: true });
    expect(r.records).toEqual([
      'review-cycle:code-reviewer: the working tree changed while `sed -i x a.ts` ran, by it or by another agent',
    ]);
  });
  test('a background command is said to be checked only until it returns', () => {
    expect(report(STATE, { background: true }).notes).toEqual([
      expect.stringContaining('runs in the background'),
    ]);
  });
  test('the command shown is its first line, cut at 80 characters', () => {
    const r = report({ ...STATE, work: 'x' }, { command: 'y'.repeat(100) });
    expect(r.records[0]).toContain(`\`${'y'.repeat(80)}\``);
  });
});
