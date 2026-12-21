# comment-check

Flags comment slop in each file the agent writes, right after the Edit or Write, and tells it to fix the comments before it carries on.

## What it does

After every Edit and Write, it scans the file for high-confidence comment slop: section markers, restate-the-code phrasings, hedge prefixes, ticketless TODOs, hedge words and change-history narration. It also checks the comment density of the text just written: 4 or more comment lines making up 30% or more of a code edit. A Write's shebang and leading header comment block are exempt, since a new file's header is not narration. On a hit it adds a directive to the tool result, naming the file and the lines, that tells the agent to fix the comments with a follow-up Edit before continuing.

It never blocks a call: the write has already happened. It scans only files inside a git repository, and when git cannot run, the agent is told the scan was skipped. Prose files (`.md`, `.txt`, …) are skipped, since `#` is a heading there, and comment-carried config formats (`.yml`, `.toml`, …) are exempt from the density check. Files over 1 MiB, binaries, and generated directories such as `node_modules` and `dist` are not scanned.

An edit made through Bash (`sed -i`, a redirect, a script) is not scanned.

## How it works

A hooks module (`hooks/register.ts`) wraps the `Edit` and `Write` tool calls. After the tool runs, it finds the repository with `git rev-parse --show-toplevel`, reads the file, and checks it with the patterns in `hooks/slop.ts`.

## Install

```bash
claude plugin marketplace add oakoss/claude-plugins
claude plugin install comment-check@oakoss
```

## Requirements

Claude Code with mods (2.1.287 or newer) and `git`.

## Local Codex installation

From this repository, use an unused directory for the marketplace. The hook needs
`git` and Node with native TypeScript support on PATH. Tested with Codex CLI 0.179.0.

```bash
pnpm pack:openai ./local-marketplace
codex plugin marketplace add "$PWD/local-marketplace"
codex plugin add comment-check@oakoss-portable
```

Review the plugin hooks in `/hooks`. For local `apply_patch` calls, Comment Check
compares each file with its pre-edit contents and reports new comments at their
final line numbers. Moves use the original file as the baseline. A missing
snapshot skips that file. The hook never edits files or blocks the patch.

Temporary copies under `$CODEX_HOME/comment-check` are scoped to the workspace,
session, turn and call. The post hook removes the call's copies. Stop and Interrupt
clear the turn if a failed patch never returns a result. SessionEnd clears the
session.

After a forced shutdown, the next local patch in the same workspace removes
snapshots older than 24 hours if every recorded Codex process for their session
has exited. The current session is exempt. Missing ownership records, an
unrecognized parent process or an inconclusive liveness check leave copies in
place. Cleanup runs on demand, so copies can remain longer than 24 hours.
