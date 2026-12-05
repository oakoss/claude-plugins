---
review-cycle: patch
---

The gate now refuses a `gh` write that a language runs from its heredoc behind a wrapper that takes a word of its own, such as `uv run python - <<'EOF'`, `timeout 60 python3 -`, `env python3 -`, `nice python3 -` or `sudo -u bob python3 -`. These ran without asking before. Behind such a wrapper only the language's own heredoc is read, and only when the language is given `-`, so `nvm use node && cat <<'EOF' …` and `tee bin/node <<'EOF' …` still run.
