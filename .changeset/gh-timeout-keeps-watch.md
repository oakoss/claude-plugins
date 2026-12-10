---
pr-watch: patch
---

A gh read that never answers no longer ends a watch. A read still running at Claude Code's 30-second limit was counted as an ordinary failure, so eight in a row, as after a restart, stopped pr-watch watching the pull request until you watched it again. It now counts as GitHub being out of reach: one read at a time keeps trying, the line says `offline, retrying`, and you are told after about 15 minutes that it keeps trying.

The 15-minute notice about a host pr-watch cannot reach is also accurate when nothing on that host is left to watch. A push never read is dropped at that point, and the notice said pr-watch kept trying and to unwatch the line with its ×; it now says pr-watch stopped watching, so watch it again once GitHub answers.
