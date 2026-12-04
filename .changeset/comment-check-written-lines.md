---
comment-check: patch
---

The comment-slop check now judges only the lines an Edit or Write wrote. It used to scan the whole file for its patterns, so editing any file that already held a matching comment, such as an old `Note:` or a vendored file's hedge words, brought the note back on every edit and told the agent to fix comments outside its task. Line numbers in the note are still the file's own. When the written text can't be found in the file as written, the check falls back to the whole file, as before.
