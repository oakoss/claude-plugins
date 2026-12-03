import { describe, expect, test } from 'vitest';

import {
  actOnRefusal,
  grantFor,
  quoteRefusal,
  refsFor,
  stopWordIn,
  type Branches,
} from '../../hooks/publish/act-on';
import { grantOf } from '../../hooks/publish/exact';
import { offerOf, phraseOffer, type Offer } from '../../hooks/publish/offers';

const offer = (input: object): Offer => {
  const c = offerOf(input);
  if ('error' in c) throw new Error(c.error);
  return c.offer;
};

const ON_FIX: Branches = { current: 'fix/x', defaults: ['main', 'master'] };
const said = (text: string, before = '') => ({ text, before });
const refusal = (input: object, quote: string, text: string, before = '', b = ON_FIX) =>
  actOnRefusal(offer(input), quote, said(text, before), b);

describe('grantFor grants what a yes to the same offer grants', () => {
  test.each([
    { step: 'merge', pulls: ['3', '4'], method: 'squash' },
    { step: 'merge', pulls: ['Oakoss/linesmith#53'] },
    { step: 'merge', pulls: ['x/_y#2'] },
    { step: 'release', pulls: ['130'] },
    { step: 'release', versions: ['v1.2.0', 'pkg@2.0.0'] },
    { step: 'merge-release', pulls: ['130'] },
    { step: 'approve', pulls: ['5'] },
    { step: 'comment', pulls: ['5'] },
    { step: 'stack' },
    { step: 'stack', pulls: ['9'] },
    { step: 'push', branch: 'Fix/X' },
    { step: 'force-push', branch: 'fix/x' },
    { step: 'force-push-bare', branch: 'fix/x' },
    { step: 'push-pr', branch: 'fix/x' },
    { step: 'delete', branch: 'fix/x' },
    { step: 'push-tag', version: 'v1.2.0' },
    { step: 'force-push-tag', version: 'v1.2.0' },
    { step: 'pr' },
    { step: 'stack-push' },
    { step: 'stack-submit' },
  ])('%o', (input) => {
    const o = offer(input);
    expect(grantFor(o)).toEqual(grantOf('yes', phraseOffer(o)));
  });
});

describe('refsFor', () => {
  test.each([
    [{ step: 'push', branch: 'fix/x' }, ['refs/heads/fix/x']],
    [{ step: 'delete', branch: 'old' }, ['refs/heads/old']],
    [{ step: 'push-tag', version: 'v1' }, ['refs/tags/v1']],
    [{ step: 'release', versions: ['v1', 'v2'] }, ['refs/tags/v1', 'refs/tags/v2']],
    [{ step: 'release', pulls: ['130'] }, []],
    [{ step: 'stack-push' }, []],
  ])('%o', (input, refs) => {
    expect(refsFor(offer(input))).toEqual(refs);
  });
});

describe('quoteRefusal', () => {
  test.each([
    ['merge 446', 'please merge 446 now'],
    ['merge  446', 'merge 446'],
    ["don't release", 'merge it but don’t release'],
    ['#446', 'merge #446.'],
  ])('takes %j from %j', (quote, text) => {
    expect(quoteRefusal(quote, said(text))).toBeNull();
  });
  test.each([
    ['', 'merge 446', 'empty'],
    ['  ', 'merge 446', 'empty'],
    ['ok', 'look at it', 'not in'],
    ['merge 44', 'merge 446', 'not in'],
    ['Merge 446', 'merge 446', 'not in'],
    ['merge 447', 'merge 446', 'not in'],
    ['merge 446', '', 'no message'],
  ])('refuses %j from %j', (quote, text, why) => {
    expect(quoteRefusal(quote, said(text))).toContain(why);
  });
});

describe('actOnRefusal grants', () => {
  test.each([
    [{ step: 'merge', pulls: ['446'] }, 'merge 446', 'merge 446', ''],
    [{ step: 'merge', pulls: ['446'] }, 'merge it', 'merge it', 'CI is green.\n\nMerge #446?'],
    [{ step: 'merge', pulls: ['446'] }, 'yes', 'yes', 'Merge #446?'],
    [{ step: 'merge', pulls: ['3'] }, 'yes', 'yes', 'Squash-merge #3?'],
    [{ step: 'merge', pulls: ['446', '447'] }, 'merge 446 and 447', 'merge 446 and 447', ''],
    [{ step: 'push', branch: 'fix/x' }, 'push it', 'push it', ''],
    [{ step: 'push-pr', branch: 'fix/x' }, 'ship it', 'ship it', ''],
    [{ step: 'pr' }, 'open a PR', 'open a PR', ''],
    [{ step: 'force-push', branch: 'fix/x' }, 'force push it', 'force push it', ''],
    [
      { step: 'force-push-bare', branch: 'fix/x' },
      'force push fix/x without a lease',
      'force push fix/x without a lease',
      '',
    ],
    [{ step: 'push', branch: 'main' }, 'push main', 'push main', ''],
    [{ step: 'push-tag', version: 'v1.2.0' }, 'push v1.2.0', 'push v1.2.0', ''],
    [{ step: 'release', versions: ['v1.2.0'] }, 'release v1.2.0', 'release v1.2.0', ''],
    [{ step: 'delete', branch: 'old' }, 'delete old', 'delete old', ''],
    [{ step: 'comment', pulls: ['5'] }, 'reply on #5', 'reply on #5', ''],
    [{ step: 'stack-submit' }, 'submit the stack', 'submit the stack', ''],
  ])('%o on %j', (input, quote, text, before) => {
    expect(refusal(input, quote, text, before)).toBeNull();
  });
});

describe('actOnRefusal refuses', () => {
  test.each([
    ['a quote with a stop word', { step: 'merge', pulls: ['446'] }, "don't merge 446", 'holds'],
    ['a step no word asks for', { step: 'merge', pulls: ['446'] }, '446', 'asks for merge'],
    [
      'a release named only as a merge',
      { step: 'release', pulls: ['130'] },
      'merge 130',
      'cannot be undone',
    ],
    ['a force push named as a push', { step: 'force-push', branch: 'fix/x' }, 'push it', 'force'],
    [
      'a bare force without a lease named',
      { step: 'force-push-bare', branch: 'fix/x' },
      'force push fix/x',
      'without a lease',
    ],
    ['a delete of an unnamed branch', { step: 'delete', branch: 'fix/x' }, 'delete it', 'names'],
    [
      'a merge with no pull request named',
      { step: 'merge', pulls: ['446'] },
      'merge it',
      'names #446',
    ],
    ['some of two pull requests', { step: 'merge', pulls: ['446', '447'] }, 'merge 446', '#447'],
    ['a tag push unnamed', { step: 'push-tag', version: 'v1' }, 'push it', 'names v1'],
    ['an unnamed other branch', { step: 'push', branch: 'fix/y' }, 'push it', 'fix/y'],
  ])('%s', (_, input, quote, why) => {
    expect(refusal(input, quote, quote)).toContain(why);
  });

  test('a yes to a question about another pull request', () => {
    expect(refusal({ step: 'merge', pulls: ['446'] }, 'yes', 'yes', 'Merge #447?')).toContain(
      '#446',
    );
  });
  test('a verb only in the answer above the question', () => {
    const before = 'I could merge #446 later.\n\nWant me to look at the tests?';
    expect(refusal({ step: 'merge', pulls: ['446'] }, 'yes', 'yes', before)).toContain('merge');
  });
  test('an unnamed push of a default branch checked out', () => {
    const onMain = { current: 'main', defaults: ['main', 'master'] };
    expect(refusal({ step: 'push', branch: 'main' }, 'push it', 'push it', '', onMain)).toContain(
      'main',
    );
  });
  test('an unnamed push when the branch could not be read', () => {
    const unread = { current: null, defaults: ['main'] };
    expect(refusal({ step: 'push', branch: 'fix/x' }, 'push it', 'push it', '', unread)).toContain(
      'fix/x',
    );
  });
  test('a quote not in the message', () => {
    expect(refusal({ step: 'merge', pulls: ['446'] }, 'merge 446', 'fix the tests')).toContain(
      'not in',
    );
  });
});

describe('stopWordIn', () => {
  test.each([
    'wait',
    'Stop.',
    'no, not yet',
    'hold on',
    'don’t',
    'do not push',
    'cancel that',
    'abort',
  ])('finds one in %j', (text) => {
    expect(stopWordIn(text)).not.toBeNull();
  });
  test.each(['merge 446', 'nowhere', 'holder', 'stopwatch', 'note', 'awaited'])(
    'finds none in %j',
    (text) => {
      expect(stopWordIn(text)).toBeNull();
    },
  );
});
