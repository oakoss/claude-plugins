import { describe, expect, test } from 'vitest';

import { EPIC_ID, isGrant, NO_GRANT, type Grant } from '../../hooks/publish/consent';

// Checked, so a test cannot pass on a grant the real code would refuse.
const grant = (g: Partial<Grant>): Grant => {
  const built = { ...NO_GRANT, ...g };
  if (!isGrant(built)) throw new Error(`not a grant: ${JSON.stringify(built)}`);
  return built;
};

test.each(['CPL-503', 'cpl-epc9', 'abc-x1y2.3'])('%s is an epic id', (id) => {
  expect(EPIC_ID.test(id)).toBe(true);
});

test.each(['CPL-503,', 'x/CPL-503', '503', 'CPL-', '', '-x1'])('%j is not an epic id', (id) => {
  expect(EPIC_ID.test(id)).toBe(false);
});

describe('isGrant', () => {
  test('takes back a grant as saved', () => {
    expect(isGrant(NO_GRANT)).toBe(true);
    expect(
      isGrant(structuredClone(grant({ push: 'lease', merge: true, mergeNamed: ['47'] }))),
    ).toBe(true);
  });

  test.each([
    ['null', null],
    ['nothing', undefined],
    ['a string', 'grant'],
    ['a list carrying every field', Object.assign([], NO_GRANT)],
    ['a list of names where one is not text', { ...NO_GRANT, mergeNamed: ['47', 48] }],
    ['names that are not a list', { ...NO_GRANT, mergeNamed: '47' }],
    ['an unknown push level', { ...NO_GRANT, push: 'force' }],
    ['a field left out', { ...NO_GRANT, comment: undefined }],
    ['an unknown pull request action', { ...NO_GRANT, prDoes: ['merge'] }],
    ['pull request actions left out', { ...NO_GRANT, prDoes: undefined }],
  ])('refuses %s', (_, x) => {
    expect(isGrant(x)).toBe(false);
  });
});
