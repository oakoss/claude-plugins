---
review-cycle: patch
---

A Bash command the gate failed to judge is now refused when it may switch the gate off, such as `claude plugin uninstall review-cycle@oakoss` or a write to a Claude settings file, rather than run with a note. When judging fails before the settings check finishes, the failure handler had no settings check of its own, so such a command read as an ordinary one. It now applies the settings guard's text-only rule, which matches by pattern and cannot fail the way a full read can.
