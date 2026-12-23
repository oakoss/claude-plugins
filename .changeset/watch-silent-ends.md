---
pr-watch: patch
---

- PR Watch tells Claude when a pull request it asked to be woken for in this session is closed without merging. The line used to go without a word, so a merge you had asked for ahead of time was never made and nobody said so.
- PR Watch reads required commit statuses, such as a CLA check, as it does required GitHub App checks. One that failed is named on the line and told to Claude, where the line read `blocked` and Claude heard nothing. One still pending reads `waiting on checks`, and no longer lets a draft read as passed.
