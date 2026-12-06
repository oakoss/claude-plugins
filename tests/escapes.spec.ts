import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { escapesOf, findingsOf, openingOf, ratesOf } from '../scripts/escapes/count.mjs';

// The last 30 merged pull requests up to #473 by merge time, as
// `node scripts/escapes.mjs --until 473 --save` read them (CPL-510's baseline).
const BASELINE = JSON.parse(
  readFileSync(join(import.meta.dirname, 'fixtures', 'escapes-baseline.json'), 'utf8'),
);

test('counts the recorded baseline as measured', () => {
  const { rows: _rows, ...rates } = ratesOf(BASELINE);
  expect(rates).toEqual({
    pulls: 28,
    left: 2,
    later: 12,
    noted: 15,
    findings: 24,
    answered: 17,
    answeredLater: 3,
    failing: 0,
    human: 0,
    reverts: 0,
  });
});

const pr = (over: object) => ({
  number: 1,
  title: 'fix: x',
  createdAt: '2026-12-01T00:00:00Z',
  mergedAt: '2026-12-01T05:00:00Z',
  headRefName: 'fix/x',
  author: { __typename: 'User', login: 'me' },
  commits: { nodes: [] },
  reviews: { nodes: [] },
  comments: { nodes: [] },
  ...over,
});
const commit = (date: string, contexts: object[] = []) => ({
  commit: {
    oid: date,
    committedDate: date,
    statusCheckRollup: { contexts: { nodes: contexts } },
  },
});
const review = (body: string, submittedAt = '2026-12-01T01:00:00Z') => ({
  author: { __typename: 'Bot', login: 'pullfrog' },
  state: 'APPROVED',
  submittedAt,
  body,
});

describe('the traps the baseline found', () => {
  test('a rebase that dated every commit after opening is no fix push', () => {
    const rebased = pr({
      commits: { nodes: [commit('2026-12-01T02:00:00Z'), commit('2026-12-01T02:00:01Z')] },
    });
    expect(escapesOf(rebased).later).toBe(0);
    const fixed = pr({
      commits: { nodes: [commit('2026-11-30T23:00:00Z'), commit('2026-12-01T02:00:00Z')] },
    });
    expect(escapesOf(fixed).later).toBe(1);
  });
  test('a check counts as failed only when no run of it passed, and a reviewer’s own check never', () => {
    const runs = [
      { name: 'CI Summary', conclusion: 'CANCELLED' },
      { name: 'CI Summary', conclusion: 'FAILURE' },
      { name: 'CI Summary', conclusion: 'SUCCESS' },
      { name: 'pullfrog-approval', conclusion: 'FAILURE' },
    ];
    expect(
      escapesOf(pr({ commits: { nodes: [commit('2026-11-30T00:00:00Z', runs)] } })).failing,
    ).toEqual([]);
    const failed = [{ name: 'Tests', conclusion: 'FAILURE' }];
    expect(
      escapesOf(pr({ commits: { nodes: [commit('2026-11-30T00:00:00Z', failed)] } })).failing,
    ).toEqual(['Tests']);
  });
  test('an approval can carry notes; a clean one carries none', () => {
    const noted = pr({
      reviews: {
        nodes: [
          review('> ✅ No new issues found.'),
          review(
            '> ℹ️ No blocking issues.\n\n### Non-blocking\n\n- **A gap.** x\n- **Another.** y',
          ),
        ],
      },
    });
    expect(escapesOf(noted).notes).toEqual([
      { opening: 'ℹ️ No blocking issues.', findings: 2, answered: false, answeredLater: false },
    ]);
  });
  test('a finding stated as prose counts once', () => {
    const prose = pr({
      reviews: { nodes: [review('> [!IMPORTANT]\n> Dropping the check grants a negated merge.')] },
    });
    expect(escapesOf(prose).notes[0]?.findings).toBe(1);
  });
  test('a non-bot reply answers notes, inline or not; an app’s comment does not', () => {
    const noted = review('> ℹ️ One note.');
    const me = { author: { __typename: 'User', login: 'me' }, createdAt: '2026-12-01T02:00:00Z' };
    expect(
      escapesOf(pr({ reviews: { nodes: [noted] }, comments: { nodes: [me] } })).notes[0]?.answered,
    ).toBe(true);
    const inline = pr({
      reviews: { nodes: [noted] },
      reviewThreads: { nodes: [{ comments: { nodes: [me] } }] },
    });
    expect(escapesOf(inline).notes[0]?.answered).toBe(true);
    // GraphQL names an app `oakoss`, not `oakoss[bot]`.
    const app = pr({
      reviews: { nodes: [noted] },
      comments: {
        nodes: [
          { author: { __typename: 'Bot', login: 'oakoss' }, createdAt: '2026-12-01T02:00:00Z' },
        ],
      },
    });
    expect(escapesOf(app).notes[0]?.answered).toBe(false);
  });
  test('an answer after the merge is told apart, so a past count stays as shipped', () => {
    const late = pr({
      reviews: { nodes: [review('> ℹ️ One note.')] },
      comments: {
        nodes: [{ author: { __typename: 'User', login: 'me' }, createdAt: '2026-12-02T00:00:00Z' }],
      },
    });
    expect(escapesOf(late).notes[0]).toMatchObject({ answered: false, answeredLater: true });
  });
});

test('openingOf and findingsOf read what the counts rest on', () => {
  expect(openingOf('<!-- marker -->\n> ✅ Clean.')).toBe('✅ Clean.');
  expect(findingsOf('### Reviewed changes\n\n- **A change.** x')).toEqual([]);
  expect(findingsOf('### Non-blocking\n\n- **A gap.** x')).toEqual(['A gap.']);
});
