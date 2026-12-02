import { describe, expect, test } from 'vitest';

import { combine, NO_GRANT, type Grant } from '../../hooks/consent/consent';
import {
  besideOf,
  dropsGrant,
  endsReady,
  grantOf,
  holdOf,
  isReply,
  mandateAfter,
  stepsNamed,
  unreadOffer,
} from '../../hooks/consent/exact';
import {
  OFFER_STEPS,
  offerQuestion,
  pushQuestion,
  type OfferStep,
} from '../../hooks/consent/offers';

const grant = (part: Partial<Grant>): Grant => ({ ...NO_GRANT, ...part });
describe('only a yes grants', () => {
  const offer = 'Done.\n\nPush `fix/x` to `origin`?';
  test.each([
    'push it',
    'ship it',
    'yes, ship it',
    'merge 316',
    'Ok, lets merge them',
    'release',
    'reply to the review',
    'yes, push the tag',
    'merge it when it is ready',
  ])('%s grants nothing, whatever the answer offered', (text) => {
    expect(grantOf(text)).toEqual(NO_GRANT);
    expect(grantOf(text, offer)).toEqual(NO_GRANT);
  });
  test('a bare yes grants the offered question, and nothing without one', () => {
    expect(grantOf('yes', offer)).toEqual(grant({ push: 'push', pushNamed: ['fix/x'] }));
    expect(grantOf('yes', 'Done.')).toEqual(NO_GRANT);
  });
});

const SAMPLES: Record<OfferStep, readonly [object, Partial<Grant>][]> = {
  merge: [
    [{ pulls: ['316'] }, { merge: true, mergeNamed: ['316'] }],
    [
      { pulls: ['41', '42', '43'], method: 'squash' },
      { merge: true, mergeNamed: ['41', '42', '43'] },
    ],
    [
      { pulls: ['o/r#53'], method: 'rebase' },
      { merge: true, mergeNamed: ['o/r#53'] },
    ],
    [{ pulls: ['Oakoss/Linesmith#53'] }, { merge: true, mergeNamed: ['oakoss/linesmith#53'] }],
  ],
  release: [
    [{ pulls: ['343'] }, { merge: true, mergeNamed: ['343'], release: true }],
    [
      { version: 'review-cycle@0.39.0' },
      {
        release: true,
        releaseNamed: ['review-cycle@0.39.0'],
        push: 'push',
        pushNamed: ['tag:review-cycle@0.39.0'],
      },
    ],
    [
      { versions: ['pr-kit@0.6.1', 'pr-watch@0.9.0', 'review-cycle@0.39.0'] },
      {
        release: true,
        releaseNamed: ['pr-kit@0.6.1', 'pr-watch@0.9.0', 'review-cycle@0.39.0'],
        push: 'push',
        pushNamed: ['tag:pr-kit@0.6.1', 'tag:pr-watch@0.9.0', 'tag:review-cycle@0.39.0'],
      },
    ],
    [
      { versions: ['v1.2.0', 'v1.3.0'] },
      {
        release: true,
        releaseNamed: ['v1.2.0', 'v1.3.0'],
        push: 'push',
        pushNamed: ['tag:v1.2.0', 'tag:v1.3.0'],
      },
    ],
  ],
  'push-tag': [[{ version: 'pr-kit@0.6.1' }, { push: 'push', pushNamed: ['tag:pr-kit@0.6.1'] }]],
  'force-push-tag': [[{ version: 'v1.2.0' }, { push: 'bare', pushNamed: ['tag:v1.2.0'] }]],
  'merge-release': [[{ pulls: ['343'] }, { merge: true, mergeNamed: ['343'], release: true }]],
  approve: [[{ pulls: ['12'] }, { approve: true }]],
  comment: [[{ pulls: ['o/r#12'] }, { comment: true }]],
  stack: [
    [{}, { mergeStack: ['stack'] }],
    [{ pulls: ['42'] }, { mergeStack: ['upto:42'] }],
  ],
  push: [
    [{ branch: 'main' }, { push: 'push', pushNamed: ['main'] }],
    [
      { branch: 'Feat/X', remote: 'fork' },
      { push: 'push', pushNamed: ['feat/x'] },
    ],
  ],
  'force-push': [
    [
      { branch: 'main', remote: 'fork' },
      { push: 'lease', pushNamed: ['main'] },
    ],
  ],
  'push-pr': [[{ branch: 'feat/x' }, { push: 'push', pushNamed: ['feat/x'], pr: true }]],
  pr: [[{}, { pr: true }]],
  delete: [[{ branch: 'feat/x' }, { push: 'push' }]],
  'force-push-bare': [[{ branch: 'main' }, { push: 'bare', pushNamed: ['main'] }]],
  'stack-push': [[{}, { push: 'lease' }]],
  'stack-submit': [[{}, { push: 'lease', pr: true }]],
};

const questions = OFFER_STEPS.flatMap((step) =>
  SAMPLES[step].map(([input, part]): [string, Partial<Grant>] => {
    const q = offerQuestion({ step, ...input });
    if ('error' in q) throw new Error(`${step}: ${q.error}`);
    return [q.question, part];
  }),
);

describe("a yes to the offer tool's question", () => {
  test.each(questions)('%s', (question, part) => {
    const answer = `Checks pass.\n\n${question}`;
    expect(grantOf('yes', answer)).toEqual(grant(part));
    expect(grantOf('Ok, lets do that.', answer)).toEqual(grant(part));
    expect(unreadOffer('yes', answer)).toBeNull();
  });

  test.each(questions)('%s: only as the whole last line', (question) => {
    expect(grantOf('yes', `${question} Or should I wait?`)).toEqual(NO_GRANT);
    expect(grantOf('yes', `${question}\n\nSay the word.`)).toEqual(NO_GRANT);
    expect(grantOf('yes', question.toLowerCase())).toEqual(NO_GRANT);
    expect(grantOf('yes', `If CI passes:\n${question}`)).toEqual(NO_GRANT);
    expect(grantOf('yes', `If CI passes:\n \t\n${question}`)).toEqual(NO_GRANT);
    expect(grantOf('yes', `If CI passes:\r\n\r\n${question}`)).toEqual(NO_GRANT);
    expect(grantOf('yes', `Once the docs land,\n\n${question}`)).toEqual(NO_GRANT);
    expect(grantOf('yes', `CI is green.\n${question}`)).toEqual(NO_GRANT);
    expect(grantOf('yes', `Checks pass. If CI passes:\n\n${question}`)).toEqual(NO_GRANT);
    expect(
      grantOf('yes', `If all checks (e.g. the integration tests) pass:\n\n${question}`),
    ).toEqual(NO_GRANT);
    expect(grantOf('yes', `Merge it only if CI passes:\n\n${question}`)).toEqual(NO_GRANT);
    expect(grantOf('yes', `Then, once CI passes:\n\n${question}`)).toEqual(NO_GRANT);
  });

  test.each([
    'If',
    'Once',
    'When',
    'Whenever',
    'After',
    'Unless',
    'Until',
    'As soon as',
    'Provided',
    'Assuming',
    'Before',
  ])('a lead-in opening "%s" makes the question conditional', (word) => {
    expect(grantOf('yes', `${word} CI passes:\n\nMerge #5?`)).toEqual(NO_GRANT);
  });

  // Measured in real answers: purpose clauses such as these, never a condition.
  test.each(['It is clean. To post the pending reply:', 'Here it is as one:', 'Separately,'])(
    'under "%s", a yes grants nothing and the refusal names the lead-in',
    (lead) => {
      const answer = `${lead}\n\nMerge #5?`;
      expect(grantOf('yes', answer)).toEqual(NO_GRANT);
      expect(unreadOffer('yes', answer)?.why).toContain(
        "the line above it ended in a colon or comma, which reads as a condition on it; ask again with the same question alone in the answer's last paragraph, with no line above it ending in ':' or ','",
      );
    },
  );

  test('a reply question under a lead-in gets the same message, naming the reply', () => {
    const r = unreadOffer('yes', 'Separately,\n\nReply to the review on #5?');
    expect(r?.steps).toEqual(['comment']);
    expect(r?.why).toContain('the line above it ended in a colon or comma');
  });

  test('a yes to the two questions a push refusal writes names where the push goes', () => {
    expect(grantOf('yes', 'Done.\n\nPush to `main`?')).toEqual(
      grant({ push: 'push', pushNamed: ['main'] }),
    );
    expect(grantOf('yes', 'Done.\n\nPush the `v1` tag?')).toEqual(
      grant({ push: 'push', pushNamed: ['tag:v1'] }),
    );
  });

  test('a yes to a push question naming several refs covers every one, at its force', () => {
    for (const [level, targets, question] of [
      ['push', [{ branch: 'feat/a+b' }], 'Push to `feat/a+b`?'],
      ['lease', [{ branch: 'feat/a+b' }], 'Force-push `feat/a+b` with a lease?'],
      ['push', [{ branch: 'Main' }, { tag: 'v1' }], 'Push `Main` and the `v1` tag?'],
      ['lease', [{ tag: 'v1' }], 'Force-push the `v1` tag with a lease?'],
      [
        'bare',
        [{ branch: 'main' }, { tag: 'v1' }, { tag: 'v2' }],
        'Force-push `main`, the `v1` tag and the `v2` tag without a lease?',
      ],
    ] as const) {
      expect(pushQuestion(targets, level)).toBe(question);
      expect(grantOf('yes', `Done.\n\n${question}`)).toEqual(
        grant({
          push: level,
          pushNamed: targets.map((t) => ('tag' in t ? `tag:${t.tag}` : t.branch.toLowerCase())),
        }),
      );
    }
    for (const near of [
      'Push `main` and the `v1` tags?',
      'Push `main` and `v1` tag?',
      'Force-push the `v1` tag with lease?',
      'Push the v1 tag?',
      'Push `main` or the `v1` tag?',
      'Push `main`, or the `v1` tag?',
    ]) {
      expect(grantOf('yes', `Done.\n\n${near}`)).toEqual(NO_GRANT);
    }
  });

  test('a yes to any other question grants nothing, and says why', () => {
    const answer = 'All green.\n\nWant me to push and open the PR?';
    expect(grantOf('yes', answer)).toEqual(NO_GRANT);
    expect(unreadOffer('yes', answer)).toEqual({
      why: expect.stringContaining('"Want me to push and open the PR?"') as string,
      steps: ['push', 'pr'],
    });
    expect(grantOf('yes', 'Merge Linesmith#53?')).toEqual(NO_GRANT);
    // offers.ts writes a URL only where `owner/name#n` cannot name the repository.
    expect(grantOf('yes', 'Merge https://github.com/o/r/pull/5?')).toEqual(NO_GRANT);
    expect(grantOf('yes', 'Merge #4 and https://github.com/o/r/pull/5?')).toEqual(NO_GRANT);
    expect(unreadOffer('yes', 'Tests pass.')).toBeNull();
    // A step the answer only reported is not one it offered.
    expect(unreadOffer('yes', 'Pushed. Opened #12.\nWant me to fix the lint?')).toBeNull();
    expect(unreadOffer('thanks', answer)).toBeNull();
  });

  test.each([
    'yes',
    'Yep.',
    'ok',
    'sure',
    'go ahead',
    'do it',
    'yes please',
    'ok, go ahead',
    'lgtm',
  ])('%s is a yes', (text) => expect(isReply(text)).toBe(true));
  test.each(['looks good', 'yes but wait', 'ok, ship it', 'great', ''])('%s is not', (text) =>
    expect(isReply(text)).toBe(false),
  );
});

describe('a release by hand', () => {
  const THREE = 'Release `pr-kit@0.6.1`, `pr-watch@0.9.0` and `review-cycle@0.39.0`?';
  const tags = ['tag:pr-kit@0.6.1', 'tag:pr-watch@0.9.0', 'tag:review-cycle@0.39.0'];
  const versions = ['pr-kit@0.6.1', 'pr-watch@0.9.0', 'review-cycle@0.39.0'];
  const all = grant({ release: true, releaseNamed: versions, push: 'push', pushNamed: tags });
  const one = grant({
    release: true,
    releaseNamed: ['v0.25.0'],
    push: 'push',
    pushNamed: ['tag:v0.25.0'],
  });

  test('a yes to a question naming versions covers each tag and the release', () => {
    expect(grantOf('yes', `Tags are ready.\n\n${THREE}`)).toEqual(all);
    expect(grantOf('yes', 'Release `v0.25.0`?')).toEqual(one);
  });

  test('a release naming nothing is never narrowed by one naming versions', () => {
    const v1 = grant({ release: true, releaseNamed: ['v1'] });
    const v2 = grant({ release: true, releaseNamed: ['v2'] });
    const any = grant({ release: true });
    expect(combine(v1, v2).releaseNamed).toEqual(['v1', 'v2']);
    expect(combine(v1, any).releaseNamed).toEqual([]);
    expect(combine(any, v1).releaseNamed).toEqual([]);
    expect(combine(v1, NO_GRANT).releaseNamed).toEqual(['v1']);
  });

  test('a yes to a release question naming a pull request merges that one and names no tag', () => {
    expect(grantOf('yes', 'Release #343?')).toEqual(
      grant({ merge: true, mergeNamed: ['343'], release: true }),
    );
  });

  test('a no to a release question holds the release, not every push', () => {
    expect(holdOf('no', 'Release `v0.25.0`?')).toEqual({ step: 'release', how: 'declined' });
    expect(holdOf('not yet', `Tags are ready.\n\n${THREE}`)).toEqual({
      step: 'release',
      how: 'declined',
    });
    expect(holdOf('no', 'Push the `v0.25.0` tag?')).toEqual({ step: 'push', how: 'declined' });
  });

  test.each([
    ['', 'no question before it'],
    ['The tag `pr-kit@0.6.1` exists locally.', 'a tag named in prose'],
    ['Merge #41?', 'a merge question'],
    [THREE, 'a question naming three versions'],
    ['Release `pr-kit@0.6.1`?', 'a release question naming one version'],
    ['Summary.\nPush the `pr-kit@0.6.1` tag?', 'a tag question not alone in its paragraph'],
    ['Push `fix/x` to `origin`?', 'a branch push question'],
  ])('"push the tag" after %j grants nothing: %s', (before) => {
    expect(grantOf('push the tag', before)).toEqual(NO_GRANT);
    expect(grantOf('yes, push the tag', before)).toEqual(NO_GRANT);
    expect(holdOf('yes, push the tag', before)).toEqual({ step: 'push', how: 'mentioned' });
  });
});

describe('a request beside other work', () => {
  test.each<[string, ReturnType<typeof besideOf>]>([
    ['Ok, lets file that then we can merge 358', ['merge']],
    ['merge 316 then start on cpl-12', ['merge']],
    ['Ok, lets file the bead then ship', ['push', 'pr']],
    ['lets file it and then release', ['release']],
    ['Ok, lets ship it and start layer 2', ['push', 'pr']],
    ["Can you explain Alice's suggestion to add the note and then ship it", ['push', 'pr']],
    ['we can fix it next week then merge 5', ['merge']],
    ['push it and fix the docs then merge 5', ['push', 'merge']],
    ['merge 5 then fix the docs and push it', ['push', 'merge']],
  ])('%s names %j, and grants nothing', (text, steps) => {
    expect(besideOf(text)).toEqual(steps);
    expect(grantOf(text)).toEqual(NO_GRANT);
  });

  test.each([
    ['a request as a whole', 'merge 358'],
    ['two requests', 'push it then merge it'],
    ['a step only named', 'anything else before we merge?'],
    ['a step only named', 'lets talk about merging then look at the docs'],
    ['a hold', "lets file that then merge 358, but don't push"],
    ['a hold', 'lets file that. wait, then merge 358'],
    ['a standing ask', 'lets file that then merge it when its ready'],
    ['a standing ask', 'lets file that then release when the release PR is ready'],
    ['a commit alone', 'lets fix the wording and commit'],
    ['a request after a sentence end', 'that looks wrong. merge 358'],
    ['a message too long to be a request', `lets file ${'that '.repeat(60)}then merge 358`],
    ['nothing to read', 'thanks and goodbye'],
  ])('%s is none: %s', (_, text) => {
    expect(besideOf(text)).toEqual([]);
  });

  test('reads the request with the previous answer, as a request alone is read', () => {
    expect(besideOf('lets file that then merge it', 'Checks pass.\n\nMerge #53?')).toEqual([
      'merge',
    ]);
  });
});

describe('holds', () => {
  test.each<[string, string, ReturnType<typeof holdOf>]>([
    ["don't push yet", '', { step: 'push', how: 'declined' }],
    ['hold off on the merge', '', { step: 'merge', how: 'declined' }],
    ["don't merge or release", '', { step: 'merge', how: 'declined' }],
    ['not yet', 'Merge #5?', { step: 'merge', how: 'declined' }],
    ['no', 'Push `feat/x` to `origin` and open a pull request?', { step: 'push', how: 'declined' }],
    ['not yet', 'Tests pass.', null],
    ['not yet', 'Should I merge #41?', { step: 'merge', how: 'declined' }],
    ['nope', 'Want me to push?', { step: 'push', how: 'declined' }],
    ['no worries, rename the helper', 'Merge #316?', null],
    ['wait here', 'Push `fix/x` to `origin`?', { step: 'push', how: 'declined' }],
    ['wait a sec', 'Should I merge #41?', { step: 'merge', how: 'declined' }],
    [
      'not yet, fix the release notes',
      'Push `fix/x` to `origin`?',
      { step: 'push', how: 'declined' },
    ],
    ["don't reply yet", '', { step: 'comment', how: 'declined' }],
    ['while we wait on that, plan the next bit', 'Merge #5?', null],
    ['anything else before we ship?', '', { step: 'push', how: 'mentioned' }],
    ['file the bead then ship', '', { step: 'push', how: 'mentioned' }],
    ['what did the merge change?', '', { step: 'merge', how: 'mentioned' }],
    ['fix the test', '', null],
    ['ship it', '', null],
  ])('%s ‹after› %s', (text, before, hold) => {
    expect(holdOf(text, before)).toEqual(hold);
  });

  test.each<[string, boolean, boolean]>([
    ['not yet', true, true],
    ["don't push", true, false],
    ["don't merge it yet", true, true],
    ['hold the release', true, true],
    ['anything else before we merge?', true, true],
    ['anything else before we ship?', true, false],
    ['merge it', false, false],
    ['fix the test', false, false],
    ['nvm', true, true],
    ['scratch that', true, true],
    ['abort', true, true],
    ['stop the epic', true, true],
    ['wait here', true, true],
    ['fix the test. Stop.', true, true],
    ['no problem, also fix the lint', false, false],
    // Read generously: each costs a question, where a missed decline costs a push.
    ['Use Node 20. nvm use 20.', true, true],
    ['Abort handling is fixed. What next?', true, true],
    ["don't", true, true],
    ["please don't", true, true],
    ['wait a sec', true, true],
    ['stop please', true, true],
    ['sorry, wait', true, true],
    ['actually, please stop', true, true],
    ['stop working on this', true, true],
    ['cancel please', true, true],
    ['halt', true, true],
    ['ok,wait', true, true],
    ['I agree, but wait a minute', true, true],
    ['looks fine but wait', true, true],
    ['No. Fix the push test first', true, true],
    // Mid-sentence, a hold word takes nothing back: 161 of 7,422 real messages hold one.
    ["I don't think you are looking at the right tab", false, false],
    ["It's fine, just continue, I'll rotate later", false, false],
    ["don't forget the tests", false, false],
    ["don't worry about the lint", false, false],
    ['no rush, also fix the lint', false, false],
    ['Does it wait? yes, it does', false, false],
    ['cancel that', true, true],
    ['hold off for a bit', true, true],
    ['nothing else for now', false, false],
    ['stop-gap fix for the parser', false, false],
    ['wait, rename the helper first', true, true],
    ['While we wait on that lets plan out our next bit of work', false, false],
  ])('%s: drops %s, ends a standing merge %s', (text, drops, ends) => {
    expect(dropsGrant(text)).toBe(drops);
    expect(endsReady(text)).toBe(ends);
  });

  test('names the steps a message mentions', () => {
    expect(stepsNamed('ship it, then merge and publish')).toEqual(['push', 'merge', 'release']);
    expect(stepsNamed('open a draft PR and get it approved')).toEqual(['pr', 'approve']);
    expect(stepsNamed('the PR looks fine')).toEqual([]);
  });
});

const command = (args: string) => ({ name: 'pr-kit:do-epic', args });

describe('an epic job', () => {
  test.each([
    ['cpl-12', 'cpl-12'],
    ['CPL-12 as drafts', 'CPL-12'],
    ['#cpl-x1y2.3', 'cpl-x1y2.3'],
  ])('the typed command with %j starts one', (args, epic) => {
    expect(mandateAfter(null, command(args), true)).toEqual({ epic });
  });
  test.each(['', 'the parser', 'after lunch'])('%j names no epic and starts none', (args) => {
    expect(mandateAfter({ epic: 'cpl-12' }, command(args), true)).toBeNull();
  });
  test('another command or a message starting a turn ends it; a queued one does not', () => {
    const job = { epic: 'cpl-12' };
    expect(mandateAfter(job, undefined, true)).toBeNull();
    expect(mandateAfter(job, { name: 'review-cycle:review', args: '' }, true)).toBeNull();
    expect(mandateAfter(job, undefined, false)).toEqual(job);
  });
});
