---
pr-watch: patch
---

The ready-to-merge message now says when the bot review it quotes was given on an earlier commit than the pull request's head (`@pullfrog[bot]'s latest review, given on an earlier commit, has notes: …`). A push after that review may already have answered its notes, which the message used to present as current.
