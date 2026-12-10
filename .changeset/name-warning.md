---
review-cycle: patch
---

The review skills still tell reviewers not to pass `name:` to a reviewer spawn, but no longer say a named agent's findings never arrive. Measured on Claude Code 2.1.341, a named reviewer delivers its report and the gate counts its review; the reason to leave the name off is that a named agent stays parked as an idle teammate after it reports, until TaskStop ends it.
