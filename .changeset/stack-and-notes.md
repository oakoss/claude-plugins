---
review-cycle: patch
---

- "Merge 446", or a "yes" to "Merge #446?", no longer approves merging the whole stack. Claude names #446 as the top layer to merge, or asks you about the whole stack.
- When Claude reports that it misread you and no run is recorded, it is told to check any command it tried. It used to be told that nothing had run, which was wrong when the record could not be saved.
- A review summary that could not be saved in time now also names the error met just before, while removing older summaries.
