import { describe, expect, test } from 'vitest';

import { combine, EPIC_ID, isGrant, NO_GRANT, type Grant } from '../../hooks/publish/consent';

// Checked, so a test cannot pass on a grant the real code would refuse.
const grant = (g: Partial<Grant>): Grant => {
  const built = { ...NO_GRANT, ...g };
  if (!isGrant(built)) throw new Error(`not a grant: ${JSON.stringify(built)}`);
  return built;
};

describe('combine', () => {
  const open = grant({ merge: true });
  const named = grant({ merge: true, mergeNamed: ['47'] });
  const anyRelease = grant({ release: true });
  const v1 = grant({ release: true, releaseNamed: ['v1'] });

  test.each([
    ['open, then named', open, named],
    ['named, then open', named, open],
  ])('a merge naming nothing stays open when one is named: %s', (_, a, b) => {
    expect(combine(a, b)).toMatchObject({ merge: true, mergeNamed: [] });
  });

  test.each([
    ['any, then named', anyRelease, v1],
    ['named, then any', v1, anyRelease],
  ])('a release naming no version stays open when one is named: %s', (_, a, b) => {
    expect(combine(a, b)).toMatchObject({ release: true, releaseNamed: [] });
  });

  test.each([
    ['lease first', grant({ push: 'lease' }), grant({ push: 'push' })],
    ['lease second', grant({ push: 'push' }), grant({ push: 'lease' })],
  ])('the further push level stands: %s', (_, a, b) => {
    expect(combine(a, b).push).toBe('lease');
  });

  test('two named merges and releases keep every name', () => {
    const c = combine(
      grant({ merge: true, mergeNamed: ['47'], release: true, releaseNamed: ['v1'] }),
      grant({ merge: true, mergeNamed: ['48'], release: true, releaseNamed: ['v2'] }),
    );
    expect(c.mergeNamed).toEqual(['47', '48']);
    expect(c.releaseNamed).toEqual(['v1', 'v2']);
  });
});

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
  ])('refuses %s', (_, x) => {
    expect(isGrant(x)).toBe(false);
  });
});
