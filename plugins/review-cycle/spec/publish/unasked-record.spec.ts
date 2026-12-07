import { describe, expect, test } from 'vitest';

import type { Store } from '../../hooks/base/store';
import {
  KEPT,
  readUnasked,
  writeUnasked,
  type UnaskedEntry,
} from '../../hooks/publish/unasked-record';

function memory(): Store {
  const map = new Map<string, unknown>();
  return {
    get: (k) => Promise.resolve(map.get(k)),
    set: (k, v) => {
      map.set(k, v);
      return Promise.resolve();
    },
    keys: () => Promise.resolve([...map.keys()]),
    delete: (k) => {
      map.delete(k);
      return Promise.resolve();
    },
  };
}

const entry = (n: number, over: Partial<UnaskedEntry> = {}): UnaskedEntry => ({
  id: `t.${n}`,
  at: n,
  step: 'push',
  setting: 'open PR',
  ...over,
});

describe('the record of steps run unasked', () => {
  test(`keeps the newest ${KEPT} per repository, oldest first`, async () => {
    const store = memory();
    for (let n = 1; n <= KEPT + 2; n++) {
      await writeUnasked(store, '/repo/.git', `${n}-t.${n}`, entry(n));
    }
    await writeUnasked(store, '/other/.git', '1-t.1', entry(1, { step: 'merge' }));
    const keys = await store.keys();
    expect(keys.filter((k) => k.startsWith('unasked@/repo/.git@'))).toHaveLength(KEPT);
    const kept = await readUnasked(store, '/repo/.git');
    expect(kept[0]?.at).toBe(3);
    expect(kept.at(-1)?.at).toBe(KEPT + 2);
    expect(await readUnasked(store, '/other/.git')).toEqual([entry(1, { step: 'merge' })]);
  });
  test('reads back the prUpdates setting a push ran by', async () => {
    const store = memory();
    const update = entry(1, { setting: 'push', prUpdates: 'push fixes', pull: 99 });
    await writeUnasked(store, '/repo/.git', '1-t.1', update);
    expect(await readUnasked(store, '/repo/.git')).toEqual([update]);
  });
  test('leaves out an entry it cannot read', async () => {
    const store = memory();
    await store.set('unasked@/repo/.git@1-t.1', { id: 't.1', at: 1, step: 'push' });
    await writeUnasked(store, '/repo/.git', '2-t.2', entry(2));
    expect(await readUnasked(store, '/repo/.git')).toEqual([entry(2)]);
  });
});
