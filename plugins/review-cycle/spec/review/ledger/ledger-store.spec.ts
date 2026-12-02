import { describe, expect, test } from 'vitest';

import type { Store } from '../../../hooks/base/store';
import {
  entryId,
  EXPIRY_DAYS,
  MAX_READ,
  MAX_REPOS,
  type Recording,
} from '../../../hooks/review/ledger/ledger';
import { readLedger, recordInto, type Blobs } from '../../../hooks/review/ledger/ledger-store';

const COMMON = '/repo/.git';
const KEY = `ledger:${COMMON}`;
const NOW = Date.UTC(2026, 8, 26, 12);
const DAY = 86_400_000;
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

const DEFERRED = {
  path: 'a.ts',
  line: 3,
  kind: 'deferred' as const,
  finding: 'retry has no cap',
  reason: 'needs a new dependency',
  source: 'silent-failure-hunter',
};

function fakeStore(
  seed: Record<string, unknown> = {},
  opts: { fullAbove?: number; keysFail?: string } = {},
): { store: Store; map: Map<string, unknown> } {
  const map = new Map(Object.entries(seed));
  const store: Store = {
    get: (key) => Promise.resolve(structuredClone(map.get(key))),
    set: (key, value) => {
      const keys = map.size + (map.has(key) ? 0 : 1);
      if (opts.fullAbove !== undefined && keys > opts.fullAbove) {
        return Promise.reject(new Error('store over 4 MiB'));
      }
      map.set(key, structuredClone(value));
      return Promise.resolve();
    },
    keys: () =>
      opts.keysFail ? Promise.reject(new Error(opts.keysFail)) : Promise.resolve([...map.keys()]),
    delete: (key) => {
      map.delete(key);
      return Promise.resolve();
    },
  };
  return { store, map };
}

// The working tree as path to blob id.
function tree(files: Record<string, string>): Blobs {
  return (paths) =>
    Promise.resolve(
      new Map(paths.filter((p) => files[p] !== undefined).map((p) => [p, files[p] ?? ''])),
    );
}

const failing: Blobs = () => Promise.reject(new Error('git ls-tree failed: fatal: injected'));

function rec(over: Partial<Recording> = {}): Recording {
  return { add: [], resolve: [], keep: [], move: [], ...over };
}

async function record(store: Store, blobs: Blobs, r: Recording, now = NOW) {
  return JSON.parse(await recordInto(store, blobs, COMMON, r, now));
}

async function read(store: Store, blobs: Blobs, now = NOW) {
  return readLedger(store, blobs, COMMON, {}, now);
}

describe('recordInto', () => {
  test('stamps an added entry with its blob and today, and stamps the ledger', async () => {
    const { store, map } = fakeStore();
    expect(await record(store, tree({ 'a.ts': A }), rec({ add: [DEFERRED] }))).toEqual({
      added: 1,
      updated: 0,
      resolved: 0,
      kept: 0,
      moved: 0,
      gone: 0,
      unknown: [],
      evicted: 0,
      total: 1,
    });
    expect(map.get(KEY)).toEqual({
      entries: [
        { id: entryId('a.ts', DEFERRED.finding), ...DEFERRED, blob: A, date: '2026-09-26' },
      ],
      updated: NOW,
    });
  });
  test('refuses an added path that is not a file in the working tree', async () => {
    const { store, map } = fakeStore();
    const r = rec({ add: [DEFERRED, { ...DEFERRED, path: 'nope.ts' }] });
    expect(await recordInto(store, tree({ 'a.ts': A }), COMMON, r, NOW)).toBe(
      'review-cycle ledger: nothing recorded: not a file in the working tree: nope.ts',
    );
    expect(map.size).toBe(0);
  });
  test('move re-paths an entry to a file in the working tree, and the next read finds it there', async () => {
    const { store } = fakeStore();
    await record(store, tree({ 'a.ts': A }), rec({ add: [DEFERRED] }), NOW);
    const id = entryId('a.ts', DEFERRED.finding);
    const later = NOW + 86_400_000;
    const moved = await record(
      store,
      tree({ 'b.ts': B }),
      rec({ move: [{ id, path: 'b.ts', line: null }] }),
      later,
    );
    expect(moved).toMatchObject({ moved: 1, total: 1 });
    const read = await readLedger(store, tree({ 'b.ts': B }), COMMON, { paths: ['b.ts'] }, later);
    expect(read.entries).toEqual([
      expect.objectContaining({ path: 'b.ts', date: '2026-09-26', changed: false }),
    ]);
  });
  test('refuses a move to a path that is not a file in the working tree', async () => {
    const { store } = fakeStore();
    await record(store, tree({ 'a.ts': A }), rec({ add: [DEFERRED] }));
    const id = entryId('a.ts', DEFERRED.finding);
    const r = rec({ move: [{ id, path: 'nope.ts', line: null }] });
    expect(await recordInto(store, tree({ 'a.ts': A }), COMMON, r, NOW)).toBe(
      'review-cycle ledger: nothing recorded: not a file in the working tree: nope.ts',
    );
  });
  test('keep restamps the blob, keeps the date, and drops an entry whose file is gone', async () => {
    const { store, map } = fakeStore();
    const other = { ...DEFERRED, path: 'b.ts' };
    await record(store, tree({ 'a.ts': A, 'b.ts': B }), rec({ add: [DEFERRED, other] }));
    const later = NOW + 10 * DAY;
    const ids = [entryId('a.ts', DEFERRED.finding), entryId('b.ts', DEFERRED.finding)];
    const r = await record(store, tree({ 'a.ts': 'c'.repeat(40) }), rec({ keep: ids }), later);
    expect(r).toMatchObject({ kept: 1, gone: 1, total: 1, unknown: [] });
    expect((map.get(KEY) as { entries: unknown[] }).entries).toEqual([
      expect.objectContaining({ path: 'a.ts', blob: 'c'.repeat(40), date: '2026-09-26' }),
    ]);
  });
  test('keep names an id it did not find', async () => {
    const { store } = fakeStore();
    expect(await record(store, tree({}), rec({ keep: ['ffffffff'] }))).toMatchObject({
      unknown: ['ffffffff'],
    });
  });
  test('drops what it cannot read, and says how many', async () => {
    const { store, map } = fakeStore({
      [KEY]: { entries: [{ ...DEFERRED, kind: 'wontfix' }], updated: 1 },
    });
    expect(await record(store, tree({ 'a.ts': A }), rec({ add: [DEFERRED] }))).toMatchObject({
      total: 1,
      dropped: 1,
    });
    expect((map.get(KEY) as { entries: unknown[] }).entries).toHaveLength(1);
  });
  test('reports no dropped count when everything was readable', async () => {
    const { store } = fakeStore();
    expect(await record(store, tree({ 'a.ts': A }), rec({ add: [DEFERRED] }))).not.toHaveProperty(
      'dropped',
    );
  });
  test('drops the least recently updated repositories past the cap', async () => {
    // Stamps run against insertion order, so dropping by insertion would fail.
    const seed = Object.fromEntries(
      Array.from({ length: MAX_REPOS }, (_, i) => [
        `ledger:/r${i}`,
        { entries: [], updated: MAX_REPOS - 1 - i },
      ]),
    );
    const newer = { schema: 3, updated: 99 };
    const { store, map } = fakeStore({ ...seed, 'ledger:/newer': newer, other: 1 });
    await record(store, tree({ 'a.ts': A }), rec({ add: [DEFERRED] }));
    expect(map.has(`ledger:/r${MAX_REPOS - 1}`)).toBe(false);
    expect(map.has(`ledger:/r${MAX_REPOS - 2}`)).toBe(false);
    expect(map.has(`ledger:/r${MAX_REPOS - 3}`)).toBe(true);
    expect(map.get('ledger:/newer')).toEqual(newer);
    expect(map.has(KEY)).toBe(true);
    expect(map.has('other')).toBe(true);
  });
  test('prunes before the write, so a full store makes room', async () => {
    const seed = Object.fromEntries(
      Array.from({ length: MAX_REPOS }, (_, i) => [`ledger:/r${i}`, { entries: [], updated: i }]),
    );
    const { store, map } = fakeStore(seed, { fullAbove: MAX_REPOS });
    expect(await record(store, tree({ 'a.ts': A }), rec({ add: [DEFERRED] }))).toMatchObject({
      added: 1,
    });
    expect(map.has(KEY)).toBe(true);
  });
  test('a prune that fails still records, and says so', async () => {
    const { store } = fakeStore({}, { keysFail: 'EIO' });
    const r = await record(store, tree({ 'a.ts': A }), rec({ add: [DEFERRED] }));
    expect(r).toMatchObject({ added: 1, total: 1 });
    expect(r.note).toBe("older repositories' ledgers could not be pruned: EIO");
  });
  test('a store that refuses the write throws, so the caller reports nothing recorded', async () => {
    const { store } = fakeStore({}, { fullAbove: 0 });
    await expect(
      recordInto(store, tree({ 'a.ts': A }), COMMON, rec({ add: [DEFERRED] }), NOW),
    ).rejects.toThrow('store over 4 MiB');
  });
});

const tagged = (path: string) => ({ ...DEFERRED, path, finding: `in ${path}`, class: 'c' });

describe('recurring classes', () => {
  test('a record that brings a class to a second date proposes it, and the next does not', async () => {
    const { store } = fakeStore();
    const files = tree({ 'a.ts': A, 'b.ts': B, 'c.ts': A });
    const first = await record(store, files, rec({ add: [tagged('a.ts')] }));
    expect(first).not.toHaveProperty('propose');
    const second = await record(store, files, rec({ add: [tagged('b.ts')] }), NOW + DAY);
    expect(second.propose).toEqual([
      {
        class: 'c',
        dates: 2,
        instances: [
          expect.objectContaining({ path: 'b.ts', date: '2026-09-27' }),
          expect.objectContaining({ path: 'a.ts', date: '2026-09-26' }),
        ],
      },
    ]);
    const third = await record(store, files, rec({ add: [tagged('c.ts')] }), NOW + 2 * DAY);
    expect(third).not.toHaveProperty('propose');
  });
  test('a read from the start lists every class, whatever paths selects; a later page does not', async () => {
    const { store } = fakeStore();
    const files = tree({ 'a.ts': A, 'b.ts': B });
    await record(store, files, rec({ add: [tagged('a.ts'), { ...DEFERRED, path: 'b.ts' }] }));
    const first = await readLedger(store, files, COMMON, { paths: ['b.ts'] }, NOW);
    expect(first.classes).toEqual([{ class: 'c', entries: 1 }]);
    const zero = await readLedger(store, files, COMMON, { offset: 0 }, NOW);
    expect(zero.classes).toEqual([{ class: 'c', entries: 1 }]);
    const later = await readLedger(store, files, COMMON, { offset: 1 }, NOW);
    expect(later).not.toHaveProperty('classes');
  });
  test('a query finds entries by their class words', async () => {
    const { store } = fakeStore();
    const files = tree({ 'a.ts': A, 'b.ts': B });
    await record(
      store,
      files,
      rec({
        add: [
          { ...tagged('a.ts'), class: 'evasion rule' },
          { ...DEFERRED, path: 'b.ts' },
        ],
      }),
    );
    const found = await readLedger(store, files, COMMON, { query: 'evasion' }, NOW);
    expect((found.entries as { path: string }[]).map((e) => e.path)).toEqual(['a.ts']);
  });
  test('a first page listing classes still fits in MAX_READ', async () => {
    const { store } = fakeStore();
    const paths = Array.from({ length: 60 }, (_, i) => `${i}.ts`);
    const files = tree(Object.fromEntries(paths.map((p) => [p, A])));
    const add = paths.map((p, i) => ({
      ...DEFERRED,
      path: p,
      finding: `${p} ${'f'.repeat(300)}`,
      class: `${'k'.repeat(55)}${i}`,
    }));
    await record(store, files, rec({ add }));
    const page = await readLedger(store, files, COMMON, {}, NOW);
    expect(page.classes).toBeDefined();
    expect(page.classesOmitted).toBeGreaterThan(0);
    expect(page.next).toBeDefined();
    expect(JSON.stringify(page).length).toBeLessThanOrEqual(MAX_READ);
  });
  test('a ledger with no class lists none', async () => {
    const { store } = fakeStore();
    await record(store, tree({ 'a.ts': A }), rec({ add: [DEFERRED] }));
    expect(await read(store, tree({ 'a.ts': A }))).not.toHaveProperty('classes');
  });
});

describe('readLedger', () => {
  test('marks each entry changed or not against the working tree, and stale by age', async () => {
    const { store } = fakeStore();
    await record(store, tree({ 'a.ts': A }), rec({ add: [DEFERRED] }));
    const same = await read(store, tree({ 'a.ts': A }));
    const [unchanged] = same.entries as object[];
    expect(unchanged).toMatchObject({ changed: false, stale: false });
    // Nothing to diff, so no ids.
    expect(unchanged).not.toHaveProperty('blob');
    expect(unchanged).not.toHaveProperty('current');
    const edited = await read(store, tree({ 'a.ts': B }));
    expect((edited.entries as object[])[0]).toMatchObject({
      blob: A.slice(0, 12),
      current: B.slice(0, 12),
      changed: true,
    });
    const gone = await read(store, tree({}));
    expect((gone.entries as object[])[0]).toMatchObject({ current: null, changed: true });
    const old = await read(store, tree({ 'a.ts': A }), NOW + (EXPIRY_DAYS + 1) * DAY);
    expect((old.entries as object[])[0]).toMatchObject({ changed: false, stale: true });
  });
  test('a working tree it cannot read leaves changed null, with a note', async () => {
    const { store } = fakeStore();
    await record(store, tree({ 'a.ts': A }), rec({ add: [DEFERRED] }));
    const r = await read(store, failing);
    expect(r.note).toBe(
      'changed is null: the working tree could not be read (git ls-tree failed: fatal: injected)',
    );
    expect((r.entries as object[])[0]).toMatchObject({ current: null, changed: null });
  });
  test('reads the matches newest first, a page at a time', async () => {
    const { store } = fakeStore();
    const add = Array.from({ length: 60 }, (_, i) => ({ ...DEFERRED, finding: `retry ${i}` }));
    await record(store, tree({ 'a.ts': A }), rec({ add: add.slice(0, 30) }), NOW - DAY);
    await record(store, tree({ 'a.ts': A }), rec({ add: add.slice(30) }));
    const blobs = tree({ 'a.ts': A });
    const first = await readLedger(store, blobs, COMMON, { query: 'retry' }, NOW);
    const rows = first.entries as { finding: string; date: string }[];
    expect(first.matched).toBe(60);
    expect(rows[0]?.date).toBe('2026-09-26');
    expect(JSON.stringify(first).length).toBeLessThanOrEqual(MAX_READ);
    expect(first.next).toBe(rows.length);
    const rest = await readLedger(
      store,
      blobs,
      COMMON,
      { query: 'retry', offset: rows.length },
      NOW,
    );
    const older = rest.entries as { date: string }[];
    expect(older.length).toBe(60 - rows.length);
    expect(older.at(-1)?.date).toBe('2026-09-25');
    expect(rest).not.toHaveProperty('next');
    const none = await readLedger(store, blobs, COMMON, { query: 'parser' }, NOW);
    expect(none).toMatchObject({ total: 60, matched: 0, entries: [] });
  });
  test('returns a stale entry the query misses first, counted as reopened', async () => {
    const { store } = fakeStore();
    const old = { ...DEFERRED, finding: 'parser drops a field' };
    await record(store, tree({ 'a.ts': A }), rec({ add: [old] }), NOW - (EXPIRY_DAYS + 1) * DAY);
    await record(store, tree({ 'a.ts': A }), rec({ add: [{ ...DEFERRED, finding: 'retry 1' }] }));
    const read = await readLedger(store, tree({ 'a.ts': A }), COMMON, { query: 'retry' }, NOW);
    const rows = read.entries as { finding: string; stale: boolean }[];
    expect(rows.map((r) => r.finding)).toEqual(['parser drops a field', 'retry 1']);
    expect(rows[0]?.stale).toBe(true);
    expect(read).toMatchObject({ matched: 1, reopened: 1 });
    const none = await readLedger(store, tree({ 'a.ts': A }), COMMON, { query: 'nomatch' }, NOW);
    expect(none).toMatchObject({ matched: 0, reopened: 1 });
  });
  test('keeps every whole answer within MAX_READ, whatever the row size', async () => {
    const over: number[] = [];
    for (let len = 0; len < 150; len += 3) {
      const { store } = fakeStore();
      const reason = `r${'x'.repeat(len)}`;
      const add = Array.from({ length: 60 }, (_, i) => ({
        ...DEFERRED,
        finding: `f ${i}`,
        reason,
      }));
      await record(store, tree({ 'a.ts': A }), rec({ add }));
      for (let offset: number | undefined = 0; offset !== undefined;) {
        const answer = await readLedger(store, tree({ 'a.ts': B }), COMMON, { offset }, NOW);
        if (JSON.stringify(answer).length > MAX_READ) over.push(len);
        offset = answer.next as number | undefined;
      }
    }
    expect(over).toEqual([]);
  });
  test('counts what it cannot read', async () => {
    const { store } = fakeStore({ [KEY]: 'garbage' });
    expect(await read(store, tree({}))).toEqual({
      total: 0,
      matched: 0,
      reopened: 0,
      unreadable: 1,
      entries: [],
    });
  });
});
