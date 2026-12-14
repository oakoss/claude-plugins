---
review-cycle: patch
---

A git step the Review gate's checks run is now named when the runner gives up on it, such as on a timeout: the message reads `<step> failed: <reason>`, as it did when git exited with an error, where it gave only the runner's reason. That covers finding the repository and HEAD, the review base and the default branch, the remote-tracking refs and their reflogs a push moved, the trees a review holds, and the git aliases a command uses. A push whose tip or old tip the runner gives up on resolving, or whose unpushed commits it gives up on listing, is now refused as a git failure that names `git rev-parse` or `git log`, with its retry advice, rather than as the gate failing.

A `git merge-base` or `git rev-list --count` that exits cleanly but prints what the gate cannot read now says so (`git merge-base printed "…", which the gate cannot read`), where it read `failed: exit 0`.
