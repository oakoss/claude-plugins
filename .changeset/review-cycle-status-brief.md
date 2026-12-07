---
review-cycle: minor
---

The status tool answers briefly: `rounds`, `cycles` and `legSpend` are left out unless it is asked with `rollup: true`. A review cycle calls it several times and reads none of them, so each call costs about a fifth of the context it did: measured with 6 finished reviewer legs, about 85 lines against about 440, and the full answer grows 9 lines with each further leg. Everything a review reads (`uncovered`, `worktreeTree`, `snapshot`, `reviewBase`, the stop-before and grant fields, `reviewerChanges`, `cappedReviews`, `ownWork`, `roundsSinceCommit`) is unchanged. To see how past pushes and review cycles went, or what reviewer legs spent, ask for the rollup.
