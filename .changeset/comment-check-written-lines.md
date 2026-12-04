---
comment-check: patch
---

The comment-slop check now judges only the lines an Edit or Write wrote. It used to scan the whole file for its patterns, so editing any file that already held a matching comment, such as an old `Note:` or a vendored file's hedge words, brought the note back on every edit and told the agent to fix comments outside its task. An Edit is placed by reading the file before it runs, so the note names the edited line even when the same text appears elsewhere, covers every site of a `replace_all`, and judges the whole line when an edit changes part of a comment. Line numbers in the note are still the file's own. When the file can't be read before the edit, or the edit can't be placed in it, the check scans the whole file, as before.
