---
review-cycle: patch
---

A Bash command the gate failed to judge is now refused when it may switch the gate off, rather than run with a note. When judging fails before the settings check finishes, the failure handler had no settings check of its own, so `claude plugin uninstall review-cycle@oakoss`, a write to a Claude settings file, or a script given one ran as an ordinary command. It now refuses any command whose text, or the body of a shell alias it names, mentions a settings file, the `.claude` directory or `$CLAUDE_CONFIG_DIR`, the plugins' store or review-cycle, or runs `claude plugin` disable, uninstall or marketplace removal: pattern checks only, which cannot fail as the full settings check did. On that failure path an ordinary command that merely mentions one, such as `cat .claude/settings.json`, is refused too.
