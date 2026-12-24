---
pr-kit: patch
---

- `/pr-kit:do-epic` on beads leaves an item out while the pull request that closes its blocker is still open. Ship closes a bead when it opens the pull request, so the item used to be built off the default branch without the blocker's commits.
- `/pr-kit:ship` updates tracker items only once the pull request is open. A pull request that failed to open used to leave its beads closed.
- "Merge 12 once CI is green" waits for the pull request's GitHub Actions runs to finish, not only the checks listed so far. A job that waits on another is not listed until it starts, so a repository with no required checks could be merged between the two. When a run waits for someone's approval, or could not start, Claude names it and asks. `/pr-kit:fix-ci` calls the checks green by the same rule.
