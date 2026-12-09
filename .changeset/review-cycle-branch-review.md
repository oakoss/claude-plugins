---
review-cycle: minor
---

The status tool, asked with `branch: true` or a branch's name, reports what this machine recorded for that branch, for a pull request's body: the pushes recorded for it with their total rounds, and the kept summaries of cycles run on it, each with its tier and reason, iterations, and findings fixed and deferred. pr-kit's ship writes the pull request's Review section from it.

Each review round, push record and kept cycle now carries the branch it was made on, and records are matched by that name, so a rebase, an autosquash or work reviewed before its first commit keeps its record, and another branch's never shows. A push now records, for each branch it pushes, only the rounds reviewed on that branch since a push last counted them: a review of another branch before switching used to be counted toward whichever branch was pushed next, and it now waits for its own branch's push. Rounds per push are therefore counted per branch from this version on, so compare the rollup's `rounds` before and after it with that in mind. `roundsSinceCommit` counts the branch checked out. Records kept before this version carry no branch and match none. The gate's kept record changes shape, so the first load after upgrading sets aside its saved reviews once, and the next push needs a fresh review.
