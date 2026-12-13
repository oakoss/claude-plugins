---
review-cycle: patch
---

`gh stack push` and `gh stack submit` after one leading `cd <dir> &&` are now judged where they run, as `git push` is: in this checkout as if run here, from another worktree of this repository refused, and in another repository left to that repository, except for the pull requests `submit` opens. Before, any `cd` in front of a stack push was refused, so a stack in another checkout could not be pushed through the gate at all.

A stack push refused because the current branch sits in no stack, or in more than one (a trunk several stacks share), now says to check out a layer of the stack and run it again, instead of telling the agent to push again once git answers or to ask the user for a push, neither of which could succeed. gh-stack itself refuses a trunk several stacks share.
