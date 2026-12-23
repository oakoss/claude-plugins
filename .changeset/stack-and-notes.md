---
review-cycle: patch
---

- Words about one pull request, such as "merge 446" or a "yes" to "Merge #446?", can no longer approve merging the whole stack. Claude has to name the top layer you asked for, or quote words that ask for the whole stack ("merge the stack").
- When Claude reports that it misread you and no run is recorded, it is told to check any command it tried. It used to be told that nothing had run, which was wrong when the record could not be saved.
- A review summary that could not be saved in time now also names the error met just before, while removing older summaries.
