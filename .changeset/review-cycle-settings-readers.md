---
review-cycle: patch
---

The settings check no longer refuses a command that only reads a settings file because a writer's name appears among its arguments: `grep -c install .claude/settings.json`, `grep -n rm …` and `cat … | grep tee` now run, also behind a bare `env`, `time`, `nice`, `nohup`, `command` or `exec`. A redirect from such a command still counts as a write, and so does `sort -o` or `--output` into a settings file, which ran unchecked before.

Inside `eval`, `bash -c` or a command it cannot parse, the check now counts any `perl`, `ruby` or `php` command that names a settings file as a write, as it did `python` and `node`, since it does not follow their code: a `ruby -e` that rewrote `.claude/settings.json` from inside `eval` ran unchecked before.

Files changed by `rm`, `ln`, `touch`, `unlink`, `shred` (`gshred` too) or `sort -o` are now named in the note on files a Bash command changed, so their edits are routed through Edit and Write like the rest.
