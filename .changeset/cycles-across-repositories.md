---
review-cycle: minor
---

The status rollup now reaches back past the newest 100 review cycles. The store keeps the newest 1,000 cycles across every repository instead of 100 per repository, so a before-and-after comparison with `cyclesFrom` and `cyclesBefore` keeps its baseline for months rather than weeks; on 2026-12-10 this repository's rollup held no cycle from before November. The limit is shared, so a busy repository's history displaces a quiet one's, and at about 800 bytes a cycle it keeps review-cycle's records well inside the 4 MiB its store holds. The cycles the `branch` view lists reach back as far; its pushes and rounds keep their own limit.

A new status option, `cyclesBy` (`day`, `week` or `month`), totals the window's cycles for each period, oldest first, so a trend in iterations, findings or cost reads week by week without asking for each week in turn.
