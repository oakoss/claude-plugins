---
review-cycle: patch
---

A merge whose pull request GitHub was too slow to look up is now refused with the advice to run the same command again, as the README promises, rather than with a question asking the user to merge and release a sample pull request, whether the user asked for the merge or the setting allows it; when it hands the command over, the agent tells the user it may merge oakum's version pull request, which releases. The refusals for a slow merge, stack merge or branch-delete repository lookup now end the same way: if it fails the same way again, the agent gives the user the gh command that does the same, written out whole, to run themselves, rather than asking them with nothing to ask for. When the user named the pull request they asked to merge and the lookup fails for another reason, the merge-and-release question names that pull request instead of the sample #62.
