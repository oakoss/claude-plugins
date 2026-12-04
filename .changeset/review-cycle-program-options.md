---
review-cycle: patch
---

The gate now refuses git commands it let through with no check before, when git runs them as a program for another command:

- a command the gate refuses on its own, such as `git send-pack` or `git fast-import`, named by `git clone --upload-pack` or `-u`, `git ls-remote` or `git fetch-pack --upload-pack` or `--exec`, `git archive --exec`, `git -c core.sshCommand=…` or `-c remote.<name>.uploadpack=…`;
- under a program such as `env`, `nice`, `timeout` or `command`, a commit, push or refused command run by any of these, or by `git fetch --upload-pack`, `git submodule foreach` or `git difftool -x`.

An ordinary value, such as a path to `git-upload-pack` or an `ssh` command with its own options, still runs.
