---
pr-kit: patch
---

do-epic's report counts review rounds per item again. Since commits run free, review-cycle records rounds per push, so the `rounds` entry do-epic read after each item's commit no longer existed; it now notes `roundsSinceCommit` after each commit, less the last reading on the branch (at its previous commit or shelve, else at the status call before the branch).
