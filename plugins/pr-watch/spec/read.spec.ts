import { describe, expect, test } from 'vitest';

import { at, id, isTime, list, str } from '../hooks/read';

describe('at', () => {
  test.each([
    [{ a: { b: 1 } }, ['a', 'b'], 1],
    [{ a: [{ b: 2 }] }, ['a', 0, 'b'], 2],
    [{ a: 1 }, [], { a: 1 }],
    [{ a: 's' }, ['a', 'length'], undefined],
    [{ a: 3 }, ['a', 'b'], undefined],
    [{ a: null }, ['a', 'b'], undefined],
    [null, ['a'], undefined],
    ['s', ['length'], undefined],
  ] as const)('at(%j, ...%j) is %j', (value, path, expected) => {
    expect(at(value, ...path)).toEqual(expected);
  });
});

describe('leaf readers', () => {
  test('str keeps only a non-empty string', () => {
    expect([str('a'), str(''), str(1), str(null)]).toEqual(['a', null, null, null]);
  });

  test('id keeps only a positive safe integer', () => {
    expect([id(7), id(0), id(-1), id(1.5), id('7'), id(2 ** 53)]).toEqual([
      7,
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  test('isTime takes an ISO time, not anything Date.parse reads', () => {
    expect([isTime('2026-12-07T10:00:00Z'), isTime('2026-12-07T10:00:00.5+01:00')]).toEqual([
      true,
      true,
    ]);
    expect([isTime('1'), isTime('2026-12-07'), isTime(0)]).toEqual([false, false, false]);
  });

  test('list keeps an array and turns anything else into none', () => {
    expect([list([1]), list({ 0: 1 }), list('ab')]).toEqual([[1], [], []]);
  });
});
