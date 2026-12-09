---
pr-kit: patch
---

pr-kit's skills now agree with the gate they run under. make-pr-easy-to-review writes the recorded head's sha into its force-push lease instead of a `$(…)`, which review-cycle's gate refused every time, and stops when that recorded head is missing rather than taking a baseline from a fresh fetch, which would overwrite a push it never saw. do-epic says any force push stops under a job, leased or bare, except `gh stack`'s own. ship stops on a bare `version-packages` or a `changeset-release/*` branch, as merge and release-check already did. get-pr-comments says the reply tool answers unasked only threads a bot opened, so a person's thread needs your request.
