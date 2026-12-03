---
pr-watch: patch
---

A workflow that ran twice on one commit, with one run cancelled by its
concurrency group, now shows the run that was not cancelled. When both
runs started in the same second, pr-watch picked whichever GitHub listed
last, so a passing check could show as failed (`Dependency Review ✗`)
and wake Claude about a failure that never happened. A run not cancelled
now stands over a cancelled one in either order, a run still going
included. A cancelled run with nothing beside it still shows cancelled,
and between runs that were not cancelled the newest still stands. This
holds for a pull request's head, its merge commit and the trunk commits
after it.
