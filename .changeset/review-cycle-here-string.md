---
review-cycle: patch
---

A here-string is now read as the command's input, the way a heredoc body is. A language fed code through one behind a wrapper (`timeout 60 python3 - <<< "…gh pr merge 1"`) read as no GitHub step; it now reads as a step the gate cannot read, as the same command without the wrapper or with a heredoc already did.
