---
review-cycle: patch
---

In the first round of a review, the code reviewer and Codex now name the one assumption that makes the change safe, break the guard behind it in their own copy and report which test fails, if any. They also check consumers a text search misses, such as schemas, wire formats and a pinned library's source. A check proposed for a recurring finding comes with a run showing it fails on the old, bad state.
