import { describe, expect, test } from 'vitest';

import {
  actOnRefusal,
  grantFor,
  isHard,
  namesPull,
  buriedQuestion,
  quoteRefusal,
  refsFor,
  stopWordIn,
  targetsFor,
  type Branches,
} from '../../hooks/publish/act-on';
import { NO_GRANT, type Grant } from '../../hooks/publish/consent';
import {
  askUser,
  inputOf,
  OFFER_STEPS,
  offerOf,
  phraseOffer,
  questionFor,
  type Offer,
} from '../../hooks/publish/offers';

const offer = (input: object): Offer => {
  const c = offerOf(input);
  if ('error' in c) throw new Error(c.error);
  return c.offer;
};

const ON_FIX: Branches = {
  current: 'fix/x',
  defaults: ['main', 'master'],
  remotes: ['origin'],
};
const said = (text: string, before = '') => ({ text, before });
const refusal = (input: object, quote: string, text: string, before = '', b = ON_FIX) =>
  actOnRefusal(offer(input), quote, said(text, before), b);
const offered = (r: string | null) => /ending your reply on "([^"]+)"/.exec(r ?? '')?.[1];

const STEPS: [object, Partial<Grant>][] = [
  [
    { step: 'merge', pulls: ['3', '4'], method: 'squash' },
    { merge: true, mergeNamed: ['3', '4'] },
  ],
  [
    { step: 'merge', pulls: ['Oakoss/linesmith#53'] },
    { merge: true, mergeNamed: ['oakoss/linesmith#53'] },
  ],
  [
    { step: 'release', pulls: ['130'] },
    { merge: true, mergeNamed: ['130'], release: true },
  ],
  [
    { step: 'release', versions: ['v1.2.0', 'pkg@2.0.0'] },
    {
      release: true,
      releaseNamed: ['v1.2.0', 'pkg@2.0.0'],
      push: 'push',
      pushNamed: ['tag:v1.2.0', 'tag:pkg@2.0.0'],
    },
  ],
  [
    { step: 'merge-release', pulls: ['130'] },
    { merge: true, mergeNamed: ['130'], release: true },
  ],
  [{ step: 'approve', pulls: ['5'] }, { approve: true }],
  [{ step: 'comment', pulls: ['5'] }, { comment: true }],
  [{ step: 'stack' }, { mergeStack: ['stack'] }],
  [{ step: 'stack', pulls: ['9'] }, { mergeStack: ['upto:9'] }],
  [
    { step: 'push', branch: 'Fix/X' },
    { push: 'push', pushNamed: ['fix/x'] },
  ],
  [
    { step: 'force-push', branch: 'fix/x' },
    { push: 'lease', pushNamed: ['fix/x'] },
  ],
  [
    { step: 'force-push-bare', branch: 'fix/x' },
    { push: 'bare', pushNamed: ['fix/x'] },
  ],
  [
    { step: 'push-pr', branch: 'fix/x' },
    { push: 'push', pushNamed: ['fix/x'], pr: true, prDoes: ['open'] },
  ],
  [{ step: 'delete', branch: 'fix/x' }, { push: 'push' }],
  [
    { step: 'push-tag', version: 'v1.2.0' },
    { push: 'push', pushNamed: ['tag:v1.2.0'] },
  ],
  [
    { step: 'force-push-tag', version: 'v1.2.0' },
    { push: 'bare', pushNamed: ['tag:v1.2.0'] },
  ],
  [{ step: 'pr' }, { pr: true, prDoes: ['open'] }],
  [
    { step: 'pr', does: ['ready'] },
    { pr: true, prDoes: ['ready'] },
  ],
  [{ step: 'stack-push' }, { push: 'lease' }],
  [{ step: 'stack-submit' }, { push: 'lease', pr: true, prDoes: ['open'] }],
  [
    { step: 'stack-submit', branches: ['three', 'four'] },
    { push: 'lease', pr: true, prDoes: ['open'] },
  ],
];

describe('grantFor', () => {
  test.each(STEPS)('%o grants %o and nothing more', (input, part) => {
    expect(grantFor(offer(input))).toEqual({ ...NO_GRANT, ...part });
  });
});

describe('inputOf, which refusals hand the agent for act_on', () => {
  test.each(STEPS.map(([input]) => [input]))('%o is read back as the same step', (input) => {
    const o = offer(input);
    expect(offerOf(inputOf(o))).toEqual({ offer: o });
  });
});

const handed = (offers: Offer[], sample = false) =>
  /end your reply on the question "([^"]+)"/.exec(askUser(offers, 'cmd', sample))?.[1] ?? '';

// A refusal promises that a plain yes to the question it hands over grants the
// step; that holds only while askUser's question carries what act_on reads.
describe('the question a refusal hands over', () => {
  test('is tried for every step act_on grants', () => {
    const tried = new Set(STEPS.map(([input]) => offer(input).step));
    expect(OFFER_STEPS.filter((s) => !tried.has(s))).toEqual([]);
  });
  test.each(STEPS.map(([input]) => [input]))('a plain yes to it grants %o', (input) => {
    expect(refusal(input, 'yes', 'yes', handed([offer(input)]))).toBeNull();
  });
  test.each([
    [
      [
        { step: 'push', branch: 'main' },
        { step: 'push-tag', version: 'v1' },
      ],
    ],
    [[{ step: 'pr' }, { step: 'merge', pulls: ['7'] }]],
  ])('a plain yes to the one question for %o grants each', (steps) => {
    const question = handed(steps.map((s) => offer(s)));
    for (const input of steps) expect(refusal(input, 'yes', 'yes', question)).toBeNull();
  });
  test('a sample question grants the real target once its example is replaced', () => {
    const question = handed([offer({ step: 'merge', pulls: ['116'] })], true);
    expect(question).toBe('Merge #116?');
    const real = { step: 'merge', pulls: ['42'] };
    expect(refusal(real, 'yes', 'yes', question.replace('#116', '#42'))).toBeNull();
    expect(refusal(real, 'yes', 'yes', question)).not.toBeNull();
  });
});

describe('a stack submit naming its new layers', () => {
  const layers = { step: 'stack-submit', branches: ['three', 'four'] };
  test('names them as its targets, and none for a push to check', () => {
    expect(targetsFor(offer(layers))).toEqual(['three', 'four']);
    expect(refsFor(offer(layers))).toEqual([]);
  });
  test('says which pull requests it opens', () => {
    expect(phraseOffer(offer(layers))).toBe(
      'force-push the stack with a lease and open pull requests for `three` and `four`',
    );
  });
  test.each([
    [{ step: 'stack-submit', branches: ['three', 'three'] }, 'distinct'],
    [{ step: 'release', versions: ['v1', 'v1'] }, 'distinct'],
    [{ step: 'stack-submit', branches: ['-x'] }, 'distinct branch names'],
    [{ step: 'pr', branches: ['three'] }, 'branches is for stack-submit'],
    [{ step: 'pr', does: [] }, 'does must be'],
    [{ step: 'pr', does: ['merge'] }, 'does must be'],
    [{ step: 'pr', does: ['ready', 'ready'] }, 'does must be'],
    [{ step: 'pr', does: 'ready' }, 'does must be'],
    [{ step: 'merge', pulls: ['1'], does: ['ready'] }, 'does is for pr'],
  ])('%o is refused', (input, error) => {
    expect(offerOf(input)).toEqual({ error: expect.stringContaining(error) });
  });
  test('a yes grants it only when the question it answers names every layer', () => {
    expect(refusal(layers, 'yes', 'yes', 'Ship `three` and `four` too?')).toBeNull();
    expect(refusal(layers, 'yes', 'yes', 'Ship `three` too?')).toContain('four');
    expect(refusal(layers, 'yes', 'yes', 'Ship those too?')).toContain('three');
  });
  test('a layer is named only by its exact name, case included', () => {
    const api = { step: 'stack-submit', branches: ['feat/api'] };
    expect(refusal(api, 'yes', 'yes', 'Ship `feat/API` too?')).toContain(
      'spells feat/api in another case',
    );
    expect(refusal(api, 'yes', 'yes', 'Ship `feat/new` too?')).not.toContain('another case');
    const own = actOnRefusal(
      offer({ step: 'merge', pulls: ['42'] }),
      'merge #42',
      said('merge #42', 'Merge org/other#42?'),
      ON_FIX,
      'o/r',
    );
    expect(own).not.toContain('another case');
    expect(refusal(api, 'ship feat/API', 'ship feat/API', '')).toContain(
      'does not name feat/api, and it spells feat/api in another case',
    );
    expect(refusal(api, 'yes', 'yes', 'Ship `feat/api` too?')).toBeNull();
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
    [{ step: 'merge', pulls: ['446'] }, 'merge 446', 'no problem, merge 446', ''],
    [{ step: 'merge', pulls: ['446'] }, 'merge 446', 'no worries, go ahead and merge 446', ''],
    [{ step: 'push-pr', branch: 'fix/x' }, 'ship it', 'ship it, no rush', ''],
    [{ step: 'merge', pulls: ['446'] }, '446', '446', 'Merge #446 or #447?'],
    [{ step: 'merge', pulls: ['446'] }, 'merge 446', 'merge 446 once 447 passes CI', ''],
  ])('%o on %j', (input, quote, text, before) => {
    expect(refusal(input, quote, text, before)).toBeNull();
  });
});

const judged = (input: object, quote: string, text: string, before: string) =>
  actOnRefusal(offer(input), quote, said(text, before), ON_FIX, 'o/r');

describe('a merge of the one pull request the last reply named', () => {
  const M = { step: 'merge', pulls: ['446'] };
  const OPENED = 'Opened https://github.com/o/r/pull/446.\n\nCI is running.';

  test.each([
    'Ok, lets merge',
    "let's merge it",
    "merge it once it's green",
    'please merge the PR',
    'Looks good. Merge when ready',
    'you can merge it if everything looks good',
    'ok, just merge it',
    'Ok, go ahead and merge it',
    'Ok, watch it and you can merge it if everything looks good.',
    'merge once green',
    'lets merge our pull request',
    'great! merge this',
    'ok, lets merge that PR',
    'lets merge it now',
  ])('%j merges it', (text) => {
    expect(judged(M, text, text, OPENED)).toBeNull();
    expect(judged({ ...M, pulls: ['o/r#446'] }, text, text, OPENED)).toBeNull();
    expect(judged({ ...M, pulls: ['447'] }, text, text, OPENED)).not.toBeNull();
  });

  test.each([
    ['merge it', 'let me know when you can merge it'],
    ['merge it', 'check if you can merge it'],
    ['lets merge items into one list', 'lets merge items into one list'],
    ['lets merge it into a single helper', 'lets merge it into a single helper'],
    ['merge this into one file', 'merge this into one file'],
    ['lets merge PR titles into one list', 'lets merge PR titles into one list'],
    // A quote cut short of the number still asked about another pull request.
    ['lets merge', 'lets merge PR 447'],
    ['lets merge', 'lets merge the PR 447'],
    ['please merge', 'please merge that pull request #447'],
    ['lets merge', 'lets merge 447'],
    ['please merge that function', 'please merge that function with the other one'],
    ['the outlets merge it', 'the outlets merge it'],
    // The request stands elsewhere in the message than the words quoted.
    ['we merged the wrong one', 'lets merge it. Actually we merged the wrong one'],
    ['the docs merge', 'the docs merge looked odd. lets merge it'],
    ['merged', 'I went ahead and merged the renovate PR'],
    ['merge', 'I think we can add a ci check to lint the commits before merge.'],
    ['merge', 'check the renovate PRs and see which ones we can merge'],
    ['merge', 'fix the merge acceptance issue we ran into'],
    ['merge it', 'we usually review and merge it later'],
    ['merge the release', 'lets merge the release'],
  ])('%j from %j does not', (quote, text) => {
    expect(judged(M, quote, text, OPENED)).toContain('names #446');
  });

  test.each([
    ['two pull requests', 'Opened #446. #447 is the version PR.'],
    ['two, one by its words', 'PR 447 is green and ready to merge. It follows #446.'],
    ['two, one by its URL', 'Opened https://github.com/o/r/pull/446, after #447.'],
    ['a list', 'The stack is ready: PRs #446, 447 and 448 are green.'],
    ['a choice', 'Ready: #446 or 447.'],
    ['a pair', 'Ready: #446 & 447.'],
    ['an order', 'Ready: #446, then 447.'],
    ['another repository', 'Opened other/x#446.'],
    ['this number in two repositories', 'Opened #446, after other/x#446.'],
    ['none', 'CI is green.'],
  ])('a reply naming %s leaves it unnamed', (_, before) => {
    expect(judged(M, 'lets merge it', 'lets merge it', before)).toContain('names #446');
  });

  test('it covers one pull request, a merge alone, and no bare yes', () => {
    expect(judged({ ...M, pulls: ['446', '447'] }, 'lets merge', 'lets merge', OPENED)).toContain(
      'ask the user which one',
    );
    // Words that hold each step's own word, so only the step keeps them out.
    for (const [step, text] of [
      ['release', 'lets merge it and release'],
      ['merge-release', 'lets merge it and release'],
      ['stack', 'lets merge it'],
      ['approve', 'approve it, then lets merge it'],
    ] as const) {
      const why = judged({ step, pulls: ['446'] }, text, text, OPENED);
      expect(why, step).toContain('names #446');
    }
    expect(judged(M, 'yes', 'yes', OPENED)).toContain('asks for merge');
    const other = 'lets merge it after 447 lands';
    expect(judged(M, other, other, OPENED)).toContain('does not name #446');
  });

  test('a count beside the number is no other pull request', () => {
    const report = 'Opened #446. 822 tests pass and 9 checks are running.';
    expect(judged(M, 'lets merge', 'lets merge', report)).toBeNull();
  });
});

describe('a bare yes to a question offering a choice', () => {
  test.each([
    [{ step: 'merge', pulls: ['5'] }, 'Merge #5 or #6?'],
    [{ step: 'merge', pulls: ['5'] }, 'CI is green. Merge #5, or wait for the review?'],
    [{ step: 'force-push', branch: 'fix/x' }, 'Force-push `fix/x` with a lease, or push it?'],
    [{ step: 'release', version: 'v0.5.2' }, 'Release `v0.5.2`, or keep it for later?'],
    [{ step: 'delete', branch: 'old' }, 'Delete `old` from `origin`, or keep it?'],
  ])('%o is not granted by %j', (input, before) => {
    expect(refusal(input, 'yes', 'yes', before)).toContain('offers a choice');
  });
  test('asks again with a question that offers none', () => {
    const why = refusal({ step: 'merge', pulls: ['5'] }, 'yes', 'yes', 'Merge #5 or #6?');
    expect(offered(why)).toBe('Merge #5?');
    expect(refusal({ step: 'merge', pulls: ['5'] }, 'yes', 'yes', offered(why))).toBeNull();
  });
  test.each([
    ['yes', 'It passed or was skipped. Merge #5?'],
    ['yes', 'Merge #5 from `fix/this-or-that`?'],
    ['5', 'Merge #5 or #6?'],
    ['merge 5', 'Merge #5 or #6?'],
  ])('%j after %j still grants', (quote, before) => {
    expect(refusal({ step: 'merge', pulls: ['5'] }, quote, quote, before)).toBeNull();
  });
});

describe('the remote a push names', () => {
  const REMOTES: Branches = { ...ON_FIX, remotes: ['origin', 'upstream'] };
  const push = (quote: string, before: string, remote?: string) =>
    refusal({ step: 'push', branch: 'fix/x', remote }, quote, quote, before, REMOTES);
  test.each([
    ['push fix/x to origin', '', 'upstream'],
    ['push fix/x to upstream', '', undefined],
    ['yes', 'Push `fix/x` to `origin`?', 'upstream'],
    ['push it', 'Push `fix/x` to `upstream`?', undefined],
  ])('%j after %j is refused for %j', (quote, before, remote) => {
    expect(push(quote, before, remote)).toContain('they named the remote');
  });
  test.each([
    ['push fix/x to upstream', '', 'upstream'],
    ['push fix/x to upstream', 'Push `fix/x` to `origin`?', 'upstream'],
    ['push fix/x', '', undefined],
    ['yes', 'Push `fix/x` to `origin`?', undefined],
  ])('%j after %j is granted for %j', (quote, before, remote) => {
    expect(push(quote, before, remote)).toBeNull();
  });
  test('a branch holding a remote’s name does not name that remote', () => {
    const input = { step: 'push', branch: 'fix/upstream-merge' };
    const quote = 'push fix/upstream-merge';
    expect(refusal(input, quote, quote, '', REMOTES)).toBeNull();
    expect(refusal(input, 'yes', 'yes', 'Push `fix/upstream-merge`?', REMOTES)).toBeNull();
  });
  test('remotes that could not be read refuse a push to a branch, and nothing else', () => {
    const unread: Branches = { ...ON_FIX, remotes: null };
    const quote = 'push fix/x and merge 5';
    const input = { step: 'push', branch: 'fix/x' };
    expect(refusal(input, quote, quote, '', unread)).toContain('remotes could not be read');
    expect(refusal({ step: 'merge', pulls: ['5'] }, quote, quote, '', unread)).toBeNull();
  });
});

describe('a merge is not read off words about another pull request', () => {
  const ASKED = 'Merge #447?';
  test.each([
    ['check 446 first', 'no step'],
    ['446', 'no step'],
    ['merge 447 and approve 446', 'also names #447'],
    ['merge 447 once 446 passes CI', 'also names #447'],
    ['merge https://github.com/o/r/pull/447 then look at 446', 'also names #447'],
  ])('%j does not merge #446', (text, why) => {
    expect(refusal({ step: 'merge', pulls: ['446'] }, text, text, ASKED)).toContain(why);
  });
  test.each([
    [{ step: 'merge-release', pulls: ['446'] }, 'merge and release 447, approve 446'],
    [{ step: 'release', pulls: ['446'] }, 'release 447 and approve 446'],
  ])('%o is not read off %j', (input, text) => {
    expect(refusal(input, text, text)).toContain('also names #447');
  });
  test('a stack merge may name its own layers', () => {
    const text = 'merge 445, 446 and 447';
    expect(refusal({ step: 'stack', pulls: ['447'] }, text, text)).toBeNull();
  });
  test.each([
    ['merge 446', ''],
    ['merge 447 and approve 446', ''],
    ['check 446 first', 'Merge the stack?'],
    ['yes', 'Merge #446?'],
    ['yes', 'Merge o/r#446?'],
    ['yes', 'Merge PR 446?'],
    ['merge it', 'Merge #446?'],
    ['yes, but not the whole stack', 'Merge #446?'],
    ['merge it, not the whole stack', 'Merge #446?'],
    ['yes', 'Merge the stack, starting with #446?'],
    ['do it', 'Merge up to #446?'],
  ])('a whole-stack merge is not read off %j after %j', (text, before) => {
    const why = refusal({ step: 'stack' }, text, text, before);
    expect(why).toContain('this call would merge the whole stack');
    expect(why).toContain('446');
    expect(why).toContain('`pulls`');
  });
  test.each([
    ['merge the stack', ''],
    ['merge the stack', 'Merge #446?'],
    ['merge the stack', '#446 is ready.'],
    ['yes', 'Merge the stack?'],
    ['merge the whole stack', 'Merge #446, or the whole stack?'],
    ['yes', 'Merge #446 and #447?'],
  ])('a whole-stack merge is read off %j after %j', (text, before) => {
    expect(refusal({ step: 'stack' }, text, text, before)).toBeNull();
  });
  test('a whole-stack merge is not read off "merge it" after a line that asked nothing', () => {
    const ready = '#446 is ready.';
    const why = refusal({ step: 'stack' }, 'merge it', 'merge it', ready);
    expect(why).toContain('holds only 446');
    expect(why).toContain('ending your reply on "Merge the stack?"');
    expect(why).not.toContain('`pulls`');
    expect(
      refusal({ step: 'stack', pulls: ['446'] }, 'merge it', 'merge it', ready),
    ).not.toBeNull();
  });
  test('a whole-stack merge reads the words quoted, not the rest of the message', () => {
    const text = 'merge the stack, then check 446';
    expect(refusal({ step: 'stack' }, 'merge the stack', text)).toBeNull();
    expect(refusal({ step: 'stack' }, text, text)).toContain('446');
  });
  test('each pull request of a borrowed merge has to be in the question', () => {
    const both = { step: 'merge', pulls: ['446', '447'] };
    expect(refusal(both, '446 and 447', '446 and 447', ASKED)).toContain('names #446 but no step');
  });
  test.each([
    [{ step: 'merge', pulls: ['446'] }, 'check 446 first', '#447 is green.\n\nMerge it?'],
    [{ step: 'release', pulls: ['446'] }, 'check 446 first', '#447 is green.\n\nRelease it?'],
    [{ step: 'delete', branch: 'fix/x' }, 'check fix/x first', '`fix/y` merged.\n\nDelete it?'],
    [{ step: 'delete', branch: 'main' }, 'check main first', 'Delete remote branch `staging`?'],
    [{ step: 'force-push', branch: 'main' }, 'check main first', 'Force-push `staging`?'],
    [{ step: 'release', pulls: ['446'] }, 'check 446 first', 'CI is green.\n\nRelease it?'],
    [{ step: 'merge', pulls: ['446'] }, '446 first', '#447: 446 tests pass.\n\nMerge it?'],
    [
      { step: 'merge', pulls: ['446'] },
      '446 first',
      '[#446](https://github.com/other/x/pull/446) is green.\n\nMerge it?',
    ],
    [{ step: 'merge', pulls: ['446'] }, '446', 'Which one should I merge first?'],
  ])('%o takes no step for %j from %j', (input, text, before) => {
    expect(judged(input, text, text, before)).toContain('no step');
  });
  test('an incidental number in a question is not what a bare yes agrees to', () => {
    const input = { step: 'merge', pulls: ['o/r#10'] };
    expect(judged(input, 'yes', 'yes', 'Merge #447 in 10 minutes?')).toContain('names o/r#10');
  });
  test('a number answers the question that names it, however the call spells it', () => {
    for (const pull of ['446', 'o/r#446']) {
      const input = { step: 'merge', pulls: [pull] };
      expect(judged(input, '446 first', '446 first', 'Merge #446 or #447?'), pull).toBeNull();
    }
  });
  test('a version, path or ordinal is no other pull request, and a branch step borrows the same way', () => {
    for (const text of [
      'merge 446 for v0.52.0',
      'merge 446 for 0.52.0',
      'merge 446 from fix/12',
      'merge 446 for the 2nd release',
    ]) {
      expect(refusal({ step: 'merge', pulls: ['446'] }, text, text), text).toBeNull();
    }
    expect(
      refusal({ step: 'push', branch: 'fix/y' }, 'fix/y first', 'fix/y first', 'Push `fix/x`?'),
    ).toContain('no step');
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

  describe('a hard step the user did not name whole offers a question whose yes grants it', () => {
    const HARD: [object, string][] = [
      [{ step: 'release', pulls: ['130'] }, 'merge 130'],
      [{ step: 'release', pulls: ['other/x#179'] }, 'merge 179'],
      [{ step: 'release', versions: ['v1.2.0', 'pkg@2.0.0'] }, 'ship v1.2.0 and pkg@2.0.0'],
      [{ step: 'merge-release', pulls: ['130'] }, 'merge 130'],
      [{ step: 'stack-push' }, 'go ahead'],
      [{ step: 'stack-submit' }, 'go ahead'],
      [{ step: 'stack-submit', branches: ['three', 'four'] }, 'go ahead'],
      [{ step: 'force-push', branch: 'feat/y' }, 'push feat/y'],
      [{ step: 'force-push-bare', branch: 'feat/y' }, 'force push feat/y'],
      [{ step: 'force-push-tag', version: 'v1' }, 'force push v1'],
      [{ step: 'delete', branch: 'old' }, 'drop old'],
    ];
    const UNNAMED: [object, string][] = [
      [{ step: 'release', versions: ['v1.2.0'] }, 'release it'],
      [{ step: 'stack-submit', branches: ['three'] }, 'ship it'],
      [{ step: 'force-push', branch: 'feat/y' }, 'force push it'],
      [{ step: 'delete', branch: 'old' }, 'delete it'],
    ];
    const OTHER: [object, string, string][] = [
      [{ step: 'release', versions: ['v1.2.0'] }, 'release v1', 'v1.2.0'],
      [{ step: 'force-push', branch: 'fix/x' }, 'force push feat/y', 'fix/x'],
      [{ step: 'stack-submit', branches: ['three', 'four'] }, 'ship it and open three', 'four'],
    ];

    test.each(OTHER)(
      '%o after %j still points at what the quote names, and asks about %s',
      (input, quote, missing) => {
        const r = refusal(input, quote, quote);
        expect(r).toContain('act on what it names');
        expect(r).toContain(`, or, for ${missing}, ask them`);
      },
    );

    test.each([
      [{ step: 'merge', pulls: ['3'] }, 'merge 4'],
      [{ step: 'push', branch: 'feat/y' }, 'push fix/x'],
    ])(
      'a step that can be undone, %o after %j, only points at what the quote names',
      (input, quote) => {
        expect(refusal(input, quote, quote)).toMatch(
          /act on what it names, quoting the words that name each$/,
        );
      },
    );

    test('every hard step has a case', () => {
      const covered = new Set(HARD.map(([input]) => offer(input).step));
      expect(OFFER_STEPS.filter((s) => isHard(s) !== covered.has(s))).toEqual([]);
    });

    const handedOver = [...HARD, ...UNNAMED, ...OTHER.map(([i, q]): [object, string] => [i, q])];
    test.each(handedOver)('%o after %j', (input, quote) => {
      const ask = offered(refusal(input, quote, quote));
      expect(ask).toBe(questionFor(offer(input)));
      expect(refusal(input, 'yes', 'yes', ask)).toBeNull();
    });

    test.each(STEPS.map(([input]) => [input]))(
      'a yes to the question for %o grants it',
      (input) => {
        expect(refusal(input, 'yes', 'yes', questionFor(offer(input)))).toBeNull();
      },
    );

    test.each([[['ready']], [['revert']], [['ready', 'open']]] as const)(
      'a yes to the question for a pr that does %j grants pr',
      (does) => {
        const asked: Offer = { step: 'pr', does };
        const input = inputOf(asked);
        expect(input).toEqual({ step: 'pr', does });
        expect(refusal(input, 'yes', 'yes', questionFor(asked))).toBeNull();
      },
    );

    test.each([
      [{ step: 'merge', pulls: ['130'] }, 'merge it'],
      [{ step: 'push', branch: 'feat/y' }, 'push it'],
    ])('a step that can be undone, %o after %j, offers no question', (input, quote) => {
      const r = refusal(input, quote, quote);
      expect(r).not.toBeNull();
      expect(offered(r)).toBeUndefined();
    });

    test('a yes to a question naming the default branch grants the push to it', () => {
      const push = { step: 'push', branch: 'main' };
      const onMain: Branches = {
        current: 'main',
        defaults: ['main', 'master'],
        remotes: ['origin'],
      };
      expect(refusal(push, 'yes', 'yes', 'Should I push main to origin?', onMain)).toBeNull();
      expect(refusal(push, 'yes', 'yes', 'Should I push to origin?', onMain)).not.toBeNull();
    });

    test('after a question it asked but did not end on', () => {
      const release = { step: 'release', pulls: ['130'] };
      const ask = offered(refusal(release, 'yes', 'yes', 'Release it?\nCI is green.'));
      expect(ask).toBe('Release #130?');
    });
  });

  const MERGE = { step: 'merge', pulls: ['446'] };
  test.each([
    [MERGE, 'merge 446', 'what would merge 446 do?'],
    [{ step: 'merge', pulls: ['116'] }, 'merge 116', 'should we merge 116?'],
    [{ step: 'push', branch: 'fix/x' }, 'push', 'did you push yet?'],
    [{ step: 'release', pulls: ['116'] }, 'release #116', 'what does release #116 contain?'],
    [MERGE, 'merge 446', 'is it ok to merge 446?'],
    [{ step: 'merge', pulls: ['116'] }, 'should we merge 116?', 'should we merge 116?'],
    [MERGE, 'merge 446', 'ok, should we merge 446?'],
    [MERGE, 'merge 446', 'so should we merge 446?'],
    [MERGE, 'merge 446', 'hmm, is it safe to merge 446?'],
    [MERGE, 'merge 446', 'Shall we merge 446?'],
    [MERGE, 'merge 446', 'Any reason not to merge 446?'],
    [MERGE, 'merge 446', 'could we merge 446 later?'],
    [MERGE, 'merge 446', 'CI passed\nshould we merge 446?'],
    [MERGE, 'merge 446', 'could you read the logs\nshould we merge 446?'],
    [MERGE, 'merge 446', 'Should we merge 446?!'],
    [MERGE, 'merge 446', 'merge 446 — sound good?'],
    [MERGE, 'merge 446', 'should we merge\n446?'],
    [MERGE, 'merge 446', 'should we merge \n 446?'],
    [MERGE, 'should we merge 446? yes', 'should we merge 446? yes'],
    [MERGE, 'ok. should we merge 446?', 'ok. should we merge 446?'],
    [MERGE, 'thanks! should we merge 446', 'thanks! should we merge 446?'],
  ])('a question that asks, not requests: %j from %j', (input, quote, text) => {
    expect(refusal(input, quote, text)).toBe(
      'that is a question, not a request: answer it, then ask',
    );
  });
  test.each([
    [MERGE, 'merge 446', 'can you merge 446?'],
    [{ step: 'push', branch: 'fix/x' }, 'push it', 'could you push it?'],
    [MERGE, 'merge 446', 'would you merge 446?'],
    [MERGE, 'merge 446', 'please merge 446?'],
    [MERGE, 'merge 446', 'merge 446?'],
    // The quote's sentence ends at its period, so the question after it is another.
    [MERGE, 'merge 446', 'ok merge 446. right?'],
    [MERGE, 'merge 446', 'what a week. merge 446'],
    [MERGE, 'merge 446', 'Should we merge 446? Actually yes, merge 446.'],
    [MERGE, 'ok. merge 446?', 'ok. merge 446?'],
    [MERGE, 'merge 446', 'could you\nmerge 446?'],
    [MERGE, 'merge 446', 'merge 446\nwhat about the logs?'],
  ])('a request, though put as a question, grants: %j from %j', (input, quote, text) => {
    expect(refusal(input, quote, text)).toBeNull();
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
    const onMain = { current: 'main', defaults: ['main', 'master'], remotes: ['origin'] };
    expect(refusal({ step: 'push', branch: 'main' }, 'push it', 'push it', '', onMain)).toContain(
      'main',
    );
  });
  test('an unnamed push when the branch could not be read', () => {
    const unread = { current: null, defaults: ['main'], remotes: ['origin'] };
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

describe('a stop word', () => {
  test.each([
    ["don't merge 446", "don't merge 446"],
    ['merge 446 but wait', 'merge 446 but wait for CI first'],
    ['yes, but not yet', 'yes, but not yet'],
  ])('inside the quote refuses: %j', (quote, text) => {
    expect(refusal({ step: 'merge', pulls: ['446'] }, quote, text, 'Merge #446?')).toContain(
      'the quote holds',
    );
  });
  test.each([
    ['merge 450', 'Lets merge 450 while we wait'],
    ['merge 450', 'while we wait, merge 450'],
    ['merge 446', 'merge 446. wait, what about 447?'],
    ['merge 446', 'merge 446, no rush'],
  ])('outside the quote does not: %j in %j', (quote, text) => {
    const pull = /\d+/.exec(quote)?.[0] ?? '';
    expect(refusal({ step: 'merge', pulls: [pull] }, quote, text)).toBeNull();
  });
  test.each([
    ["don't merge 446", 'merge 446'],
    ['no need to merge 446 anymore', 'merge 446'],
    ['merge 446. no, do not merge 446', 'merge 446'],
    ['please never merge 446', 'merge 446'],
    ["I wouldn't merge 446 yet", 'merge 446'],
    ["we can't just merge 446", 'merge 446'],
    ["let's not\nmerge 446", 'merge 446'],
    ['we cannot merge 446 yet', 'merge 446'],
    ['we cant merge 446 yet', 'merge 446'],
    ["don't actually merge 446", 'merge 446'],
    ["I wouldn't merge 446 yet", "I wouldn't merge 446 yet"],
    ["we can't merge 446", "we can't merge 446"],
    ['never merge 446', 'never merge 446'],
    ["let's not merge 446", "let's not merge 446"],
    ['we cannot merge 446', 'we cannot merge 446'],
    ['merge 447 but never merge 446', 'merge 447 but never merge 446'],
    ['better not to merge 446', 'merge 446'],
    ["we're not going to merge 446", 'merge 446'],
    ["we won't be merging 446", 'merging 446'],
  ])('a negation directly before the step refuses: %j quoted as %j', (text, quote) => {
    expect(refusal({ step: 'merge', pulls: ['446'] }, quote, text)).toContain(
      'comes just before the step',
    );
  });
  test.each([
    "it's not urgent, but merge 446",
    'if CI is not red merge 446',
    'not sure about 447 but merge 446',
    "don't merge 447 yet but merge 446",
    "- don't merge 447\n- merge 446",
    "can't wait to merge 446",
  ])('a negation further back does not: %j', (text) => {
    expect(refusal({ step: 'merge', pulls: ['446'] }, 'merge 446', text)).toBeNull();
  });
  test.each([
    "we can't remove the flag yet, but merge 446",
    "I won't answer that comment now; merge 446",
  ])("a negation before another step's word does not: %j quoted whole", (text) => {
    expect(refusal({ step: 'merge', pulls: ['446'] }, text, text)).toBeNull();
  });
  test.each([
    "reply that we won't resolve it in 446",
    'reply on 446 that we are not going to respond further',
  ])("a negation in a reply's own text does not: %j", (text) => {
    expect(refusal({ step: 'comment', pulls: ['446'] }, text, text)).toBeNull();
  });
  test("a negation before a reply's first word refuses", () => {
    const text = "don't reply on 446";
    expect(refusal({ step: 'comment', pulls: ['446'] }, 'reply on 446', text)).toContain(
      'comes just before the step',
    );
  });
});

describe('the answered question fills in only what the quote leaves unnamed', () => {
  test('a quote naming another pull request is not the one asked about', () => {
    const r = refusal({ step: 'merge', pulls: ['446'] }, 'merge 447', 'merge 447', 'Merge #446?');
    expect(r).toContain('#446');
  });
  test("a quote naming another step does not take the question's", () => {
    const before = 'Push `fix/x` to `origin`?';
    const r = refusal({ step: 'push', branch: 'fix/x' }, 'merge 446', 'merge 446', before);
    expect(r).toContain('asks for push');
  });
  test('a quote naming its step takes its target from the question', () => {
    const r = refusal({ step: 'merge', pulls: ['446'] }, 'merge it', 'merge it', 'Merge #446?');
    expect(r).toBeNull();
  });
});

describe("another repository's pull request", () => {
  const other = { step: 'merge', pulls: ['other/x#446'] };
  test.each(['merge other/x#446', 'merge x#446', 'merge https://github.com/other/x/pull/446'])(
    'is named by %j',
    (quote) => {
      expect(refusal(other, quote, quote)).toBeNull();
    },
  );
  test('is not named by its number alone', () => {
    expect(refusal(other, 'merge 446', 'merge 446')).toContain('other/x#446');
  });
  test("this repository's is not named by another's", () => {
    const r = refusal({ step: 'merge', pulls: ['446'] }, 'merge other/x#446', 'merge other/x#446');
    expect(r).toContain('#446');
  });

  describe('by its number alone, when the question answered named it', () => {
    test.each([
      ['the question named it', 'Merge other/x#446?'],
      ['the question named it by URL', 'Merge https://github.com/other/x/pull/446?'],
      ['the question named two', 'Merge other/x#446? Separately, release other/x#452?'],
    ])('is named: %s', (_name, question) => {
      expect(refusal(other, 'merge 446', 'Ok, lets merge 446', question)).toBeNull();
    });

    test('a release of another repository is named the same way', () => {
      const release = { step: 'release', pulls: ['other/x#452'] };
      expect(refusal(release, 'release 452', 'release 452', 'Release other/x#452?')).toBeNull();
    });

    test.each([
      ['two repositories have that number', 'Merge other/x#446 or more/y#446?'],
      ['this repository has it too', 'Merge #446, or other/x#446?'],
      ['the question named another number', 'Merge other/x#447?'],
      ['the question named that number in another repository', 'Merge more/y#446?'],
      ['a fork of the same name has that number', 'Merge fork/x#446 or other/x#446?'],
      [
        'a fork of the same name has it, by URL',
        'Merge https://github.com/fork/x/pull/446 or other/x#446?',
      ],
    ])('is not named: %s', (_name, question) => {
      expect(refusal(other, 'merge 446', 'merge 446', question)).toContain('other/x#446');
    });

    test('a version that starts with the number does not name it', () => {
      const r = refusal(
        other,
        'merge #447 for version 446.0',
        'merge #447 for version 446.0',
        'Merge other/x#446 or other/x#447?',
      );
      expect(r).not.toBeNull();
    });

    test('a number two pull requests share asks which one, naming each', () => {
      const r = refusal(other, 'merge 446', 'merge 446', 'Merge fork/x#446 or other/x#446?');
      expect(r).toContain('fork/x#446, other/x#446');
      expect(r).toContain('ask the user which one');
    });

    test("this repository's pull request is not named after a question about another's", () => {
      const own = { step: 'merge', pulls: ['446'] };
      expect(refusal(own, 'merge 446', 'merge 446', 'Merge other/x#446?')).not.toBeNull();
      expect(refusal(own, 'merge 446', 'merge 446', 'Merge #446?')).toBeNull();
      expect(refusal(own, 'merge 446', 'merge 446')).toBeNull();
    });

    describe('in a session whose repository is own/repo', () => {
      const here = 'own/repo';
      const own = { step: 'merge', pulls: ['446'] };
      const ask = (input: object, question: string) =>
        actOnRefusal(offer(input), 'merge 446', said('merge 446', question), ON_FIX, here);

      test.each([
        'Merge [#446](https://github.com/own/repo/pull/446)?',
        'Merge #446 (https://github.com/own/repo/pull/446)?',
        'Merge #446? CI green on https://github.com/own/repo/pull/446/checks',
        'Merge https://github.com/own/repo/pull/446?',
        'Merge own/repo#446?',
        'Merge PR#446?',
      ])("this repository's pull request is named after %j", (question) => {
        expect(ask(own, question)).toBeNull();
      });

      test("this repository's, offered in full, is named after a bare #446", () => {
        expect(ask({ step: 'merge', pulls: ['own/repo#446'] }, 'Merge #446?')).toBeNull();
      });

      const yes = (pulls: string[], question: string, repo: string | null = here) =>
        actOnRefusal(offer({ step: 'merge', pulls }), 'yes', said('yes', question), ON_FIX, repo);

      test.each([
        ['the number alone, after the full name', ['446'], 'Merge own/repo#446?'],
        ['the number alone, after the URL', ['446'], 'Merge https://github.com/own/repo/pull/446?'],
        ['the full name, after the number alone', ['own/repo#446'], 'Merge #446?'],
      ])("a bare yes grants this repository's pull request offered as %s", (_, pulls, question) => {
        expect(yes(pulls, question)).toBeNull();
      });

      test("a bare yes after PR#446 grants this repository's pull request without reading it", () => {
        expect(yes(['446'], 'Merge PR#446?', null)).toBeNull();
      });

      test.each([
        ['another repository', ['446'], 'Merge other/x#446?', here],
        ['an unread session repository', ['446'], 'Merge own/repo#446?', null],
        ["this repository's, for another's offered", ['other/x#446'], 'Merge #446?', here],
        [
          "this repository's in full, for another's offered",
          ['other/x#446'],
          'Merge own/repo#446?',
          here,
        ],
      ])('a bare yes still names nothing after %s', (_, pulls, question, repo) => {
        expect(yes(pulls, question, repo)).toContain('neither the quote nor the question');
      });

      test('offered in full when the session repository could not be read, the refusal says so', () => {
        const r = actOnRefusal(
          offer({ step: 'merge', pulls: ['own/repo#446'] }),
          'merge 446',
          said('merge 446', 'Merge #446?'),
          ON_FIX,
          null,
        );
        expect(r).toContain(
          "this session's repository could not be read to tell whether 446 alone means own/repo#446",
        );
        expect(r).toContain('pass the number alone');
      });

      test('a pull request the user never named is not blamed on the unread repository', () => {
        const r = actOnRefusal(
          offer({ step: 'merge', pulls: ['own/repo#446', 'other/x#447'] }),
          'merge 446',
          said('merge 446', 'Merge own/repo#446?'),
          ON_FIX,
          null,
        );
        expect(r).toContain('does not name other/x#447');
        expect(r).not.toContain('could not be read');
      });

      test.each([
        ['a number only the question gives', '12', 'Shall I merge #446?'],
        ['the number in another repository', '446', 'Shall I merge other/x#446?'],
      ])('the unread repository is not blamed for %s', (_, quote, question) => {
        const r = actOnRefusal(
          offer({ step: 'merge', pulls: ['own/repo#446'] }),
          quote,
          said(quote, question),
          ON_FIX,
          null,
        );
        expect(r).not.toBeNull();
        expect(r).not.toContain('could not be read');
      });

      test('the hint names no question that would still be refused', () => {
        const unrelated = answer('Want me to open a PR?\nSee https://x.dev/a?b=1');
        expect(unrelated).not.toBeNull();
        expect(unrelated).not.toContain('Your reply asked');
        const release = actOnRefusal(
          offer({ step: 'merge-release', pulls: ['446'] }),
          'Ok, lets do that',
          said('Ok, lets do that', 'Merge #446?\n\nThe release PR rebuilds after it.'),
          ON_FIX,
          here,
        );
        expect(release).not.toBeNull();
        expect(release).not.toContain('Your reply asked');
      });

      const answer = (before: string) =>
        actOnRefusal(
          offer(own),
          'Ok, lets do that',
          said('Ok, lets do that', before),
          ON_FIX,
          here,
        );

      test.each([
        ['a note', 'Merge #446?\n\nThe release PR rebuilds after it.'],
        ['another step', 'Merge #446?\nFirst, I recommend rerunning the tests.'],
      ])(
        'a line after the question (%s) grants nothing, and the refusal names the question',
        (_, before) => {
          expect(answer(before)).toContain('Your reply asked "Merge #446?" but did not end on it');
        },
      );

      test('a line after the question naming another pull request grants neither', () => {
        expect(answer('Merge #446?\nInstead, I recommend merging #447.')).not.toBeNull();
      });

      test('only a line ending in a question mark is a question', () => {
        expect(buriedQuestion('Merge #446?\n\nSee https://x.dev/a?b=1 for the log.')).toBe(
          'Merge #446?',
        );
        expect(buriedQuestion('Release 1.2.3? Not yet: CI is red.\nI will fix it.')).toBeNull();
        expect(buriedQuestion('Merge #446?')).toBeNull();
        expect(buriedQuestion('CI is green.')).toBeNull();
      });

      test('a URL without a scheme still counts as another pull request of that number', () => {
        const r = ask(other, 'Merge other/x#446 or github.com/more/y/pull/446?');
        expect(r).toContain('ask the user which one');
      });

      test('a question naming that number only for others does not ask which', () => {
        const r = ask(other, 'Merge fork/x#446 or more/y#446?');
        expect(r).toContain('other/x#446');
        expect(r).not.toContain('ask the user which one');
      });

      test('a session repository gh gives in another case still names its own', () => {
        const r = actOnRefusal(
          offer(own),
          'merge 446',
          said('merge 446', 'Merge https://github.com/own/repo/pull/446?'),
          ON_FIX,
          'Own/Repo',
        );
        expect(r).toBeNull();
      });

      test("this repository's and another's of one number asks which, naming each", () => {
        const r = ask(own, 'Merge #446, or other/x#446?');
        expect(r).toContain('#446, other/x#446');
        expect(r).toContain('ask the user which one');
      });
    });

    test('a number tied to another repository in the quote still names that one', () => {
      const r = refusal(other, 'merge more/y#446', 'merge more/y#446', 'Merge other/x#446?');
      expect(r).toContain('other/x#446');
    });
  });
});

describe('namesPull', () => {
  test.each([
    [{ step: 'merge', pulls: ['446'] }, true],
    [{ step: 'merge', pulls: ['other/x#446'] }, true],
    [{ step: 'release', pulls: ['452'] }, true],
    [{ step: 'push-tag', version: 'v2.0.1' }, false],
    [{ step: 'delete', branch: 'fix/123' }, false],
    [{ step: 'release', versions: ['v1.2.0'] }, false],
  ])('%j names a pull request: %s', (input, want) => {
    expect(namesPull(offer(input))).toBe(want);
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
    'no',
    'no, merge it later',
    'no problem? no.',
    'no need to merge 446',
  ])('finds one in %j', (text) => {
    expect(stopWordIn(text)).not.toBeNull();
  });
  test.each([
    'merge 446',
    'nowhere',
    'holder',
    'stopwatch',
    'note',
    'awaited',
    'no problem',
    'no problems',
    'no worries',
    'ship it, no rush',
    'no doubt',
  ])('finds none in %j', (text) => {
    expect(stopWordIn(text)).toBeNull();
  });
});
