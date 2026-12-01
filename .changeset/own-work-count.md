---
review-cycle: minor
---

The status tool now counts how many of a review round's findings the cycle's own fixes caused, so the review loop's stop comes from a tool result rather than the agent's count. From a cycle's second round, the review skill passes the round's findings and the tree its first round reviewed; `ownWork` counts those citing lines the fixes changed since then, or saying a fix is wrong, and sets `hold` when more than half did. The skill then applies none of that round's fixes and offers the structural fix or a cut.
