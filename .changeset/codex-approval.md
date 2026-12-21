---
review-cycle: minor
---

Add a one-use approval channel, `approvalChannel()` in `scripts/codex-approval.mjs`, which the Codex publication workflow uses; a trusted Codex host must integrate that workflow for it to take effect. A confirmation applies only to the displayed action, destination, reviewed content and tool call. Queued messages, review output and copied responses grant no permission. Hosts without a trusted confirmation control must disable prompted writes.
