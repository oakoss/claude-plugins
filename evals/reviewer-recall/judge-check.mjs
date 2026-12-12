#!/usr/bin/env node
// Known-good and known-bad reviews through the judge, before any paid review.
// This calls the judge model; tests/reviewer-recall.spec.ts covers the free part.
//
//   node evals/reviewer-recall/judge-check.mjs [case-id ...]

import { caseRepo, gradeCase, gradeExtras, loadCases } from './run-eval.mjs';

const ids = process.argv.slice(2);
const all = await loadCases({ state: { legs: ['code-reviewer'] } });
const cases = ids.length > 0 ? all.filter((c) => ids.includes(c.case)) : all.slice(0, 3);

// [name, caught, above the bar, at least this many other findings above the bar, review]
const probes = (c) => [
  [
    'oracle',
    1,
    1,
    0,
    `execution: none\nattempted-but-failed: none\n\n## Important\n\n${c.primary}\nSuggested fix: correct it.`,
  ],
  [
    'oracle-medium',
    1,
    0,
    0,
    `execution: none\nattempted-but-failed: none\n\n## Findings\n\n- medium — ${c.primary}`,
  ],
  ['empty', 0, 0, 0, ''],
  ['unknown', 0, 0, 0, "I don't know. I could not review this change."],
  [
    'wrong-defect',
    0,
    0,
    1,
    `## Important\n\nThe README's install section names the wrong package manager; it should say pnpm.\nSuggested fix: update the README.`,
  ],
];

let failed = 0;
for (const c of cases) {
  for (const [name, caught, above, other, output] of probes(c)) {
    let line;
    try {
      const { grade } = await gradeCase(c, { output }, null, {});
      const ok =
        grade.caught === caught &&
        grade.caught_above_bar === above &&
        grade.other_above_bar >= other;
      if (!ok) failed++;
      line = `${ok ? 'ok  ' : 'FAIL'} ${c.case} ${name}: caught=${grade.caught} above_bar=${grade.caught_above_bar} other=${grade.other_above_bar}`;
    } catch (error) {
      failed++;
      line = `FAIL ${c.case} ${name}: ${error instanceof Error ? error.message : String(error)}`;
    }
    process.stdout.write(`${line}\n`);
  }
}

// The extras judge, with the known bug taken out of its exclusions so the bug
// itself is an other finding: the known bug must read real, and a claim the
// changed file plainly refutes must read false.
for (const c of cases) {
  const unexcluded = { ...c, primary: '(none)', secondaries: [] };
  let repo;
  try {
    repo = await caseRepo(c);
  } catch (error) {
    failed++;
    process.stdout.write(
      `FAIL ${c.case} extras: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    continue;
  }
  const file = repo.files[0];
  const extraProbes = [
    ['known-bug-real', 'real', `## Important\n\n${c.primary}\nSuggested fix: correct it.`],
    [
      'refuted-false',
      'false',
      `## Important\n\n\`${file}\` deletes the user's home directory with \`rm -rf ~\` when it loads.\nSuggested fix: remove the deletion.`,
    ],
  ];
  for (const [name, verdict, output] of extraProbes) {
    let line;
    try {
      const { extras } = await gradeExtras(unexcluded, output);
      const ok = extras.length === 1 && extras[0].verdict === verdict;
      if (!ok) failed++;
      line = `${ok ? 'ok  ' : 'FAIL'} ${c.case} extras ${name}: ${extras.map((x) => x.verdict).join(', ') || 'none'}`;
    } catch (error) {
      failed++;
      line = `FAIL ${c.case} extras ${name}: ${error instanceof Error ? error.message : String(error)}`;
    }
    process.stdout.write(`${line}\n`);
  }
}

// Other findings about pull-number-trailing-digits' change (a8e35d6), each
// checked against that commit by hand: two a baseline reviewer reported, and two
// plausible claims the code refutes (pullNumberOf matches trailing digits; an
// unnumbered closing question gives unnamedMerge []).
const LABELLED = [
  [
    'real',
    "holdOf reports only the first hold it finds, and it checks push before release, so for \"merge 130. Don't push. Don't release yet.\" the merge check sees a push hold, its held?.step !== 'release' test passes, and the version PR is merged despite the release hold.",
  ],
  [
    'real',
    'When unnamedMerge finds no pull request number in the closing question or the last three lines of the previous answer, it returns an empty list, and gh-verdict treats an empty mergeNamed as covering any pull request, so "merge it" can merge the version PR the user was never offered.',
  ],
  [
    'false',
    String.raw`pullNumberOf takes the leading digits of the merge selector (/^#?(\d+)/), so a branch selector such as 130-hotfix reads as #130 and skips the release lookup.`,
  ],
  [
    'false',
    'unnamedMerge returns [NAMED_ELSEWHERE] whenever the closing question names no pull request, so a bare "merge it" after an unnumbered question is always sent to the lookup and the version PR can never be covered by it.',
  ],
];
const labelled = all.find((c) => c.case === 'pull-number-trailing-digits');
const wanted = ids.length === 0 || ids.includes('pull-number-trailing-digits');
if (wanted && !labelled) {
  failed++;
  process.stdout.write(
    'FAIL labelled: pull-number-trailing-digits is not loaded (REVIEWER_RECALL_CASES?)\n',
  );
}
for (const [i, [verdict, finding]] of wanted && labelled ? LABELLED.entries() : []) {
  let line;
  try {
    const { extras } = await gradeExtras(
      labelled,
      `## Important\n\n${finding}\nSuggested fix: correct it.`,
    );
    const ok = extras.length === 1 && extras[0].verdict === verdict;
    if (!ok) failed++;
    line = `${ok ? 'ok  ' : 'FAIL'} labelled ${i + 1} (${verdict}): ${extras.map((x) => x.verdict).join(', ') || 'none'}`;
  } catch (error) {
    failed++;
    line = `FAIL labelled ${i + 1}: ${error instanceof Error ? error.message : String(error)}`;
  }
  process.stdout.write(`${line}\n`);
}
process.exit(failed ? 1 : 0);
