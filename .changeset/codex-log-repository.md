---
review-cycle: minor
---

The review cycle no longer has the agent snapshot the repository and compare `git config --local --list` by hand around each fan-out. `codex_command` now records the state of the checkout Codex reviews (HEAD, the staged content, the working tree, and the local and worktree git config) when it builds the Codex leg's command, and `codex_log` reports in a new `repository` field what changed while Codex ran or after, leaving out the upstream entries `git push -u` adds. Each command echoes an id that lands in its leg's log, so each log is compared against its own leg's start, and a log read while Codex's session shows it still running says so. The Claude reviewers were already checked around each of their commands. This also closes a gap: the old `git config --local --list` comparison missed an identity set with `git config --worktree`, which the gate itself reads.
