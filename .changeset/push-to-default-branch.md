---
review-cycle: minor
---

A repository you commit to directly, with no pull requests, can now let pushes to its default branch follow your stop-before setting instead of always asking: set `"pushToDefaultBranch": true` in its committed `.claude/review-cycle.json`. A push there still publishes only content a reviewer saw, and a force push, a delete or a tag on the default branch still asks. The gate reads the setting from the remote's copy of the file at the default branch's tip, not from the commit being pushed, so the push that adds it still asks once. It covers `git push` only: a `gh stack link` onto the default branch still asks. When the remote's file cannot be read (a tip this clone has not fetched, or a file that is not JSON), the refusal says why.
