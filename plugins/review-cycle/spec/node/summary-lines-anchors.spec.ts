// The round summary says when the loop is making its own work, what each
// round cost, and hands the user a block for the pull request; only the
// skill's wording carries any of it.

import { expect, test } from 'vitest';

import { cycleOf } from '../../hooks/review/cycles';
import { findingsOf } from '../../hooks/review/findings';
import { phase, skillText } from './agents';

function section(n: number): string {
  return phase(skillText('review-cycle', 'review'), n, 'review').join('\n');
}

test("the review skill counts the findings this cycle's fixes caused", () => {
  const six = section(6);
  expect(six).toContain(
    "**Count the findings this cycle's fixes caused, before Phase 5 applies any.**",
  );
  expect(six).toContain(
    "pass every finding the iteration's legs reported to `mcp__review-cycle__status` as `findings`",
  );
  expect(six).toContain('Record `iteration N: <ownWork.counted>`.');
  // One counting rule, stated here: the gate notes a later round when one went
  // uncounted, a clean round and a confirmation pass included.
  expect(six).toContain(
    "From iteration 2, as each round's legs report, pass every finding the iteration's legs reported",
  );
  expect(six).toContain('as `findings` (`[]` when none)');
  expect(six).toContain(
    '`confirmation: true`, which never holds, for a confirmation pass or any pass after the loop (Phases 8, 10, 11).',
  );
  const text = skillText('review-cycle', 'review');
  expect(text.slice(text.indexOf('### Phase 10'))).toContain(
    "outside Phase 5's ceiling rule, counted per Phase 6,",
  );
  expect(text).not.toContain("Phase 6's own-work count");
  expect(text.slice(text.indexOf('### Phase 11'))).toContain(
    "on the follow-up's delta (Phase 6 counts it)",
  );
  expect(six).toContain(
    'When `ownWork.hold` is true, the loop is generating its own work: hold every finding as at the ceiling, one showing a fix is wrong included, so Phase 10 makes the structural fix instead of more patches.',
  );
  // Without the tool, the rule still holds by hand.
  expect(six).toContain(
    "count the same way by hand against `git diff <iteration 1's spawnTree> <spawnTree>`, and treat a non-confirmation iteration where most came from the fixes as `ownWork.hold`.",
  );
  expect(six).not.toContain('The count changes nothing in the loop');
  expect(six).not.toContain('is still fixed');
  expect(phase(skillText('review-cycle', 'review'), 5, 'Apply').join('\n')).toContain(
    'or one whose status `ownWork.hold` is true (count it first, as Phase 6 says), apply no fix:',
  );
  expect(six).not.toContain('stop before the next fan-out and ask');
  expect(section(3)).toContain("keep every iteration's");
  expect(section(9)).toContain(
    "Convergence: iteration 1 only | <iteration N: X of Y from this cycle's fixes",
  );
  expect(section(9)).toContain(
    'Iterations: N (converged | ceiling of <max> reached, N findings held | generating its own work, N findings held |',
  );
  // The summary tool asks a held cycle for this line (cycles.ts missingFields).
  expect(section(9)).toContain(
    'Premise: <only after a held round: the assumption the held fixes shared — the run that tested it',
  );
  expect(section(10)).toContain(
    'First write down the premise the held fixes shared and run what tests it',
  );
});

test('the review skill leaves the cost to the summary tool, but for reading Codex logs', () => {
  // The summary tool counts spend from these reads (cycles.ts measuredOf), so
  // a Codex log left unread is a Codex leg left out of the cost.
  expect(section(6)).toContain(
    "**Read every Codex leg's log with `mcp__review-cycle__codex_log` once it finishes**: the summary tool writes the `Cost:` line itself",
  );
  expect(section(9)).not.toMatch(/^Cost:/m);
});

test('the summary block goes to the summary tool, and the reply ends with the decision', () => {
  const nine = section(9);
  expect(nine).toContain(
    'after any Phase 10 commit, pass this summary as `text` to `mcp__review-cycle__summary`',
  );
  expect(nine).toContain('every field by its name below and in this order');
  expect(nine).toContain('the transcript folds its result, so your reply stays on screen');
  expect(nine).toContain(
    'When that tool does not exist, print it in your final message as a `text` block instead',
  );
  expect(nine).toContain('Prose may explain it, but never replaces it');
  expect(nine).toContain(
    'your reply ends with the final state and what the user must read or answer',
  );
  expect(nine).toContain('follow the summary in your reply, just before the questions ending it');
});

test('each fixed and deferred finding names its leg, side and iteration, for the rollup', () => {
  const nine = section(9);
  expect(nine).toContain('List each fixed and deferred finding as its own bullet');
  expect(nine).toContain(
    "the side of Phase 6's bar it falls on (`above` or `below`, whatever the iteration) and the iteration that raised it",
  );
});

// findings.ts reads the Issue line and the bullets' places; tm's log is permanent.
test('the summary names its Issue, and a finding about a secret names only the place', () => {
  const nine = section(9);
  expect(nine).toMatch(/^Issue: <the tracker key this work is for> \| none$/m);
  expect(nine).toContain('For a finding about a secret, name the place and never the secret');
});

// The template's own lines, filled in, are what the summary tool's parser reads.
test('the summary template, filled in, reads back through cycleOf', () => {
  const block = /```text\n(Review cycle complete\.[\s\S]*?)```/.exec(section(9))?.[1];
  if (block === undefined) throw new Error('Phase 9 template block not found');
  const filled = block
    .replace(/^Iterations: .*$/m, 'Iterations: 2 (converged)')
    .replace(/^Convergence: .*$/m, "Convergence: iteration 2: 1 of 2 from this cycle's fixes")
    .replaceAll(/^(Findings fixed inline|Findings deferred): \w$/gm, '$1: 1')
    .replaceAll('(source, above | below, iteration N)', '(codex, below, iteration 2)')
    .replaceAll('  - ...\n', '');
  const c = cycleOf(filled, 'd', null);
  expect(c).toMatchObject({ iterations: 2, exit: 'converged', later: 2, selfCaused: 1 });
  expect([c.fixedCount, c.deferredCount]).toEqual([1, 1]);
  expect(c.fixed).toEqual([{ legs: ['codex'], side: 'below', iteration: 2 }]);
  expect(c.deferred).toEqual([{ legs: ['codex'], side: 'below', iteration: 2 }]);
  const { found, unread } = findingsOf(filled.replaceAll('file:line', 'a.ts:3'), []);
  expect(unread).toBe(0);
  expect(found).toMatchObject([
    { text: 'issue', path: 'a.ts', lines: { first: 3 }, reviewers: ['codex'], state: 'fixed' },
  ]);
});

test('the summary is followed by a paste-ready block, never filed in a tracker', () => {
  const nine = section(9);
  expect(nine).toContain('with a paste-ready markdown block');
  expect(nine).toContain('`## Known issues`');
  expect(nine).toContain('`### Open questions`');
  expect(nine).toContain('leaves out findings still held at the ceiling');
  expect(nine).toContain('Never file it in a tracker');
  expect(nine).toContain('with any held findings the user chose in Phase 10 to defer added first');
});
