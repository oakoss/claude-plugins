---
review-cycle: patch
---

When `act_on` refuses a step that cannot be undone because the user's words lack its word, such as "merge 179" for a release, the refusal now hands over the question to ask, naming the step and every pull request, branch or version it reaches (`Release oakoss/ui#179?`). Answering it grants the step, so the user answers once rather than being asked again for the pull request.
