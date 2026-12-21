// The ledger only cuts re-litigation if the skill reads it into every brief
// and records to it at the end; nothing but these anchors notices either step
// going missing.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';

import { expectAnchors, phase, REPO_ROOT, skillText } from './agents';

test('the first review tests the guard and follows its consumers', () => {
  const fanOut = phase(skillText('review-cycle', 'review'), 3, 'review').join('\n');
  expectAnchors(fanOut, 'Phase 3', [
    [
      "**In iteration 1, `code-reviewer` and Codex both get this question first, then their own:** what single assumption makes this change safe, and which test fails when you break the guard that enforces it in your copy? Name a test that passed before the break, with the assertion that failed; an error that stops it from running proves nothing. When no test fails, or nothing guards the assumption, report that as a finding. Then check the consumers a text search misses (schemas and columns, wire formats, the pinned library's source) and name the ones you checked.",
      'shared question',
    ],
    [
      'omit it (and the `Settle this first...` sentence, when that leaves the leg no question)',
      'the shared question survives an omitted one',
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
  expect(text).toContain('(code, then a check, then a line in the project');
  expectAnchors(phase(text, 9, 'review').join('\n'), 'propose', [
    [
      "and ask which to make. Before proposing a check, draft it in a scratch directory (Phase 3's before the sweep; after it, a new one, swept again). Run it on a copy that holds the defect, which is the current tree when it was never fixed, and on one where it is fixed. Quote the command, the line that names the defect, and both exit statuses, nonzero then 0: a check that never started also exits nonzero. When no copy with the defect can be made, propose the code or the line instead. Never add any of these to the project without the user's yes; under a job (Phase 1), report them instead.",
      'a proposed check is proven, and nothing is added unasked',
    ],
  ]);
});

test('a guard broken on purpose does not lower the grade of a leg', () => {
  const grading = readFileSync(
    path.join(REPO_ROOT, 'plugins/review-cycle/reference/grading.md'),
    'utf8',
  );
  expectAnchors(grading, 'grading', [
    [
      'A test whose assertion fails on a guard the leg broke on purpose, after passing unbroken, is a verification that succeeded, on every receipt below; one an error kept from running failed.',
      'broken on purpose is a success',
    ],
    [
      'every verification that `exited` (aside from a guard broken on purpose: the same test `succeeded` earlier in the log, alone or within a longer command, neither `masked` nor `guessed`, and the verdict says which guard it broke and that an assertion failed)',
      'Codex too',
    ],
  ]);
});
