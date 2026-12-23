---
pr-watch: patch
---

- When a message from PR Watch does not get through, its news now goes to Claude with your next message in the session. It used to be lost, with at most a toast that did not say what it was.
- PR Watch tells Claude when a pull request it asked to be woken for merges and there is no GitHub Actions run to follow for the merge. The line used to go without a word, so Claude waited for checks that never came.
