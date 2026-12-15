---
pr-kit: patch
---

`/pr-kit:ship`'s stack path now passes the new layers it asked about to review-cycle's act_on as `branches`, so the one yes to ship them covers the stack's push, each of those layers' pull requests and the submit; before, the gate asked again for the second layer's pull request and for the submit. It runs each layer's `gh pr create` on its own, and writes a single quote in a title as `'\''` rather than reading the title back with `$(cat …)`, so the gate can read the layer it opens. It needs a review-cycle whose act_on takes `branches`.
