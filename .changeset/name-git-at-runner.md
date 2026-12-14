---
review-cycle: patch
---

A git run the Review gate makes is now named when the runner gives up on it, such as on a timeout, wherever it runs: the message reads `git <subcommand> failed: <reason>` where it gave only the runner's reason. Runs that already named their step, such as `listing what changed since <base>`, keep their own name rather than gaining a second. This covers the runs the last release left unnamed, among them the review snapshot, the churn and tier reads, the findings ledger, the own-work count and a push's coverage of reviewed trees. The publish gate's own git reads keep their wording.
