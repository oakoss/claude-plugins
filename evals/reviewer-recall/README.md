# reviewer-recall

Measures whether review-cycle's reviewer legs catch real bugs. Each case is a change that introduced a known bug, rebuilt as a fresh two-commit repository (from trees on main, or `patches/`) so no later fix is reachable. A leg reviews it headless with the current plugin's agent and the review skill's spawn prompt, and a judge model matches its report against the case's known bug.

- `cases.json`: the 15 cases, each with its primary bug and any secondary defects.
- `run-eval.mjs`: the runner, built on the claude-api skill's runner scaffold.
- `judge-check.mjs`: known-good and known-bad reviews through both judges, a medium finding and four findings checked by hand against the code included; run it after changing either judge. It calls the judge model.
- `tests/reviewer-recall.spec.ts` (in `pnpm test`, free): case trees match their revisions with no tracker mapping, the brief drops the falsifiable question, the grade follows the judge's verdict, and `--extras` rates a whole pass or refuses, against a stub judge.
- `.claude/hillclimb/reviewer-recall/`: `_state.json` (metrics, legs, approved runner hash) and `baseline/results.jsonl`.

## Run

```bash
node evals/reviewer-recall/run-eval.mjs --flow .claude/hillclimb/reviewer-recall --variant baseline --reps 3 --concurrency 4 --timeout-s 2400
```

- The runner refuses to start until a person approves its code: review it, then run once with `--approve-harness`.
- `_state.json`'s `legs` picks the reviewers; `REVIEWER_RECALL_CASES=a,b` limits the cases.
- Each leg runs on the Claude Code login in use (a subscription when logged in with claude.ai); Codex on its own login.
- Reviewers run from a copy of `plugins/review-cycle` renamed `review-cycle-eval`, without its CHANGELOG and README, with user and project settings off, under the system temp directory. Nothing sandboxes them, so each row's `outside_calls` counts tool calls that named another case, the plugin copy or this checkout; a row above zero may have seen a later fix. `deps` says whether the case's dependencies installed.

## Precision

```bash
node evals/reviewer-recall/run-eval.mjs --flow .claude/hillclimb/reviewer-recall --variant baseline --extras
```

- A second judge reads each scored run's other findings at or above the bar from its saved trace, with read-only tools in the case's repository, and calls each `real` (the code does what it says) or `false`. How much a real finding matters is not part of the verdict. No reviewer runs again.
- It prints each leg's recall and its real and false findings per run, and `listed N of M`: how many the second judge listed against how many the first counted.
- It rates only a whole pass: every case in `_state.json`'s legs and `REVIEWER_RECALL_CASES` scored at every rep. Otherwise it refuses and names the first gap.
- Verdicts go to `<variant>/extras.jsonl`. A run is judged again when its report, the judge model or the judge's instructions change, and a leg with a run left unjudged prints no rates.
- The traces it reads are gitignored, so only the machine that ran the pass can rerun it: on a clone without them, every run with other findings fails with `no trace` and no leg prints rates. The committed `extras.jsonl` is the record.
- Run `judge-check.mjs` first: a judge that calls real findings false, or the reverse, makes the rates worthless.

## Baseline, 2026-12-03 (Claude Opus 5.5, 15 cases × 3 reps)

| Leg | Caught above the bar | Other findings above the bar per run |
| --- | --- | --- |
| code-reviewer | 78% | 0.96 |
| type-design-analyzer | 80% | 0.64 |
| silent-failure-hunter | 73% | 1.96 |
| pr-test-analyzer | 69% | 1.89 |
| codex | 64% | 1.40 |

No leg caught a case above the bar that code-reviewer missed in all three runs. Every leg missed `hand-count-hold` and `review-containment-parity`, and found `settings-guard-claude-install` only at medium. The baseline was graded before the judge rubric named medium as below the bar; one type-design-analyzer row is credited above the bar for a medium finding. It predates `outside_calls`; a read of all 225 transcripts found no call into another case, the plugin copy's history or this checkout. Codex's brief lacked the sentence asking for a shared cause, which the Claude legs had.

## Baseline precision, 2026-12-11 (`--extras`, judge Claude Sonnet 5.5)

| Leg | Other findings above the bar per run | Real | False |
| --- | --- | --- | --- |
| code-reviewer | 0.96 | 0.91 | 0.00 |
| pr-test-analyzer | 1.89 | 1.69 | 0.02 |
| silent-failure-hunter | 1.96 | 1.73 | 0.11 |
| type-design-analyzer | 0.64 | 0.51 | 0.00 |
| codex | 1.40 | 1.49 | 0.02 |

All 154 runs with other findings were judged, none failed. Of the 292 findings the second judge listed, 7 (2.4%) were false, so the legs' extra findings are true defects, not invented ones; the second judge listed slightly fewer than the first counted for the Claude legs and more for Codex. A hand check of six of silent-failure-hunter's `real` verdicts, four distinct defects on `merge-skill-behind-remedy`, `merge-unstable-pending` and `below-bar-matcher`, found each a defect at that commit. The verdict says nothing of whether a defect was worth a round: in review-cycle's own kept cycles (103 by 2026-12-11), code-reviewer's findings were fixed above the bar 170 times and deferred below it 55, Codex's 96 and 5, while pr-test-analyzer's were 41 and 72, silent-failure-hunter's 42 and 50, and type-design-analyzer's 22 and 55.

## v1, 2026-12-04: a consistency duty for code-reviewer (not kept)

v1 added one paragraph to code-reviewer's responsibilities: find every other place that states or enforces what the change alters, and compare them. Over 15 cases × 3 reps it caught 76% above the bar (baseline 78%), with 1.22 other findings above the bar per run (0.96) at $0.41 a run ($0.36). It still missed `hand-count-hold`, `review-containment-parity` and `settings-guard-claude-install` in every run, each a different way, per the judge's reasons. In `review-containment-parity` it compared the parts and called them consistent, or found the mismatch and dismissed it as harmless; one `hand-count-hold` run called the fallback consistent, and the other two never reached it. In `settings-guard-claude-install` it reviewed the opposite failure, commands let through rather than commands wrongly refused. A general duty to compare did not reach any of the three.
