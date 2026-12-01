---
review-cycle: patch
---

`/review-cycle:review-pr` now says plainly that it takes no snapshot around its reviewers: unlike `/review-cycle:review`, nothing compares the pull request's worktree before and after they run, so a reviewer that writes there is known only from its own report. The commit gate still checks your own checkout around each command of a Claude reviewer spawned there, though not what a background command does after it starts.
