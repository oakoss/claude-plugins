---
pr-watch: patch
review-cycle: patch
---

PR Watch and review-cycle now mark generated prompts so status updates and reviewer timeouts cannot answer a pending merge question. Reply directly to the question to confirm or decline. When a notice arrives while a merge question is unanswered, Claude asks it again so a plain yes still answers it. Codex rechecks the PR before confirming and leaves merging to a separate step.
