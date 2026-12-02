---
pr-watch: patch
---

pr-watch reads review-cycle's stop-before rungs as review-cycle now does: a saved `never stop` counts as `release` and a saved `commit` as `push`, so a ready pull request still wakes Claude to merge unasked only at `release`, and a release pull request never does.
