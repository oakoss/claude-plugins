---
review-cycle: patch
---

A refused `gh pr ready` or `gh pr revert` (and their MCP and GraphQL forms) now asks the user about the action that runs: "Mark the pull request ready for review?" or "Open a pull request that reverts a merged one?", rather than "Open a pull request?". A command that combines them with each other or with `gh pr create`, such as `gh pr ready 5 && gh pr create --fill`, is asked about each in one question, since one yes runs them all. The act_on input stays `{"step":"pr"}`. Under a ship grant, these refusals no longer advise `gh pr create --head <layer>`, which does not apply to them.
