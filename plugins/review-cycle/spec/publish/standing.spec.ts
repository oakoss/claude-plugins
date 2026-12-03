import { describe, expect, test } from 'vitest';

import type { GhAction } from '../../hooks/base/github';
import { grantFor, refsFor } from '../../hooks/publish/act-on';
import { NO_GRANT } from '../../hooks/publish/consent';
import { offerOf } from '../../hooks/publish/offers';
import {
  fits,
  isSpent,
  isStandingGrant,
  spent,
  type StandingGrant,
} from '../../hooks/publish/standing';

const standing = (input: object): StandingGrant => {
  const c = offerOf(input);
  if ('error' in c) throw new Error(c.error);
  return {
    id: 'abc.1',
    record: '1-abc.1',
    step: c.offer.step,
    grant: grantFor(c.offer),
    refs: refsFor(c.offer),
    quote: 'q',
    at: 1,
  };
};

const merge: GhAction = { kind: 'merge', admin: false, auto: false, lookup: ['446'] };
const pr: GhAction = { kind: 'pr' };
const pushTo = (branch: string): GhAction => ({ kind: 'push', ref: { branch, repo: null } });

describe('fits', () => {
  test('a push only to the refs it names', () => {
    const s = standing({ step: 'push', branch: 'fix/x' });
    expect(fits(s, { git: ['refs/heads/fix/x'] })).toBe(true);
    expect(fits(s, { git: ['refs/heads/fix/y'] })).toBe(false);
    expect(fits(s, { git: ['refs/heads/fix/x', 'refs/tags/v1'] })).toBe(false);
    expect(fits(s, { git: [] })).toBe(false);
  });
  test('a release by version fits the push of its tag', () => {
    const s = standing({ step: 'release', versions: ['v1'] });
    expect(fits(s, { git: ['refs/tags/v1'] })).toBe(true);
    expect(fits(s, { gh: [{ kind: 'release', tag: 'v1' }] })).toBe(true);
  });
  test('a gh-stack push fits no git push', () => {
    const s = standing({ step: 'stack-push' });
    expect(fits(s, { git: ['refs/heads/fix/x'] })).toBe(false);
    const stack: GhAction = { kind: 'stack', step: 'push', where: { remote: null } };
    expect(fits(s, { gh: [stack] })).toBe(true);
  });
  test('GitHub steps of the kinds it grants', () => {
    const s = standing({ step: 'merge', pulls: ['446'] });
    expect(fits(s, { gh: [merge] })).toBe(true);
    expect(fits(s, { gh: [pr] })).toBe(false);
    expect(fits(s, { gh: [merge, pr] })).toBe(false);
    expect(fits(s, { gh: [{ kind: 'unread', why: 'x' }] })).toBe(false);
  });
  test('a GitHub push to the branch it names', () => {
    const s = standing({ step: 'push', branch: 'fix/x' });
    expect(fits(s, { gh: [pushTo('fix/x')] })).toBe(true);
    expect(fits(s, { gh: [pushTo('main')] })).toBe(false);
    expect(fits(s, { gh: [{ kind: 'push', ref: { head: ['7'] } }] })).toBe(false);
  });
});

describe('spent', () => {
  test('a push is spent by the push it covered, and a pull request by its own step', () => {
    const s = standing({ step: 'push-pr', branch: 'fix/x' });
    const pushed = spent(s.grant, { git: ['refs/heads/fix/x'] });
    expect(pushed).toMatchObject({ push: 'none', pushNamed: [], pr: true });
    expect(isSpent(pushed)).toBe(false);
    expect(isSpent(spent(pushed, { gh: [pr] }))).toBe(true);
  });
  test('a release keeps its release once its tag is pushed', () => {
    const s = standing({ step: 'release', versions: ['v1'] });
    const tagged = spent(s.grant, { git: ['refs/tags/v1'] });
    expect(tagged).toMatchObject({ release: true, releaseNamed: ['v1'], push: 'none' });
    expect(isSpent(spent(tagged, { gh: [{ kind: 'release', tag: 'v1' }] }))).toBe(true);
  });
  test('the merge that is a release spends both', () => {
    const s = standing({ step: 'merge-release', pulls: ['130'] });
    expect(isSpent(spent(s.grant, { gh: [merge] }))).toBe(true);
  });
  test('a reply stands through the replies it covers', () => {
    const s = standing({ step: 'comment', pulls: ['5'] });
    expect(spent(s.grant, { gh: [{ kind: 'comment', thread: 'reply' }] })).toEqual(s.grant);
  });
  test('a gh-stack submit spends its push and its pull requests', () => {
    const s = standing({ step: 'stack-submit' });
    const submit: GhAction = { kind: 'stack', step: 'submit', where: { remote: null } };
    expect(isSpent(spent(s.grant, { gh: [submit] }))).toBe(true);
  });
});

describe('isSpent', () => {
  test('only an empty grant', () => {
    expect(isSpent(NO_GRANT)).toBe(true);
    expect(isSpent({ ...NO_GRANT, mergeStack: ['stack'] })).toBe(false);
    expect(isSpent({ ...NO_GRANT, comment: true })).toBe(false);
  });
});

describe('isStandingGrant', () => {
  test('takes one act_on made, and refuses one with a field off', () => {
    const s = standing({ step: 'merge', pulls: ['446'] });
    expect(isStandingGrant(structuredClone(s))).toBe(true);
    expect(isStandingGrant({ ...s, step: 'force' })).toBe(false);
    expect(isStandingGrant({ ...s, record: 1 })).toBe(false);
    expect(isStandingGrant({ ...s, quote: null })).toBe(false);
    expect(isStandingGrant({ ...s, id: undefined })).toBe(false);
  });
});
