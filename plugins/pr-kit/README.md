# pr-kit

A pull-request workflow toolkit for Claude Code with read-only feedback and workflow previews for Codex.

## Codex

Build the portable marketplace from the repository root. It contains the shared feedback reader and separate preview skills. Some hosts discover every skill directory in the original Claude package, including `ship` and `merge`.

If you previously installed `pr-kit@oakoss` in Codex, remove that copy with `codex plugin remove pr-kit@oakoss` before switching. Keep the generated directory available to Codex. Choose a fresh path for each build so removed skills cannot linger.

```sh
pnpm pack:openai "$HOME/oakoss-portable"
codex plugin marketplace add "$HOME/oakoss-portable"
codex plugin add pr-kit@oakoss-portable
```

In a new Codex session with GitHub CLI access, ask "What feedback is still open on this PR?" or supply a GitHub PR URL. The reader uses your existing GitHub permissions. For previews use Node, Git and the relevant read access in `gh` and `tm`.

| Codex skill | Preview |
| --- | --- |
| `preview-do-epic` | Dependency layers and held work for a mapped tm epic |
| `preview-fix-ci` | Failing, pending and external checks on a PR |
| `preview-fix-merge-conflicts` | Unmerged paths and the meaning of each side in this checkout |
| `preview-make-pr-easy-to-review` | Proposed PR description and reading order |
| `preview-ship` | Local branch changes, PR draft and proposed tm transitions |
| `preview-merge` | Allowed methods, stack dependencies and missing squash footers |
| `preview-release-check` | Version changes, release notes and consumed bump files |

Specify a PR number or use the current branch. For a release, omit the number
to look for a single open version PR. For ship, supply the local base ref when
it differs from the PR base or the default branch on `origin`. No fetch runs.
Review the base and head again before acting.

Previews leave tracker and review state alone. A mapped `Closes` item can be
proposed for `in_review`. A `Refs` item stays open. Check conflicting PR
footers before a squash. Reconcile tm only after the merge reaches the default
branch. Local review coverage remains unverified. Push, PR creation, merge and
release require separate consent outside these previews.

The remaining commands below require Claude Code.

With both CLIs installed, run `pnpm test:discovery` to check the Claude manifests and the skills and hooks Codex discovers in a temporary installation. This check runs without a model turn. ChatGPT discovery still needs verification in a fresh session.

## What it does

`pr-kit` covers a pull request's life: shipping a branch as one, merging it, running an epic to pull requests, checking a release before you merge it, reading reviewer feedback, resolving merge conflicts, making a diff easy to review, and driving CI to green. It works beside [`review-cycle`](../review-cycle):

- **`review-cycle`** — reviews the branch's work and lets a push publish only what a reviewer saw.
- **`pr-kit`** — the steps from that push to a merged pull request.

`ship` pushes and opens the pull request because asking it to ship is the request for both. With review-cycle installed, a push or pull request runs when your stop-before setting allows it, and otherwise the skill grants it from your words ("ship it") through review-cycle's `act_on` tool, asking you only when they do not cover it. `fix-ci` also pushes, deliberately so: getting CI green requires pushing, so invoking it authorizes committing and pushing each round. With review-cycle installed, the same rule decides each push, and "fix CI" asks for none, so fix-ci asks before each push unless the setting or a `do-epic` job already lets a push run. Every fix still goes through review first, and the loop stops after three rounds, or two on the same check. `merge` merges only what your message asked to merge, and with review-cycle grants it from your words through `act_on`, asking first when they do not name what merges, unless your setting merges unasked. `do-epic` commits, pushes and opens pull requests for one epic because the typed `/pr-kit:do-epic <id>` starts it as a job, and never merges. `make-pr-easy-to-review` rewrites history only after an explicit yes.

All skills are invoked as bare slash commands and take natural-language arguments — no flags.

## Skills

### `/pr-kit:get-pr-comments`

Resolves the active PR, fetches review and discussion comments, and returns one prioritized action list grouped by severity and actionability, plus any open questions. Read-only — it changes nothing. Feed its output into the fix-vs-defer policy to decide what to address inline.

### `/pr-kit:fix-merge-conflicts`

Resolves conflicts with minimal, correctness-first edits — preferring both sides when safe, otherwise the variant that compiles and preserves public behavior. Lockfiles are regenerated with the package manager, never hand-edited. Runs build/lint/relevant tests, then **stages** the resolved files and summarizes the decisions. Never commits, pushes, or tags.

### `/pr-kit:make-pr-easy-to-review`

Makes a PR easy to review without changing behavior: a TL;DR that matches the actual diff, core files separated from generated/mechanical ones, and risks/migration/rollout called out. Commit-history cleanup and force-push are **gated behind explicit approval**, planned first, and verified by comparing the tree before and after so a "cleanup" can never silently change code. If the PR is too large to make reviewable with notes, it recommends splitting instead.

### `/pr-kit:fix-ci`

Drives PR checks to green. Watches the check set with `gh pr checks` (the source of truth — it covers all attached checks, not just GitHub Actions), diagnoses the root failure, and applies the smallest safe fix. It calls the checks green only once every GitHub Actions run on the head commit has finished too, and hands back a run that waits for someone's approval. Each fix routes through `/review-cycle:review` before it is committed and pushed, so CI fixes are reviewed like any other change. Retries a flaky check once with evidence, and if a failure is unrelated to the PR and already green on the base branch, merges the base in rather than bloating the diff. Stops after three rounds, or two on the same check. Never bypasses hooks.

### `/pr-kit:ship`

Takes the current branch to a pull request. Say "ship it" to publish, or "push it" once one is open. It reviews and commits leftover work, merges in the default branch when behind, runs the project's full checks, or reuses a full run the conversation just saw pass on the same tree, and stops on a failure, pushes, writes the title and body, opens or updates the pull request, then updates the tracker items the branch finishes, and notes on each item the pull request and the Claude Code session that shipped it (`claude -r <id>`). A refused push, or a pull request that fails to open, stops it before any item is touched. Each tracker acts only on its own ids: beads items close (`bd close`, then the task graph is pushed), tm items move to `in_review` (merge closes them), and any other item, GitHub issues included, is left to its own integration. The body follows the repository's own `PULL_REQUEST_TEMPLATE.md` when there is one, else [`reference/pr-body.md`](reference/pr-body.md): a short lead, one line per change, the checks that ran and what they printed, and known issues. On an open pull request it revises the body in place to cover the whole branch, leaving what it cannot write again, since that body becomes the squash commit, and does so even when there is nothing new to push. It opens drafts, arms auto-merge, and adds agent attribution only when asked, and stops on a repository that is not yours. With [review-cycle](../review-cycle) installed its report ends by asking whether to merge, so a yes, granted through review-cycle's `act_on`, merges what it opened; with [pr-watch](../pr-watch) installed too it asks nothing then where pr-watch's `watches` tool says it will have Claude ask once the pull request is ready with nothing running or failed. A pull request pr-watch will not ask about (Wake Claude `off`, a resumed session) gets ship's question as before, a stack one question for the whole stack, and a draft none.

On a layer of a [github/gh-stack](https://github.com/github/gh-stack) stack, it merges nothing into the layer, offers `gh stack rebase --no-trunk` when a layer is missing commits from the one below, runs the checks on the top layer, then pushes every layer and opens each missing pull request with `gh stack submit`. It asks first when that would open pull requests for layers above yours, leaves new layers as drafts when any layer is a draft or you asked for drafts, and writes each new pull request's title, body, updated tracker items and known issues from that layer's own commits; on an update it revises your own layer's pull request the same way.

### `/pr-kit:merge`

Merges the pull request you asked to merge ("merge 47", "lets merge it") with the one merge method the repository allows, asking which when several are and you named none, and reports the merge commit and what is left. In a tm repository, once the default branch is current, it closes the items the merge finished with `tm git scan`. It stops on a closed or draft pull request and on one GitHub reports blocked, behind or conflicted, and asks before merging past a failing check that is not required. It never offers a merge itself, and passes `--auto` or `--admin` only when you asked for them.

Ask ahead of time ("merge 47 once CI is green") and you are asked once: it records your words with review-cycle's `act_on`, waits for checks with `gh pr checks --watch`, then for every GitHub Actions run on the head commit, and for anything else, such as a review, with pr-watch's `watch` tool, and merges when what you said to wait for has happened. It says what else holds the merge, such as a review, and asks you again only when somebody else has pushed since, a check failed, no checks appear, a run waits for someone's approval or may have run no job, or the merge takes stack layers you did not name. `/pr-kit:ship` asks nothing about a merge you already asked for.

On a [github/gh-stack](https://github.com/github/gh-stack) layer it merges with `gh stack merge`, which takes every unmerged layer below too, so it names them all and asks about them, and checks each of them is ready. "Merge the stack" merges every open layer, wherever you are checked out. A stack has no auto-merge and no `--admin`. It checks the number names no stack, since `gh stack merge` reads a stack's number first. It offers `gh stack sync` for the layers left open, and reports a sync that printed `Sync aborted`, since that exits 0. It leaves `gh stack modify` and `switch` to your terminal.

### `/pr-kit:release-check`

Reads the open release pull request (an oakum or Changesets version PR) before you merge it: each package's old and new version, its new changelog section rendered as it will read, and the pull request's checks, merge state and title. It flags what reads wrong once separate bump-file notes are joined into one release: two notes about the same change, a note leaning on a neighbour ("also", "this") that is now elsewhere, a later note that undoes an earlier one, and a claim the release itself makes stale. It also flags a manifest left on an old version and a bump file that landed after the pull request was built. Each finding is fixed in its bump file on the base branch, since the release workflow rebuilds the pull request. Report-only: it never merges, edits or pushes.

### `/pr-kit:do-epic`

Runs a beads (`bd`) or tm epic from one message to open pull requests: type `/pr-kit:do-epic cpl-x`, adding "as drafts" for draft pull requests. It uses the tracker the repository shows, tm for a `.config/tm.toml` and beads for a `.beads/` directory without one. It plans the epic's items into branches, one per unit that ships and reverts together, records the plan on the epic, then builds each branch in turn: implement, `/review-cycle:review`, commit. Independent branches become their own pull requests off the default branch; branches that depend on each other become a [github/gh-stack](https://github.com/github/gh-stack) stack, one layer each. It ships them with `ship`, drives CI with `fix-ci`, and ends with one report: each pull request with its items, CI state and review rounds, the items it shelved and why, deferred findings, questions, and the gate's refusals. It never stops to ask: an item it cannot finish is stashed (`do-epic <id>`) and left open, and a refused command stops only its branch. It needs review-cycle, whose gate starts a job only from the typed `/pr-kit:do-epic`, not "do epic <id>" in a message; it never merges, and the job ends at your next message that starts a turn. Branches build one after another in your checkout.

## Requirements

- **GitHub CLI (`gh`)**, authenticated — seven of the eight skills resolve a PR and read checks/comments through `gh`, and `merge` and `do-epic` need github/gh-stack only for a stack. `do-epic` also needs review-cycle, and `bd` or `tm` for the repository's tracker. `fix-merge-conflicts` is purely local and needs no `gh`.
- **`review-cycle`** is recommended but not required. When present, `fix-ci` routes fixes through `/review-cycle:review`; without it, `fix-ci` shows you each diff and waits for your OK before pushing.

## Relationship to other tools

Inspired by the PR-workflow skills in Cursor's `cursor-team-kit`, rewritten to be gate-aware and to fit the no-unreviewed-commit model that `review-cycle` enforces.
