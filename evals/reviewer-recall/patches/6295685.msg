fix(review-cycle): on an own-work hold, make the structural fix in this branch

When the cycle's fixes generate their own findings (ownWork.hold, or
findings held at the ceiling where an earlier iteration also fixed),
Phase 10 asked the user whether to restructure or cut, and the work
usually went on as more patches. It now makes the structural fix in the
same branch as its own refactor commit (one rule or a case table),
re-reviews it and commits, asking the user first only when the fix
changes behaviour they decided; a re-review that draws findings in the
same area again stops with one recommendation. Other findings held at
the ceiling are still put to the user. The own-work tool's next step and
the prose anchors match; the skill stays within its 58,000-character
budget.

Closes CPL-543

