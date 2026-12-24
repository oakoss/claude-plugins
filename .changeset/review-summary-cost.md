---
review-cycle: minor
---

- The review summary writes its own `Cost:` line: the minutes in which a reviewer was running, how many runs that took, their output tokens, and the tokens of the Codex reviews read. Claude used to time each round by hand. Waits between rounds are left out, and so is Codex's own time. When a reviewer was still running, or was stopped so its end went unseen, the line says so and reads `at least`.
- A reviewer sent back for another round keeps the steps and tokens of its earlier rounds. Only its last round used to count.
- The status tool's totals show light and full reviews apart, as `byTier`: how many ran, what they found, and the minutes they took.
- The fallback comment policy bans comments that open like "This function handles...", not every one that opens with "This", such as "This order matters".
