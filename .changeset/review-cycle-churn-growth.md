---
review-cycle: minor
---

The summary tool now writes a review cycle's `Churn:` and `Growth:` lines itself, from the trees its review rounds were given, instead of the agent working them out by hand with `git diff` each round. The status tool reports the same as `churn` during a cycle, so the review skill sees when every fixing round keeps patching the same file. Computed lines replace hand-written ones; checked against a real cycle, the hand-written lines had missed a churned file and misstated the growth. A summary missing `Tier:`, `Cost:` or a findings count is not kept on its first pass: the tool names what is missing so the agent can fill it in, and keeps the next pass whatever it holds, so every kept cycle can be compared.
