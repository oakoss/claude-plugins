---
review-cycle: patch
---

The settings guard now refuses a write into a Claude settings file through `&>`, `1>`, `2>` or `1>&` inside `bash -c`, `sh -c` or `eval`, such as `bash -c 'echo {} &> ~/.claude/settings.json'`, which ran before. A command another shell runs is read as text, and that text check skipped any redirect after `&` or a digit. It now counts every redirect as a write except a descriptor copy (`2>&1`, `>&2`, `>&-`) or one to `/dev/null`, so `bash -c 'jq . ~/.claude/settings.json >&2'`, refused before, now runs, and `>& file`, which writes the file, is still refused.
