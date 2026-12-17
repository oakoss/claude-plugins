---
review-cycle: patch
---

When act_on refuses a step that cannot be undone because the user's words name a different target, such as "release v1" for `v1.2.0` or "force push feat/y" for `fix/x`, the refusal now also hands over the question that grants the step it was asked for (``Release `v1.2.0`?``), as act_on's other refusals of these steps already did. The agent can still act on what the user named, or end its reply on that question so a plain yes grants it.
