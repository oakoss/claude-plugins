---
review-cycle: patch
---

A command the gate failed to judge is now refused when reading it fails again, rather than run. When judging a Bash command throws, the gate re-reads the command to decide whether it holds a step it guards, such as a push or a pull request. A reading that threw while judging threw again there, and that second throw let the command run unchecked. It now counts as a guarded step, so the command is refused with "the gate failed", as other failures on a guarded step already were.
