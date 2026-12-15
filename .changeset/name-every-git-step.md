---
review-cycle: patch
---

A git run review-cycle's gates make is now named when the runner gives up on it, such as on a timeout: the message reads `<step> failed: <reason>`, as it does when git exits with an error, where it gave only the runner's reason. That covers the git runs both gates make, among them finding the repository and HEAD, the review base and the default branch, the remote-tracking refs and their reflogs a push moved, the trees a review holds, the git aliases a command uses, the review snapshot, the churn and tier reads, the findings ledger, the own-work count, a push's coverage of reviewed trees, its dry run and its default-branch reads. A run that already names its step, such as `listing what changed since <base>`, keeps its own name rather than gaining a second, and the git reads act_on, the merge lookup and the gh-stack lease make themselves keep their wording. A push whose tip or old tip the runner gives up on resolving, or whose unpushed commits it gives up on listing, is now refused as a git failure that names `git rev-parse` or `git log`, with its retry advice, rather than as the gate failing.

A `git merge-base` or `git rev-list --count` that exits cleanly but prints what the gate cannot read now says so (`git merge-base printed "…", which the gate cannot read`), where it read `failed: exit 0`.
