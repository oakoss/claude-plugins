---
review-cycle: patch
---

act_on no longer refuses a stop word just because it shares the quote's sentence. "Lets merge 450 while we wait" was refused twice because "wait" followed the request, though the wait was about something else, so you had to ask again. Now a stop word refuses only inside the quoted words, and a negation ("don't" or another "n't", "cannot", "do not", "not", "never", "no need to") refuses only directly before the step, in the quote or just ahead of it: "don't merge 446" still grants nothing, "merge 450" quoted from "while we wait, merge 450" grants. The agent is told to read a stop word elsewhere in your message, and to ask when it may be about the step; a stop word in a later message still holds every standing grant.
