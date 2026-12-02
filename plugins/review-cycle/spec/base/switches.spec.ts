import { describe, expect, test } from 'vitest';

import { gatesOf } from '../../hooks/base/switches';

describe('gatesOf', () => {
  test('follow takes the Review gate value', () => {
    expect(gatesOf({ enabled: true, publish: 'follow' })).toEqual({
      review: true,
      publish: true,
      publishFollows: true,
    });
    expect(gatesOf({ enabled: false, publish: 'follow' })).toEqual({
      review: false,
      publish: false,
      publishFollows: true,
    });
  });

  test('on and off stand on their own', () => {
    expect(gatesOf({ enabled: false, publish: 'on' })).toEqual({
      review: false,
      publish: true,
      publishFollows: false,
    });
    expect(gatesOf({ enabled: true, publish: 'off' })).toEqual({
      review: true,
      publish: false,
      publishFollows: false,
    });
  });

  test('with no options at all both gates are on, the Publish gate following', () => {
    expect(gatesOf({})).toEqual({ review: true, publish: true, publishFollows: true });
  });
});
