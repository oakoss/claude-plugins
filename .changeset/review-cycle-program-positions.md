---
review-cycle: patch
---

The gate now finds the program a command runs past the wrappers that start it, such as `sudo -u bob`, `timeout 5`, `env -u X`, `nice -n 5`, `uv run`, `npx` and `xargs -I {}`, where it narrows a decision to that program. As a result:

- the settings check no longer refuses a read behind such a wrapper (`timeout 5 grep -c install ~/.claude/settings.json`);
- the note on files a Bash command changed now measures a script or `install` behind such a wrapper (`timeout 60 ./x.sh`).

Behind a wrapper the gate does not know (`caffeinate -i`, `doppler run --`, `mise exec --`), it still reads every word, so a commit, push, GitHub write or a language run on a settings file is still refused.
