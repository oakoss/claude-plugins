---
review-cycle: patch
---

A merge the gate refuses because other steps run beside it now says how to merge in another repository: `gh pr merge <number> --repo <owner>/<name>` names both, and `gh stack merge`, which takes no `--repo`, is given to the user to run there. Before, `cd <other repo> && gh stack merge 1` was told only to run the merge as its own command, which would merge in this repository instead.
