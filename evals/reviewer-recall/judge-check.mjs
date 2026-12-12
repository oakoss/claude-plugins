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
process.exit(failed ? 1 : 0);
