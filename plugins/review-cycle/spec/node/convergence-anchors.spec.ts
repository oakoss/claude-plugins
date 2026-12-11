// A review converges in fewer rounds when legs name a finding's cause, keep
// the base's defects out of the fix loop, finish inside a budget, and the
// ceiling offers a smaller design; only this wording asks for any of it.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';

import { AGENTS_DIR, skillText } from './agents';

test('every brief asks for the cause, a pre-existing tag and a budget', () => {
  const text = skillText('review-cycle', 'review');
  expect(text).toContain("**Every brief, Codex's included, also asks for three things.**");
  expect(text).toContain('report the cause and the change that removes it, not only each instance');
  expect(text).toContain('Tag a finding `pre-existing` when it reproduces on the base');
  expect(text).toContain('Report within 10 minutes: settle the question first');
});

test('review-pr briefs ask for the same three things', () => {
  const text = skillText('review-cycle', 'review-pr');
  expect(text).toContain("Every brief, Codex's included, also asks for three things:");
  expect(text).toContain('tag a finding `pre-existing` when it reproduces on the base');
  expect(text).toContain('report within 10 minutes, the most severe findings first');
  expect(text).toContain(
    "A `pre-existing` tag survives too: such a finding is reported, and posted, apart from the pull request's own findings",
  );
  expect(text).toContain('does not count toward the verdict.');
  expect(text).toContain('Pre-existing (predates this PR, not counted): <items | none>');
  expect(text).toContain(
    "<N> counts only the PR's own findings: a report whose only findings are pre-existing reads clean under full coverage)",
  );
  expect(text).toContain('pre-existing findings wherever they sit — goes in the review body');
});

test('the code reviewer reports a pre-existing issue instead of scoring it away', () => {
  const body = readFileSync(path.join(AGENTS_DIR, 'code-reviewer.md'), 'utf8');
  expect(body).not.toContain('false positive or pre-existing');
  expect(body).toContain('is scored on its own merits and reported tagged `pre-existing`');
});

test('a pre-existing finding is deferred to the ledger, not fixed', () => {
  const text = skillText('review-cycle', 'review');
  expect(text).toContain(
    "A finding tagged `pre-existing`, once you confirm it on the base, is not this change's: defer it",
  );
  expect(text).toContain(
    '<criterion from fix-vs-defer policy | below the bar | held at the ceiling | pre-existing>',
  );
});

test('fixes generating their own work get the structural fix in this branch, unasked', () => {
  const text = skillText('review-cycle', 'review');
  const ten = text.slice(text.indexOf('### Phase 10'));
  expect(ten).toContain(
    "Outside a job (Phase 1), held findings in an area an earlier iteration also fixed, or that `ownWork` attributed to this cycle's fixes, mean the fixes are generating their own work: neither patch them nor ask. First write down the premise the held fixes shared and run what tests it, since a structural fix built on the same untested premise draws the same findings; the summary's `Premise:` line names both, or `none shared` and why. Make the structural fix in this branch (a case table for the whole class, or one rule), asking the user first only when it changes behaviour they decided; once re-reviewed as below, commit it on its own, not as fixups. For the other findings held at the ceiling outside a job (Phase 1),",
  );
  expect(ten).toContain(
    "The structural fix, and held findings applied, get the re-review Phase 6 gives their class, outside Phase 5's ceiling rule, counted per Phase 6, and that pass's own findings follow Phase 8's rule: one more pass, then stop and list.",
  );
  expect(ten).toContain(
    'A gate refusal names the uncovered paths; rephrasing the command gains nothing.',
  );
});
