// Both review skills take the tier from the tier tool and may only raise it:
// a skill that derived the tier itself again, or lowered full to light, would
// review code with too few legs.

import { expect, test } from 'vitest';

import { ALL_LEGS } from '../../hooks/review/reviewers';
import { phase, skillText } from './agents';

// Built from the tool's list, so a leg added there fails until the skills name it.
const ticked = ALL_LEGS.map((leg) => `\`${leg}\``);
const EVERY_LEG = `every leg: ${ticked.slice(0, -1).join(', ')} and ${ticked.at(-1)}.`;

test('the review cycle takes its tier from the tool, and only raises it', () => {
  const text = skillText('review-cycle', 'review');
  const one = phase(text, 1, 'Preflight').join('\n');
  expect(one).toContain('**Take the tier from the `mcp__review-cycle__tier` tool**');
  expect(one).toContain('Record its `tier`, `reason`, `lines` and `legs`.');
  expect(one).toContain(`A \`tier\` of null, or no tool, means **full** with ${EVERY_LEG}`);
  expect(one).toContain('never lower full to light.');
  expect(one).not.toContain('~25 changed lines');
  expect(text).toContain('review `git diff <ref>...HEAD`, not the uncovered paths.');
  expect(one).toContain(
    'With a base, reviewers diff from `git merge-base <ref> HEAD`, not `<reviewBase>`.',
  );
  expect(text).toContain('- **A full review** — `full review`, `review it fully` → the full tier');
  expect(text).toContain("Tier: light | full (<the tool's reason, or why you raised it>)");
});

test('the review cycle spawns the legs the tool names, adding but never dropping one', () => {
  const text = skillText('review-cycle', 'review');
  const three = phase(text, 3, 'Fan-out').join('\n');
  expect(three).toContain("spawn each leg the tier tool's `legs` names");
  expect(three).toContain(
    'You may add a leg the tool left out, saying why; never drop one it named.',
  );
  expect(three).not.toContain('if diff touches error-handling code');
  expect(phase(text, 7, 'Post-loop').join('\n')).toContain(
    "on the full tier, raised or not, when Phase 1's `legs` named it",
  );
  expect(phase(text, 1, 'Preflight').join('\n')).toContain(
    "`legs` are the full tier's whatever the tier read, so a review you raise spawns them as they stand.",
  );
});

test('review-pr spawns the legs the tool names on the full tier', () => {
  const text = skillText('review-cycle', 'review-pr');
  expect(text).toContain("Full tier spawns each leg the tier tool's `legs` names");
  expect(text).toContain(
    "Its `legs` are the full tier's whatever the tier read, so a review you raise spawns them as they stand.",
  );
  expect(text).toContain(`never drop one. A \`tier\` of null, or no tool, spawns ${EVERY_LEG}`);
  expect(text).not.toContain('if the diff touches error-handling code');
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
