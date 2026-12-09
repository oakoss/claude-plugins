---
review-cycle: patch
---

`/review-cycle:init` no longer offers to set `multi_agent = true` in `~/.codex/config.toml`: Codex lists the flag as deprecated and on by default (measured on codex-cli 0.174.0), and the README drops it from the Codex setup. `/review-cycle:review-pr` runs the maintainability auditor only when the tier tool names it, reports "only markdown changed" when it does not, and asks about a closed pull request with AskUserQuestion, since a new message ends its run for the gate. The silent-failure-hunter reviewer no longer looks for another project's Sentry and Statsig logging functions; it follows the logging and error-ID conventions the reviewed project names.
