---
review-cycle: patch
---

A bare yes to a merge question now grants the session's own pull request whether the question and the act_on call spell it `#500` or `owner/name#500`, once gh can read the session's repository. Before, "yes" after `Merge oakoss/claude-plugins#500?` was refused when `pulls` gave `500`, and the reverse spelling was refused too, so the agent had to call act_on twice.
