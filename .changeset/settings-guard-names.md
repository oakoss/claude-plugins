---
review-cycle: patch
---

A Bash command the settings guard refuses now says that the check reads the command's text, so it can refuse a command that only reads a settings file or only mentions `claude plugin disable`, `uninstall` or `remove`. Before, the refusal said only that review-cycle is switched on and off by the user, so a false alarm, such as a read-only script that happens to name a settings file, could not be told from a catch. What the guard refuses is unchanged.
