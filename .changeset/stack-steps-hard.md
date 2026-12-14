---
review-cycle: patch
---

A `gh stack push` or `gh stack submit` that fails now spends the grant that allowed it, as a force-push already does. Both force-push every layer before anything else, so a run that reports an error may already have pushed, and a later push or submit asks again instead of running on the old yes. Their refusals now say the step cannot be undone, so the user must name it.
