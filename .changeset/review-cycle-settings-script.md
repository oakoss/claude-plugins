---
review-cycle: patch
---

A script run by its path and pointed at a settings file is now refused, as a language given one already was: `./scripts/fix.sh src.json .claude/settings.json`, `$HOME/bin/fix.sh …`, and the same behind `timeout`, `env`, `nice` or `sudo` could switch the gate off unchecked. A script counts when its own words name a settings file, `.claude` or the plugin store, or are built at run time from more than `$HOME`-style directories (`./fix.sh src.json "$T"`), so `./gradlew build && cat ~/.claude/settings.json` still runs. A tool written from `/` (`/usr/bin/sed`, Homebrew's Cellar, a nix store path) or under `node_modules/.bin` is still judged by its name, so `node_modules/.bin/prettier --check .claude/settings.json` runs. A script behind a wrapper the gate does not know, or run by `bash` or `eval`, is not read yet.
