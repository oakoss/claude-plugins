import { describe, expect, test } from 'vitest';

import { NO_GRANT, UNGRANTED } from '../../hooks/publish/consent';
import {
  isKeptPublish,
  keptPublishOf,
  offKeptPublish,
  restoredPublishOf,
} from '../../hooks/publish/kept';
import type { KeptPublish } from '../../types';

const SHA = 'a'.repeat(40);

function source() {
  return {
    answer: {
      grant: { ...NO_GRANT, pr: true, pushNamed: ['main'] },
      unread: null,
      said: 'push it',
    },
    messages: 3,
    lastAnswer: 'Pushed.',
    mandate: { epic: 'cpl-7ktn' },
    pushed: [['/repo/.git\torigin/main', SHA]] as [string, string][],
    grants: [
      {
        id: 'abc.1',
        record: '1-abc.1',
        step: 'merge' as const,
        grant: { ...NO_GRANT, merge: true, mergeNamed: ['446'] },
        refs: [],
        targets: ['446'],
        quote: 'merge 446',
        at: 1,
        message: 2,
        held: true,
      },
    ],
  };
}

// What a reload reads back: a copy, sharing nothing with the state it came from.
const roundTrip = (k: KeptPublish): unknown => structuredClone(k);

describe('keptPublishOf', () => {
  test('keeps the grant and drops what only the message text explains', () => {
    const s = source();
    const k = keptPublishOf(s);
    expect(k.grant).toBe(s.answer.grant);
    expect(Object.keys(k).toSorted()).toEqual(
      ['grant', 'grants', 'lastAnswer', 'mandate', 'messages', 'pushed'].toSorted(),
    );
  });

  test('copies each field from its own source field', () => {
    const s = source();
    expect(keptPublishOf(s)).toMatchObject({
      messages: 3,
      lastAnswer: 'Pushed.',
      mandate: s.mandate,
      pushed: s.pushed,
      grants: s.grants,
    });
  });

  test('writes a record isKeptPublish takes back', () => {
    expect(isKeptPublish(roundTrip(keptPublishOf(source())))).toBe(true);
  });
});

describe('restoredPublishOf', () => {
  test('takes back every kept field, the answer without its text', () => {
    const s = source();
    expect(restoredPublishOf(keptPublishOf(s))).toEqual({
      ...s,
      answer: { ...s.answer, said: null },
    });
  });

  test('takes back no key a record carries beyond the kept fields', () => {
    const k = { ...keptPublishOf(source()), gateOn: false, stopBefore: 'never stop' };
    expect(isKeptPublish(k)).toBe(true);
    expect(Object.keys(restoredPublishOf(k)).toSorted()).toEqual(
      ['answer', 'grants', 'lastAnswer', 'mandate', 'messages', 'pushed'].toSorted(),
    );
  });

  test('keeps again what it took back', () => {
    const k = keptPublishOf(source());
    expect(keptPublishOf(restoredPublishOf(k))).toEqual(k);
  });
});

describe('isKeptPublish', () => {
  type Mutate = (k: Record<string, any>) => void;
  // One field wrong at a time; every other field stays valid.
  const broken: [string, Mutate][] = [
    ['a grant missing a field', (k) => delete k.grant.pr],
    ['a grant with an unknown push', (k) => (k.grant.push = 'force')],
    ['no grant', (k) => delete k.grant],
    ['a message count that is a string', (k) => (k.messages = '3')],
    ['a mandate that is not an epic id', (k) => (k.mandate = { epic: 'not an id' })],
    ['a push target without its tab', (k) => (k.pushed[0][0] = 'origin/main')],
    ['a pushed commit that is not an object id', (k) => (k.pushed[0][1] = 'abc')],
    ['a last answer that is a number', (k) => (k.lastAnswer = 1)],
    ['a mandate epic in a list', (k) => (k.mandate = { epic: ['cpl-7ktn'] })],
    ['a push entry with one part', (k) => (k.pushed[0] = ['/repo/.git\torigin/main'])],
    ['a push target that is a number', (k) => (k.pushed[0][0] = 1)],
    ['a pushed commit in a list', (k) => (k.pushed[0][1] = [SHA])],
    ['a pushed commit with a prefix', (k) => (k.pushed[0][1] = `x${SHA}`)],
    ['a pushed commit with a suffix', (k) => (k.pushed[0][1] = `${SHA}x`)],
    ['a pushed commit in upper case', (k) => (k.pushed[0][1] = SHA.toUpperCase())],
    ['a push entry with three parts', (k) => k.pushed[0].push(SHA)],
    // A record whose lists are missing or hold null is refused, not thrown on.
    ['a record without pushed', (k) => delete k.pushed],
    ['pushed holding null', (k) => (k.pushed = [null])],
    ['no standing grants', (k) => delete k.grants],
    ['a standing grant with an unknown step', (k) => (k.grants[0].step = 'force')],
    ['a standing grant whose grant is missing a field', (k) => delete k.grants[0].grant.pr],
    ['a standing grant without its refs', (k) => delete k.grants[0].refs],
    ['a standing grant with a time that is a string', (k) => (k.grants[0].at = '1')],
    ['a standing grant held as a string', (k) => (k.grants[0].held = 'yes')],
    ['a standing grant without its targets', (k) => delete k.grants[0].targets],
    ['a standing grant without its message', (k) => delete k.grants[0].message],
  ];

  test.each(broken)('refuses %s', (_, mutate) => {
    const k = roundTrip(keptPublishOf(source())) as Record<string, any>;
    mutate(k);
    expect(isKeptPublish(k)).toBe(false);
  });

  test('takes a record with no mandate', () => {
    const k = roundTrip(keptPublishOf(source())) as Record<string, any>;
    k.mandate = null;
    expect(isKeptPublish(k)).toBe(true);
  });

  test('takes a SHA-256 push', () => {
    const k = roundTrip(keptPublishOf(source())) as Record<string, any>;
    k.pushed[0][1] = 'b'.repeat(64);
    expect(isKeptPublish(k)).toBe(true);
  });

  test('refuses what is not a record', () => {
    for (const x of [null, [], 'publish', 1]) expect(isKeptPublish(x)).toBe(false);
  });
});

describe('offKeptPublish', () => {
  test('drops what an answer while off settles', () => {
    const off = offKeptPublish(keptPublishOf(source()));
    expect(off).toMatchObject({
      ...UNGRANTED,
      lastAnswer: '',
      mandate: null,
      messages: 3,
      grants: [],
    });
    expect(isKeptPublish(roundTrip(off))).toBe(true);
  });
});
