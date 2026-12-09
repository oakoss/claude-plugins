---
review-cycle: minor
---

The review state now shows on the dim hint line under the prompt, only when it needs you: `review-cycle: 2 files unreviewed` when the branch holds changes no reviewer has seen, the count the push gate reads, and `review-cycle: findings held for your call` when a round's findings came mostly from the cycle's own fixes. It says nothing while reviewers run, when everything is reviewed, and with the Review gate off, so a clean branch adds nothing to the screen. The count is read when a turn or a reviewer finishes, never while the line is drawn.
