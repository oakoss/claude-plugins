import { describe, expect, test } from 'vitest';

import { findingsOf, issueOf, recordOf } from '../../hooks/review/findings';
import type { NewEntry } from '../../hooks/review/ledger/ledger';

const block = (fixed: string[], deferred: string[] = []) =>
  [
    'Tier: light',
    'Findings fixed inline: 1',
    ...fixed,
    '',
    'Findings deferred: 1',
    ...deferred,
    '',
    'Structural suggestions (report-only):',
    '  - b.ts:9 — split it (codex, above, iteration 1)',
  ].join('\n');
const entry = (over: Partial<NewEntry> = {}): NewEntry => ({
  path: 'a.ts',
  line: 3,
  kind: 'rebutted',
  finding: 'it leaks',
  reason: 'measured: it does not',
  source: 'codex',
  ...over,
});
const only = (text: string, recorded: NewEntry[] = []) => findingsOf(text, recorded).found;

describe('findingsOf', () => {
  test('a fixed bullet gives its text, place and reviewers', () => {
    expect(
      only(
        block([
          '  - src/a.ts:12-14 — drops (half) a line (codex, code-reviewer, above, iteration 2)',
        ]),
      ),
    ).toEqual([
      {
        text: 'drops (half) a line',
        path: 'src/a.ts',
        lines: { first: 12, last: 14 },
        reviewers: ['codex', 'code-reviewer'],
        state: 'fixed',
      },
    ]);
  });
  test.each([
    ['  - `a.ts:7` — x (codex, above)', { path: 'a.ts', lines: { first: 7, last: 7 } }],
    ['- README.md - x (someone, below)', { path: 'README.md', lines: null, reviewers: [] }],
    ['  - a.ts:9-2 — x (codex, above)', { lines: { first: 9, last: 9 } }],
  ])('%j is read', (line, expected) => {
    expect(only(block([line]))).toMatchObject([expected]);
  });
  test.each([
    '  - the whole design — x (codex, above, iteration 1)',
    '  - a.ts:1 — no source',
    '  - a.ts:1 —  (codex, above)',
    '  - a.ts:1 — \u{85} (codex, above)',
    '  - a.ts:1 — \u{D83D} (codex, above)',
    '  - a.ts:1, b.ts:2 — x (codex, above)',
    '  - /repo/a.ts:3 — x (codex, above)',
    '  - ../a.ts:3 — x (codex, above)',
    '  - src//a.ts — x (codex, above)',
    String.raw`  - a\b.ts — x (codex, above)`,
    `  - ${'a'.repeat(257)} — x (codex, above)`,
    `  - a.ts:1 — ${'x'.repeat(4001)} (codex, above)`,
  ])('%j is left out and counted, and takes no other with it', (line) => {
    const { found, unread } = findingsOf(block([line, '  - b.ts:2 — y (codex, above)']), []);
    expect([found.map((f) => f.text), unread]).toEqual([['y'], 1]);
  });
  test('a line that is no finding is not counted', () => {
    expect(findingsOf(block(['  - none', '  - ...']), [])).toEqual({ found: [], unread: 0 });
  });
  test.each([
    ['./a.ts:3', 'a.ts', { first: 3, last: 3 }],
    ['src/', 'src', null],
    ['a.ts:4294967296', 'a.ts', null],
  ])('%j is sent as tm spells it', (place, path, lines) => {
    expect(only(block([`  - ${place} — x (codex, above)`]))).toMatchObject([{ path, lines }]);
  });
  test.each(['codex, ', 'Codex and test-analyzer', 'review-cycle:silent-failure, someone'])(
    'the reviewers of %j are named alike from a bullet and from the ledger',
    (source) => {
      const [bullet] = only(block([`  - a.ts:1 — x (${source}, above)`]));
      const [recorded] = only(block([]), [entry({ source })]);
      expect(recorded?.reviewers).toEqual(bullet?.reviewers);
      expect(recorded?.reviewers).not.toHaveLength(0);
    },
  );
  test('a finding recorded again is sent with its last answer, a deferral with none', () => {
    const asked = entry({ kind: 'question' });
    expect(only(block([]), [asked, entry()])).toMatchObject([{ state: 'rebutted' }]);
    expect(only(block([]), [asked, entry({ kind: 'deferred' })])).toEqual([]);
  });
  test.each([
    ['below the bar', { state: 'accepted', reason: 'below the bar' }],
    ['held at the ceiling', { state: 'open' }],
  ])('a deferred finding with the reason %j', (reason, expected) => {
    const [f] = only(block([], ['  - a.ts:1 — x (codex, below)', `    reason: ${reason}`]));
    expect(f).toMatchObject(expected);
    expect(f?.reason).toBe('reason' in expected ? expected.reason : undefined);
  });
  test('a deferred finding with no reason is open, and takes no other one’s', () => {
    const found = only(
      block([], ['  - a.ts:1 — x (codex)', '  - a.ts:2 — y (codex)', '    reason: rare']),
    );
    expect(found.map((f) => [f.text, f.state])).toEqual([
      ['x', 'open'],
      ['y', 'accepted'],
    ]);
  });
  test('ledger entries keep their answer, but a deferred one is the summary’s to tell', () => {
    const found = only(block([]), [
      entry(),
      entry({ kind: 'left-alone', finding: 'slow', source: 'review-cycle:codex, cleanup' }),
      entry({ kind: 'question', finding: 'does it?', line: null }),
      entry({ kind: 'deferred', finding: 'later' }),
    ]);
    expect(found.map((f) => [f.text, f.state, f.reason, f.lines?.first, f.reviewers])).toEqual([
      ['it leaks', 'rebutted', 'measured: it does not', 3, ['codex']],
      ['slow', 'accepted', 'measured: it does not', 3, ['codex', 'cleanup']],
      ['does it?', 'open', undefined, undefined, ['codex']],
    ]);
  });
  test('one finding told twice at a path is sent once, as it was told first', () => {
    const found = only(
      block(['  - a.ts:1 — it  leaks (codex)'], ['  - a.ts:5 — it leaks (codex)']),
      [entry(), entry({ path: 'b.ts' })],
    );
    expect(found.map((f) => [f.path, f.state])).toEqual([
      ['a.ts', 'fixed'],
      ['b.ts', 'rebutted'],
    ]);
  });
});

test.each([
  ['Issue: CPL-680', 'CPL-680'],
  ['Issue: CPL-680 (tm)', 'CPL-680'],
  ['Issue: none', null],
  ['Issue: none (follows CPL-680)', null],
  ['Issue: cpl-epc9', null],
  ['Tier: light', null],
])('%j names the Issue %j', (text, expected) => {
  expect(issueOf(`x\n${text}\ny`)).toBe(expected);
});

test('the record is a review line, then a line for each finding with only what its state takes', () => {
  const found = only(block(['  - a.ts — x (someone, above)']), [entry()]);
  const read = (issue: string | null, commit: string | null) =>
    recordOf({ id: 'r1', at: '2026-12-24T10:00:00.000Z', commit, issue }, found)
      .trimEnd()
      .split('\n')
      .map((l) => JSON.parse(l));
  expect(read('CPL-1', 'abc')).toEqual([
    { _type: 'review', id: 'r1', at: '2026-12-24T10:00:00.000Z', commit: 'abc', issue: 'CPL-1' },
    { _type: 'finding', text: 'x', places: [{ path: 'a.ts' }], state: 'fixed' },
    {
      _type: 'finding',
      text: 'it leaks',
      places: [{ path: 'a.ts', lines: { first: 3, last: 3 } }],
      reviewers: ['codex'],
      state: 'rebutted',
      reason: 'measured: it does not',
    },
  ]);
  expect(read(null, null)[0]).toEqual({
    _type: 'review',
    id: 'r1',
    at: '2026-12-24T10:00:00.000Z',
  });
});
