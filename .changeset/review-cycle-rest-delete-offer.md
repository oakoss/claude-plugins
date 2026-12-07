---
review-cycle: patch
---

Deleting a named branch through GitHub (`gh api -X DELETE repos/<owner>/<repo>/git/refs/heads/<branch>`) is now refused with the question to delete that branch, which your yes runs. It used to have the agent ask you for a push, which no push grant could run.
