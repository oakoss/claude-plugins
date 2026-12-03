---
pr-kit: minor
---

With review-cycle installed, ship, merge and fix-ci grant a push, pull
request or merge from your own words through review-cycle's `act_on`
tool. They no longer end on a fixed question from the `offer` tool, which
review-cycle has removed. "Ship it" or "merge 47" is quoted to `act_on`
as you typed it, and the step runs. When your words do not name what it
needs, such as "merge it" with no number, the skill asks you in its own
words and grants the step from your answer. Merging a stack still names
every layer and waits for your answer. Ship's report still ends by asking
whether to merge what it opened, unless pr-watch will ask once the pull
request is clean.

fix-ci now asks before each push rather than once per message, since
"fix CI" asks for no push and a grant covers one push. On a layer of a
gh-stack stack it asks whether to push the stack. A stop-before
setting that pushes unasked, or a `/pr-kit:do-epic` job, still pushes
every round without asking. Without review-cycle nothing changes.
