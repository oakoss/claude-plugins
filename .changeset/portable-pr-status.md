---
pr-watch: minor
---

Ask for a one-shot PR status in Codex with the portable `pr-status` skill. It reports the sampled commit, required checks and review decision using PR Watch’s existing rules. It follows all pages of check suites, runs and status contexts. A changed head, incomplete check data or rate limit returns an explicit error without polling.
