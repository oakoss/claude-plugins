---
pr-watch: patch
---

- Without pr-kit installed, "merge 12 once CI is green" waits for the pull request's GitHub Actions runs to finish, not only the checks listed so far. A job that waits on another is not listed until it starts, so a repository with no required checks could be merged between the two.
