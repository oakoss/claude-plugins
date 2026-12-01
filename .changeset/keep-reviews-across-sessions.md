---
review-cycle: minor
---

Reviews now count across sessions. The gate keeps the last 100 reviews of each worktree in the plugin's store and takes them back when a new session starts, so uncommitted work reviewed before a restart commits without another review. A kept review whose trees git has since pruned covers nothing, and kept reviews do not count toward the next commit's review rounds. The gate refuses Edit, Write and Bash writes to its store file, as it does for its settings.
