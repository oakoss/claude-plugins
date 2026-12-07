---
review-cycle: patch
---

`gh pr close --delete-branch` (or `-d`) now asks, as every remote branch delete does: it deleted the pull request's branch on GitHub without asking at any setting, while `git push origin --delete` asked. A plain `gh pr close`, with or without a closing comment, still runs without asking.

A refusal of a `gh api` branch delete in a repository picked outside the command now says no answer runs it as written, rather than that you had not asked for a push. The close's refusal says the same, and has the agent close the pull request without the flag and delete the branch with `git push --delete`, which names it for you to answer.
