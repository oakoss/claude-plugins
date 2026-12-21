// The ledger only cuts re-litigation if the skill reads it into every brief
// and records to it at the end; nothing but these anchors notices either step
// going missing.

import { expect, test } from 'vitest';

import { expectAnchors, skillText } from '../../../../tests/skills';

test('the first review tests the guard and follows its consumers', () => {
  const text = skillText('review-cycle', 'review');
  const fanOut = text.split('### Phase 3: Fan-out (parallel)')[1]?.split('### Phase 4:')[0] ?? '';
  expectAnchors(fanOut, 'Phase 3', [
    [
      '**In iteration 1, `code-reviewer` and Codex both get this question first, then their own:**',
      'shared first pass',
    ],
    [
      'what single assumption makes this change safe, and which test fails when you break the guard that enforces it in your copy? Name that test, or say that none failed or that nothing guards it.',
      'guard mutation',
    ],
    [
      "Then check the consumers a text search misses: schemas and columns, wire formats, the pinned library's source.",
      'uncovered consumers',
    ],
  ]);
});

test('every brief carries the ledger, and changed code reopens an entry', () => {
  const text = skillText('review-cycle', 'review');
  expect(text).toContain('**Every brief carries what earlier cycles settled.**');
  expect(text).toContain('call the `mcp__review-cycle__ledger` tool with the changed-file list');
  // A busy file holds dozens of entries; the read is capped, so the skill narrows it.
  expect(text).toContain('as `query`, a few words naming what the change touches');
  expect(text).toContain(
    'First read on, passing each `next` as `offset`, until you have every reopened entry.',
  );
  expect(text).toContain(
    'if `matched` is 0, read again, once, without `query` starting at offset `reopened`, whether or not a `next` was given',
  );
  expect(text).toContain(
    'Either way, keep reading on only while the entries still bear on the change.',
  );
  expect(text).toContain('Append the entries that bear on this change');
  expect(text).toContain('a `settled in earlier cycles` block to every leg');
  expect(text).toContain('the test, type and spec legs as much as code-reviewer and Codex');
  expect(text).toContain('each entry by its substance');
  expect(text).toContain('never by id alone, since a leg cannot look an id up');
  expect(text).toContain('each listed as reopened so the legs judge it afresh');
  expect(text).toContain(
    'a `changed` entry whose `git diff <blob> <current>` touches the code it cites',
  );
  expect(text).toContain(
    'an entry whose `changed` is null, since nothing checked it; and a `stale` one',
  );
  expect(text).toContain(
    "**The maintainability spawn also carries Phase 3's `settled in earlier cycles` block**",
  );
  expect(text).toContain('or answers with an error rather than JSON, write `Ledger: unavailable');
});

test('Phase 9 records what the cycle settled and resolves what it fixed', () => {
  const text = skillText('review-cycle', 'review');
  expect(text).toContain('**Record the cycle in the ledger first**');
  // The record tool refuses a below-the-bar entry; the summary counts it instead.
  expect(text).toContain('Pass as `entries` every finding deferred for any reason but the bar,');
  // The record tool keys on that label at the start of the reason.
  expect(text).toContain('Defer it with reason `below the bar`, and leave it');
  expect(text).toContain('4. **Resolve the fixed findings** the ledger holds:');
  expect(text).toContain('`mcp__review-cycle__ledger_record`');
  expect(text).toContain('Pass as `resolve` the ids of carried entries this cycle fixed');
  expect(text).toContain('A fixed finding is never recorded');
  expect(text).toContain(
    'Pass as `keep` the ids of every other carried entry that was not reopened',
  );
  expect(text).toContain('A reopened entry the legs settled again goes in `entries`');
  expect(text).toContain('Ledger: carried N from earlier cycles');
  expect(text).toContain('K kept, R resolved[, G gone][, E evicted][, D dropped unreadable]');
});

test('a recurring class is proposed as a project rule, never written unasked', () => {
  const text = skillText('review-cycle', 'review');
  expect(text).toContain('and a `class` when it instances a general rule');
  expect(text).toContain('in the words of a class Phase 3 kept when one fits');
  expect(text).toContain("and keep the first read's `classes`; Phase 9 needs them.");
  expect(text).toContain('When the answer lists `propose`, a finding keeps recurring');
  const summary = text.split('### Phase 9: Final summary')[1]?.split('### Phase 10:')[0] ?? '';
  expectAnchors(summary, 'propose', [
    [
      'Before proposing a check, run it against a copy of the historical bad state and quote the command and nonzero exit status that show it caught the defect.',
      'historical failure',
    ],
  ]);
  expect(text).toContain('(code, then a check, then a line in the project');
  expect(text).toContain(
    "Never write one without the user's yes; under a job (Phase 1), report them instead.",
  );
});
