---
pr-watch: patch
---

- PR Watch tells Claude when a pull request it asked to be woken for is closed without merging. The line used to go without a word, so a merge you had asked for ahead of time was never made and nobody said so.
- PR Watch names a required commit status that failed, such as a CLA check, and tells Claude, as it does for a required GitHub App check. The line used to read `blocked`, and Claude heard nothing.
