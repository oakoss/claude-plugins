---
review-cycle: patch
---

The status tool now reports a coverage diff that fails as a diff error, not a base error. When the review base read but the diff from it failed, such as a git command timing out, the status gave `reviewBase: null` and put the timeout under `reviewBaseError`, though the base was fine. It now keeps the base it read and says `could not diff the working tree (<why>)` in `error`, so an agent reading the status looks at the diff, not the base. When the base itself cannot be read, the status is unchanged.
