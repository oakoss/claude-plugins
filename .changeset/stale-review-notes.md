---
pr-watch: patch
---

The ready-to-merge message now says when the bot review it quotes was given on an earlier commit than the pull request's head (`@pullfrog[bot]'s latest review, given on an earlier commit, has notes: …`). A push after that review may already have answered its notes, which the message used to present as current. A bot's dismissed review that opens "✅ No new issues found" now counts as clean, as its approval did, so a repository that dismisses stale approvals on push no longer has every clean approval quoted as if it held findings; a dismissed review with findings is still quoted.
