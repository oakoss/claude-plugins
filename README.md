# Oak OSS — Claude Code plugins

Curated [Claude Code](https://code.claude.com) plugins published by [Oak OSS](https://github.com/oakoss).

## Available plugins

| Plugin | Description |
| --- | --- |
| [`review-cycle`](./plugins/review-cycle) | Automated multi-agent code review cycle that spawns reviewers in parallel (plus Codex when available), applies fixes per CLAUDE.md policy, lets a push publish only content a reviewer saw, and asks before a push, pull request, merge or release your stop-before setting does not allow, granting it from your own words. |
| [`pr-kit`](./plugins/pr-kit) | Pull-request workflow toolkit: ship a branch as a pull request, merge it, run an epic to pull requests, check a release before merging it, summarize review feedback, resolve merge conflicts, make diffs reviewable, and drive CI to green, reviewing each change before it is pushed. |
| [`pr-watch`](./plugins/pr-watch) | A line above the prompt for each pull request Claude opens, merges by number, or is asked to watch, showing its GitHub workflows with a progress bar, then ready to merge, the failing job, or what blocks it, and telling Claude the same without being asked. |
| [`session`](./plugins/session) | Titles each Claude Code session after the git branch it works on, so its terminal tab and the /resume list name the work, and keeps a name you gave it. |
| [`comment-check`](./plugins/comment-check) | Flags comment slop in each file the agent writes, right after the Edit or Write, and tells it to fix the comments before it carries on. |

`prose` was retired on 2026-10-31: Claude Code's Concise output style and review-cycle's `de-slopify` cover what it did. If you installed it, remove it with `claude plugin uninstall prose@oakoss`.

## Install

Add this marketplace to your Claude Code, then install any plugin from it:

```bash
claude plugin marketplace add oakoss/claude-plugins
claude plugin install review-cycle@oakoss
```

To upgrade later:

```bash
claude plugin update review-cycle@oakoss
```

## Local development

Clone and load a plugin directly without installing:

```bash
git clone https://github.com/oakoss/claude-plugins
cd claude-plugins
claude --plugin-dir ./plugins/review-cycle
```

Use `/reload-plugins` inside Claude Code to pick up edits without restarting.

## Repository layout

```text
claude-plugins/
├── .claude-plugin/
│   └── marketplace.json     # marketplace manifest
└── plugins/
    └── review-cycle/        # the plugin itself
        ├── .claude-plugin/
        │   └── plugin.json
        ├── skills/
        ├── hooks/
        ├── reference/
        ├── CHANGELOG.md
        ├── LICENSE
        └── README.md
```

## Contributing

See [`AGENTS.md`](./AGENTS.md) for plugin authoring conventions used in this marketplace.

## License

MIT — see [`LICENSE`](./LICENSE). Each plugin may have its own license; see the plugin's `LICENSE` file.
