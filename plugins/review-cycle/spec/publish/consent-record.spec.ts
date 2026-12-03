import { describe, expect, test } from 'vitest';

import type { Store } from '../../hooks/base/store';
import {
  KEPT,
  readConsent,
  tallyOf,
  writeConsent,
  type ConsentEntry,
} from '../../hooks/publish/consent-record';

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

const entry = (n: number, over: Partial<ConsentEntry> = {}): ConsentEntry => ({
  id: `t.${n}`,
  at: n,
  quote: `merge ${n}`,
  step: 'merge',
  refs: [],
  version: '1.0.0',
  ran: false,
  ...over,
});

describe('the consent record', () => {
  test('rewriting an entry under its name replaces it', async () => {
    const store = memory();
    await writeConsent(store, '/repo/.git', '1-t.1', entry(1));
    await writeConsent(store, '/repo/.git', '1-t.1', entry(1, { ran: true, misread: 'hard' }));
    expect(await readConsent(store, '/repo/.git')).toEqual([
      entry(1, { ran: true, misread: 'hard' }),
    ]);
  });
  test(`keeps the newest ${KEPT} per repository`, async () => {
    const store = memory();
    for (let n = 1; n <= KEPT + 2; n++) {
      await writeConsent(store, '/repo/.git', `${n}-t.${n}`, entry(n));
    }
    await writeConsent(store, '/other/.git', '1-t.1', entry(1));
    const keys = await store.keys();
    expect(keys.filter((k) => k.startsWith('consent@/repo/.git@'))).toHaveLength(KEPT);
    const [oldest] = await readConsent(store, '/repo/.git');
    expect(oldest?.at).toBe(3);
    expect(await readConsent(store, '/other/.git')).toHaveLength(1);
  });
  test('tallies this version alone', () => {
    const entries = [
      entry(1),
      entry(2, { misread: 'easy' }),
      entry(3, { ran: true, misread: 'hard' }),
      entry(4, { version: '0.9.0', misread: 'hard' }),
    ];
    expect(tallyOf(entries, '1.0.0')).toEqual({
      version: '1.0.0',
      grants: 3,
      misreads: 2,
      hard: 1,
    });
  });
});
