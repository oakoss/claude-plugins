---
review-cycle: patch
---

A merge refused because GitHub was too slow to say which pull request it merges, whether that is this branch's, or which pull requests a `gh stack merge` reaches, now tells the agent that the command it may hand the user can merge oakum's version pull request, which releases, as the refusal for a slow release lookup already did.

A `gh stack merge` whose layers the user named with their repository (`Merge up to o/r#3?`) is no longer refused as if the user had named too few when the gate could not read which repository this is: the refusal says GitHub could not be read, and to run it again or check `gh auth status`, instead of having the agent ask the user again.
