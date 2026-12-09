---
review-cycle: patch
---

A refused push, force push or branch delete that writes one branch now offers that branch. The refusal used a stand-in, `fix/x`, so refusing `git push origin --delete old` told the agent to ask you whether to delete `fix/x`. The offer now names the branch the push's dry run reports, under the step that covers it (a delete as a delete), and the remote git actually sends it to, found from the remotes' push URLs, so a bare `git push` to an `upstream` remote is no longer offered as `origin`. A push of several refs, or one the gate cannot name, keeps the stand-in.
