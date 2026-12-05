---
review-cycle: patch
---

The gate now refuses a `gh` command that merges, approves, comments, releases, opens a pull request, updates or reverts one, or pushes a stack, when another program runs it as code it is given: `bash -c`, `sh -c`, `eval`, a `python -c` or `node -e` one-liner (a `subprocess` argument list included), or a shell or a language reading it from a heredoc or a pipe (`python3 - <<'EOF'`). Such a command ran without asking before, whatever your stop-before setting. The refusal says to run the `gh` command itself, written out, which the gate then reads and asks about as usual. Shell code is read as the same command written out would be, so under `bash -c`, `sh -c` or `eval` a `gh` command that only reads still runs, `--help` and `gh api -X GET` included. Text that only names a `gh` command in a data command's words (`rg 'gh pr merge'`, a comment body) runs too, and a wrapper such as `sudo`, `doas`, `find` or `uv run` is judged by the program it runs.
