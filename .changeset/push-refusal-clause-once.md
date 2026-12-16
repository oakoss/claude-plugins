---
review-cycle: patch
---

A push refused until the user names its default branch or tag now says once, beside the grant it offers, that "the user must agree to it by name: a yes to a question that asks to push it by name does", where it repeated that clause in the reason for each ref. A push that touches several such refs reads it once, and a refusal that hands the command to the user never carries it. An unasked push of a tag, or of the default branch under a stop-before setting that stops at the push, now carries it too. A refused force push does not carry it.
