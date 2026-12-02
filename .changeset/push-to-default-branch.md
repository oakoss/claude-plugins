---
review-cycle: minor
---

A repository you commit to directly, with no pull requests, can now let pushes to its default branch follow your stop-before setting instead of always asking: set `"pushToDefaultBranch": true` in its committed `.claude/review-cycle.json`. A push there still publishes only content a reviewer saw, and a force push, a delete or a tag on the default branch still asks. The gate reads the setting from the remote's copy of the file at the default branch's tip, not from the commit being pushed, so the push that adds it still asks once; `gh stack link` of the default branch follows it too.
