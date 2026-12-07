---
review-cycle: patch
---

Every refusal of a commit or push now ends with an action that clears it. Many used to end with the same advice to run the commit as its own command, which could not help when the problem was a directory, an option or an argument, and talked about a commit when only a push was involved. Now:

- The general advice names a push as well as a commit: run the commit or push as its own command, optionally after a first `cd <path>`, `git add …` and read-only git commands.
- A directory written with `~` or a variable (`cd ~/x && git push`, `git -C "$REPO" push`) is told to spell the path from `/`, since the gate reads `~` as built at run time.
- A `cd` after the first command is told to come first; git commands in different directories, to share one; two pushes, or a commit beside `git tag` or `git gc`, to run as separate commands.
- `git add` with a variable or `--pathspec-from-file` beside a commit is told to name its paths or run on its own first; `git add -p`, to name its paths; `git add` before a revert, to run first.
- `GIT_SSH_COMMAND` and other `GIT_*` settings are told to use `git -c <key>=<value>`; `--git-dir`, to use `git -C <path>`.
- `git am` and `git subtree push`, which the gate cannot judge, are told to hand the command to you.
- A `gh pr merge` or `gh stack` command with arguments from a variable is told to write them out, and a misspelled `gh stack` command to check the spelling.

Five refusals also named the wrong cause and now name the right one: a commit beside `git tag` was called "more than one command that commits", `GIT_SSH_COMMAND` was said to change what git commits, a tag or stash message mentioning `git push` was described as git running one (it is still refused, now saying to reword the message), `xargs` staging files was said to run a commit, and a command the shell cannot parse gave no advice.
