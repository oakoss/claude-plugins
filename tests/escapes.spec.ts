import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { escapesOf, findingsOf, openingOf, ratesOf } from '../scripts/escapes/count.mjs';

// The last 30 merged pull requests by merge time, as
// `node scripts/escapes.mjs --until <n> --save` read them: up to #437, reviewed at
// each commit, and up to #473, reviewed at each push (review-cycle 0.46.0).
const recorded = (name: string) => {
  const pulls = JSON.parse(
    readFileSync(join(import.meta.dirname, 'fixtures', `escapes-${name}.json`), 'utf8'),
  );
  const { rows: _rows, ...rates } = ratesOf(pulls);
  return rates;
};

test('counts both recorded windows as measured', () => {
  expect(recorded('before')).toEqual({
    pulls: 25,
    left: 5,
    later: 9,
    noted: 10,
    blocking: 2,
    findings: 9,
    answered: 9,
    answeredLater: 0,
    escapes: 2,
    failing: 3,
    human: 0,
    reverts: 0,
  });
  expect(recorded('after')).toEqual({
    pulls: 28,
    left: 2,
    later: 12,
    noted: 15,
    blocking: 2,
    findings: 23,
    answered: 16,
    answeredLater: 3,
    escapes: 9,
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
const thread = (reviewId: string, body = 'A suggestion.') => ({
  comments: {
    nodes: [
      {
        author: { __typename: 'Bot', login: 'pullfrog' },
        createdAt: '2026-12-01T01:00:00Z',
        body,
        pullRequestReview: { id: reviewId },
      },
    ],
  },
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
          review('> <a href="s"><picture><img alt="✅"></picture></a> No new issues found.'),
          review(
            '> <picture><img alt="✅" src="clean.png"></picture> No new issues found.\n\n<picture><img alt="Pullfrog"></picture>',
          ),
          review(
            '> ℹ️ No blocking issues.\n\n### Non-blocking\n\n- **A gap.** x\n- **Another.** y',
          ),
        ],
      },
    });
    expect(escapesOf(noted).notes).toEqual([
      {
        opening: 'ℹ️ No blocking issues.',
        blocking: 0,
        findings: 2,
        answered: false,
        answeredLater: false,
      },
    ]);
  });
  test('a badge is read as its emoji, so a warning one is a note that opens on words', () => {
    const badge = '<picture><img alt="⚠️" src="warn.png"></picture>';
    const warned = pr({ reviews: { nodes: [review(`> ${badge} No new issues found.`)] } });
    expect(escapesOf(warned).notes.map((n) => n.opening)).toEqual(['⚠️ No new issues found.']);
    const linked = pr({ reviews: { nodes: [review(`> <a href="s">${badge}</a> Two findings.`)] } });
    expect(escapesOf(linked).notes.map((n) => n.opening)).toEqual(['⚠️ Two findings.']);
    const open = [
      '> ✅ No new issues found, 3 threads open',
      '> ✅\nNo new issues found.',
      '> <picture><img data-alt="✅" alt="⚠️"></picture> No new issues found.',
    ];
    for (const body of open) {
      expect(escapesOf(pr({ reviews: { nodes: [review(body)] } })).notes, body).toHaveLength(1);
    }
  });
  test('a note with no bullets counts its own inline comments, or once as prose', () => {
    const prose = pr({ reviews: { nodes: [review('> ℹ️ One rough edge.')] } });
    expect(escapesOf(prose).notes[0]).toMatchObject({ blocking: 0, findings: 1 });
    const inline = pr({
      reviews: { nodes: [{ ...review('> ℹ️ Two suggestions inline.'), id: 'R1' }] },
      reviewThreads: { nodes: [thread('R1'), thread('R1'), thread('R2')] },
    });
    expect(escapesOf(inline).notes[0]).toMatchObject({ blocking: 0, findings: 2 });
  });
  test('a blocking review counts each P0 or P1 badge, in its body or its inline comments', () => {
    const p1 = '<img alt="P1" src="https://pullfrog.com/badges/p1.svg">';
    const blocked = {
      ...review(`> [!IMPORTANT]\n> A gap.\n\n### ${p1} One\n\n### Non-blocking\n\n- **A nit.** x`),
      id: 'R1',
    };
    const withThreads = pr({
      reviews: { nodes: [blocked] },
      reviewThreads: { nodes: [thread('R1', `${p1} Two`), thread('R2', `${p1} Two`)] },
    });
    expect(escapesOf(withThreads).notes[0]).toMatchObject({ blocking: 2, findings: 1 });
    const unbadged = pr({ reviews: { nodes: [review('> [!CAUTION]\n> CI fails at install.')] } });
    expect(escapesOf(unbadged).notes[0]).toMatchObject({ blocking: 1, findings: 0 });
    const repeated = pr({
      reviews: { nodes: [review('> [!CAUTION]\n> A gap.'), review('> [!CAUTION]\n> A gap.')] },
    });
    expect(escapesOf(repeated).blocking).toBe(1);
    expect(ratesOf([repeated]).blocking).toBe(1);
    const quoted = pr({
      reviews: { nodes: [review('> ℹ️ One rough edge.\n>\n> [!IMPORTANT]\n> quoted')] },
    });
    expect(escapesOf(quoted).notes[0]).toMatchObject({ blocking: 0, findings: 1 });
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
  expect(findingsOf('### Blocking\n\n- **A defect.** x')).toEqual([]);
});
