---
review-cycle: patch
---

The commit gate still checks a command's commits when git's automatic maintenance expires old reflog entries during it. Since git 2.54, commands such as `git commit`, `git pull` and `gh pr merge` can run `git reflog expire` afterwards, and the gate, which counted HEAD's reflog entries before and after, saw the log shrink and reported "could not check whether this command committed" instead. It now finds where the command began in the log by its entries, not by the count.
