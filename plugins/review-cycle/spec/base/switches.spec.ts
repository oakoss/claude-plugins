import { describe, expect, test } from 'vitest';

import { gatesOf } from '../../hooks/base/switches';

describe('gatesOf', () => {
  test('an unset Publish gate follows the Review gate', () => {
    expect(gatesOf({ enabled: true, publishGate: '' })).toEqual({
      review: true,
      publish: true,
      publishFollows: true,
    });
    expect(gatesOf({ enabled: false, publishGate: '' })).toEqual({
      review: false,
      publish: false,
      publishFollows: true,
    });
    expect(gatesOf({ enabled: false })).toMatchObject({ publish: false, publishFollows: true });
  });

  test('a set Publish gate stands on its own', () => {
    expect(gatesOf({ enabled: false, publishGate: true })).toEqual({
      review: false,
      publish: true,
      publishFollows: false,
    });
    expect(gatesOf({ enabled: true, publishGate: false })).toEqual({
      review: true,
      publish: false,
      publishFollows: false,
    });
  });

  test('only false turns the Review gate off', () => {
    expect(gatesOf({}).review).toBe(true);
    expect(gatesOf({ enabled: 'false' }).review).toBe(true);
  });
});
