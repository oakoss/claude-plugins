---
review-cycle: patch
---

When `act_on` refuses a step that cannot be undone because the user's words lack the step, such as "merge 179" for a release, or name the step but nothing it reaches, such as "release it", or "force push it" for a branch other than the one checked out, the refusal now hands over the question to ask: the step and the pull requests, branches or versions it reaches (`Release oakoss/ui#179?`). Answering that question grants the step, so the user answers once rather than being asked again for the pull request. Words that name a different target are still told to act on what they name.
