---
review-cycle: minor
---

A trusted host must call `codexWorkflow` to publish assigned work. With `stopBefore` set to `merge`, it can push a topic commit and open its PR without further prompts after independent review and a passing `git diff --check`. Other planned checks leave the pass incomplete. The workflow asks about merging the specific PR and stops. Without a trusted host it returns an unavailable result. Native dry runs, portable PR Kit previews and queued updates cannot publish.
