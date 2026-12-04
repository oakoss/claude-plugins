---
review-cycle: patch
---

act_on now refuses a stop word only inside the words it quotes, not anywhere in their sentence. "Lets merge 450 while we wait" was refused twice because "wait" shared the sentence, though the wait was about something else, so you had to ask again. The agent is told to read a stop word elsewhere in your message, and to ask when it may be about the step; "don't merge 446" still grants nothing, and a stop word in a later message still holds every standing grant.
