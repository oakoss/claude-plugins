---
comment-check: minor
---

Install Comment Check separately in Codex to flag comments introduced by local `apply_patch` calls. It shares Claude’s rules, reports final line numbers across moves and multiple hunks, and discards snapshots after edits and on interruption. On the next patch in the same workspace, Comment Check removes abandoned snapshots older than 24 hours once it can confirm their owners have exited.
