---
pr-kit: minor
---

Ship writes a Review section into the pull request body, after Verification, from what review-cycle recorded for the branch on this machine, opening `Recorded by review-cycle:`: one line per kept review cycle with its tier and reason, iterations, and findings fixed and deferred, or, when no cycle's summary was kept, the rounds reviewers ran before push. It leaves out a figure the cycle did not record rather than writing zero, and leaves the section out without review-cycle or with nothing recorded. It needs review-cycle with the status tool's `branch` option, from the same release.
