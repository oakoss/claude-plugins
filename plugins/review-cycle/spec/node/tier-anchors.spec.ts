// Both review skills take the tier from the tier tool and may only raise it:
// a skill that derived the tier itself again, or lowered full to light, would
// review code with too few legs.

import { expect, test } from 'vitest';

import { phase, skillText } from './agents';

test('the review cycle takes its tier from the tool, and only raises it', () => {
  const text = skillText('review-cycle', 'review');
  const one = phase(text, 1, 'Preflight').join('\n');
  expect(one).toContain('**Take the tier from the `mcp__review-cycle__tier` tool**');
  expect(one).toContain('A `tier` of null, or no tool, means **full**.');
  expect(one).toContain('never lower full to light.');
  expect(one).not.toContain('~25 changed lines');
  expect(text).toContain('review `git diff <ref>...HEAD`, not the uncovered paths.');
  expect(one).toContain(
    'With a base, reviewers diff from `git merge-base <ref> HEAD`, not `<reviewBase>`.',
  );
  expect(text).toContain('- **A full review** — `full review`, `review it fully` → the full tier');
  expect(text).toContain("Tier: light | full (<the tool's reason, or why you raised it>)");
});

test('review-pr takes its tier from the tool on the pull request worktree', () => {
  const text = skillText('review-cycle', 'review-pr');
  expect(text).toContain(
    '**Take the tier** from `mcp__review-cycle__tier` with `dir: "<WT>"` and `base: "<REMOTE>/<baseRefName>"`',
  );
  expect(text).toContain('A `tier` of null, or no tool, means **full**.');
  expect(text).toContain('never lower full to light.');
  expect(text).not.toContain('~25 changed lines');
});
