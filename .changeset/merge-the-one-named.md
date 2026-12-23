---
review-cycle: minor
---

"Lets merge", "merge it" and "merge it when it's green" now merge the pull request Claude's last reply named, when it named only one, instead of making Claude ask which. With none or several named, Claude still asks, and a plain "yes" to a status update still approves nothing.

Claude can no longer quote words that name another pull request to merge this one. After "Merge #447?", the answer "check 446 first" is not a merge of #446, and neither is "merge 447 and approve 446" when Claude means to merge only #446. The same goes for a release, and for a push or delete of a branch the question did not name. A number alone counts only when Claude's question names it, so "446" after "Which one should I merge?" is asked once more.
