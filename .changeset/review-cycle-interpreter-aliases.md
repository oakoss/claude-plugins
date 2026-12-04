---
review-cycle: patch
---

The gate now refuses commits and pushes hidden in code that another program runs, which it let through with no check before:

- an inline alias to a commit, push or refused command (`eval 'git -c alias.ci=commit ci -m x'`) in code run by `eval`, `bash -c`, `sh -c`, a piped shell, `env -S`, `awk`, `sed`, `xargs` feeding a shell, `git submodule foreach`, `git bisect run`, `git difftool -x` or `git fetch --upload-pack`;
- the git commands the gate already refuses on their own (`git send-pack`, `http-push`, `fast-import`, `filter-branch`, `subtree push`) in code run by `eval`, a piped shell, `env -S`, `awk`, `sed`, `xargs` feeding a shell, `git submodule foreach`, `git bisect run`, `git difftool -x` or `git fetch --upload-pack`, and all but `subtree push` behind an environment prefix such as `GIT_DIR=.git`.

`git pull --upload-pack` running one of these, which the gate checked only as a pull, is now refused too. Text git or `xargs` only reads is unchanged: a branch, path, message or grep pattern that only names one of these commands still runs. An oracle that runs each generated command against a real repository found the first of these; it now runs with the tests.
