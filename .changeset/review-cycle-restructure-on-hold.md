---
review-cycle: minor
---

When a review's fixes start generating their own findings (the cycle's own-work hold, or findings held at the round limit in code an earlier round already fixed), the review skill now makes the structural fix in the same branch, as its own refactor commit, instead of asking you whether to restructure or cut. It replaces the special cases it kept patching with a table of every case of the class, or one rule, and re-reviews that outside the round limit, with one more pass at most before it stops and lists what is left. You are asked first only when the restructure would change behaviour you decided. Other held findings still come to you as before, and under a job such holds are still shelved rather than restructured.
