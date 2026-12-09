---
review-cycle: minor
---

The `tier` tool now also answers `legs`: the reviewer agents a full review spawns, each with its reason. A change to any file the tier counts as code but markdown, config, data and scripts included, runs every leg (pr-test-analyzer, silent-failure-hunter, type-design-analyzer and maintainability-auditor beside code-reviewer); a change to only markdown, prose or media runs code-reviewer alone. The light tier still runs code-reviewer alone, and a review raised to full reads the tool's legs as they stand. Both review skills spawn what the tool names instead of judging the old prose rules, and may add a leg but never drop one. When the tool cannot read the diff, its answer still lists every leg. Choosing legs by the diff's content, or by guessing which files are source, was tried first and dropped: each review found another way to write an error path or another file that runs, and a missed leg costs more than an extra one.
