---
pr-watch: patch
---

When a pull request Claude opened is ready to merge, pr-watch now has
Claude ask you in its own words whether to merge it, and grant the merge
from your answer through review-cycle's `act_on` tool. It used to tell
Claude to end on the question from review-cycle's `offer` tool, which
review-cycle has removed. You answer as you like ("yes", "merge it").
