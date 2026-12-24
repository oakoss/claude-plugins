---
name: ship
description: Publish the current branch as a pull request, or update its open pull request. Reviews and commits leftover work, runs the project's checks, pushes, updates the branch's finished tracker items, and writes the title and body from one template. Use when the user says "ship it", "let's ship", "ship", or "push it".
---

# Ship

Take the current branch to a pull request in one pass. "ship it" publishes, "push it" updates an open pull request. Nothing here merges, arms auto-merge, or marks a draft ready unless the user asked for that in so many words.

Run every command that writes, pushes, or closes as its own Bash call. A gate such as review-cycle's refuses a push joined to other commands, and a refusal is never retried in another shape: report it and stop. review-cycle's gate grants a step only through its `mcp__review-cycle__act_on` tool: a push or pull request runs when their stop-before setting allows it, and otherwise the gate refuses and names the step. Then call act_on with the words of the user's message that ask for it ("ship it", "push it"), verbatim, as `quote`, and that step, and run the command again once it grants; when act_on says their words do not cover it, ask them in your own words, end your turn, and call it again with their answer.

## 1. Orient

```bash
git status --porcelain
git branch --show-current
gh api user --jq .login
gh repo view --json owner,viewerPermission,defaultBranchRef,isFork,nameWithOwner,squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed
gh pr view --json number,url,state,isDraft,title,body,headRefOid,closedAt
gh stack view --json
```

- **Default branch:** `defaultBranchRef.name`. It may be `main`, `master`, or anything else; use what it says.
- **Not this skill's branch:** stop when the current branch is the default branch, or a release or dependency branch (`version-packages`, `*/version-packages`, `changeset-release/*`, `renovate/*`, `dependabot/*`), or the work is a `chore(release)` change. Those are opened by their tools.
- **Not the user's repository:** proceed when the owner is the user's own login or `viewerPermission` is `ADMIN` or `MAINTAIN`, and `isFork` is false, since a fork's pull request goes to someone else's project. Otherwise stop before pushing, and tell the user the project's contribution and AI policy decide what a pull request may contain, and that this skill writes for their own repositories.
- **Path:** pick it from the request and the pull request's state.
  - `gh pr view` exits 1 with `no pull requests found`: the **publish** path on "ship it". On "push it" there is nothing to update, so ask whether to publish.
  - An open pull request: the **update** path, whichever phrase the user used.
  - A merged or closed one: stop and ask, unless the name was reused for new work. It was when all three hold: the branch is no stack layer (see **Stack**, below); `git merge-base --is-ancestor <headRefOid> HEAD` exits other than 0 (1, or 128 when that commit is not here); and every commit `git log --format=%aI origin/<default>..HEAD` lists was authored after the pull request's `closedAt`, compared as times, since a rebase keeps the earlier work's author dates. Then rename the local branch for its commits (`git branch -m <type>/<short-description>`) to a name `gh pr list --head <name> --state all` lists no pull request for, and use it as `<branch>` from here on. Say so in the report, and go on as for no pull request found; on "push it", ask whether to publish before renaming.
  - Any other failure of `gh pr view`: stop and show it.
- **Stack:** when `gh stack view --json` exits 0 and one of its `branches` has `isCurrent: true`, the branch is a layer of a github/gh-stack stack: follow **Stack path**, below, on publish and update alike. Three answers mean an ordinary branch: an exit 2 that prints `is not part of a stack`, a listing with no current layer (the branch is a stack's trunk), and gh refusing `stack` because gh-stack is not installed. Any other failure, such as `failed to load stack state`, may be a stack it cannot read: stop and show it.

## 2. Commit leftover work

When `git status --porcelain` shows changes, commit each logical group in the repository's message style. Never bypass hooks.

Then review what the push would publish. When review-cycle's `mcp__review-cycle__status` tool exists and lists `uncovered` paths, invoke `/review-cycle:review` via the Skill tool: it reviews the branch from where it left the default branch and folds its fixes into the commits not yet pushed. Without review-cycle, show the user the diff and wait for their OK.

## 3. Check

Bring the branch current with the default branch when it is behind, by merging, since rebasing a pushed branch would force a force-push:

```bash
git fetch origin <default>
git rev-list --count HEAD..origin/<default>
git merge origin/<default>
```

Run only the merge when the count is above zero. On a conflict, stop with the merge in progress and offer `/pr-kit:fix-merge-conflicts`, or `git merge --abort` to back out. A merge that resolved conflicts publishes the resolution: when review-cycle's status then lists `uncovered` paths, review again before pushing.

On the stack path, run the fetch and the count against the trunk, skip the merge, and check as **Stack path** says.

Then run the project's full checks: the commands its `AGENTS.md` or `CLAUDE.md` names for "done", else its pre-commit and CI configuration, else `package.json` scripts. Typically: the test suite, typecheck, lint, format check, and any validator or bump-file check the repository uses. Run each check unpiped and read its exit code: piped into `tail` or `head`, `$?` is that command's status, not the check's. For a long log, send it to a file (`<check> >| <log> 2>&1; echo $?`, where `>|` overwrites under `noclobber`) and read the file's end. On any failure, stop and show its output; shipping waits for a fix. Keep each command and the line it printed (counts, exit status): the body's Verification section is written from these, not from memory.

- **A run already seen:** skip the run only when this conversation saw the same full set of checks pass on the tree now at HEAD, and the merge above brought nothing in. The tree is the same when `git status --porcelain` is empty and `git rev-parse HEAD^{tree}` prints the tree recorded when that run passed: that command's output on a clean tree then, or the `worktreeTree` that review-cycle's `mcp__review-cycle__status` tool reported. A partial run, a run on another tree, or one whose tree was not recorded counts as none. Verification then quotes that run and says it was reused. CI runs every check again after the push. On the stack path nothing is reused: its checks run on the top layer, and its merge never runs.
- **Left to CI:** a check the project runs only in CI, such as a browser suite, is named in Verification as left to CI.

## 4. Push

```bash
git push -u origin <branch>
```

On the stack path, push as **Stack path** says instead.

On the update path, when `git rev-parse HEAD` prints the pull request's head, read again now with `gh pr view <number> --json headRefOid --jq .headRefOid`, there is nothing to push: skip the push and go on, so the body is still revised for the branch. Any other HEAD, a branch behind its pull request included, pushes, and a refusal still ends the ship.

A refused push ends the ship here, before any item is closed.

## 5. Update finished tracker items

List the work items the branch's commits name:

```bash
git log --format=%B origin/<default>..HEAD | grep -E '^(Closes|Fixes|Refs)\b' | sort -u
```

An item the branch finishes goes in the body's `Closes` lines: every `Closes` or `Fixes` item, and a `Refs` item only when this branch completes it, such as the bead the work was started for. Every other `Refs` item stays a `Refs` line, open. Beads ids (`abc-x1y2`), GitHub issues (`#42`), and other trackers' keys (`ENG-123`) all follow the same rule.

Run each tracker's update only once step 6 has the pull request open, so a refused or failed `gh pr create` leaves no item closed. Each tracker the repository shows acts only on its own items, and on the update path only on items the publish did not:

- **beads** (a `.beads/` directory), on beads ids: close each item, then push the task graph when a remote exists. When `bd dolt remote list` lists nothing, skip the push and say so in the report, since `bd dolt push` with no remote exits 0 having pushed nothing:

  ```bash
  bd close <id> --reason "<one line: what shipped>"
  bd dolt remote list
  bd dolt push
  ```

- **tm** (a `.config/tm.toml`), on keys of its Project (`OT-303`): move each item to review; tm closes it once its commit reaches the default branch, which the merge skill runs `tm git scan` for:

  ```bash
  tm move <id> in_review
  ```

- **any other item**, GitHub issues included: leave it to its tracker's own integration, and say so in the report. GitHub issues close themselves when the pull request merges.

On the stack path, list and update the items per layer, as **Stack path** says.

## 6. Write the pull request

Read `${CLAUDE_PLUGIN_ROOT}/reference/pr-body.md` and write the title and body by it. Then look up the repository's own template and recent titles, from the repository root. The listing is the result: `find` exits 1 when `.github` or `docs` is missing.

```bash
find .github . docs -maxdepth 1 -iname 'pull_request_template*' 2>/dev/null || true
gh pr list --state merged --limit 20 --json title
```

- **Repository template first:** read every file or directory the `find` lists; it sets the headings. Fill its headings and handle its comments by the reference's rules. From a directory of templates, use the one named for the change (`bug.md`, `feature.md`), and ask when none clearly fits.
- **Title convention:** match the form of the merged titles.
- **Title check:** when the repository lints commit messages (a `commitlint` config), run its linter on the title before using it; the title becomes the squash commit's subject.
- **Known issues:** when the `mcp__review-cycle__ledger` tool exists, read it for the branch's changed files (`git diff --name-only origin/<default>...HEAD`) and list the entries dated on or after the branch's first commit. Add what this conversation deferred that the ledger lacks. On the stack path, read it per layer, over that layer's range.
- **Review:** when the `mcp__review-cycle__status` tool exists, call it with `branch: true` after the push and write the Review section from its `branch` field by the reference. When `branch` holds an `error`, leave the section out and say why in the report. On the stack path, call it for each layer it writes, with `branch` set to that layer's name.
- **Attribution:** none, unless the repository's template or contribution guide asks for disclosure, or the user does. Then disclose in the slot the repository names.

Write the body to a file in the scratchpad and pass it with `--body-file`.

**Publish path:**

```bash
gh pr create --base <default> --head <branch> --title '<title>' --body-file <file>
```

Quote the title as **Single quotes** in the Stack path says. Add `--draft` only when the user asked for a draft. When the user asked for auto-merge, arm it after creating, with the repository's merge method.

**Update path:** revise the body by the reference's **Revising a body**, so it covers the whole branch rather than gaining an appended note: the new changes join Changes, step 3's runs replace their own results in Verification, and Known issues is current. Change the title only when the branch's scope outgrew it.

```bash
gh pr edit <number> --body-file <file>
```

On the stack path, write each layer's pull request as **Stack path** says instead.

**Session note:** when step 5 updated items in this run and `echo "$CLAUDE_CODE_SESSION_ID"` prints an ID, note on each one the pull request and the session that shipped it, so the item leads back to that session, with its tracker's note command, then push the task graph again when step 5 pushed it:

```bash
bd note <id> "shipped in #<number> from session $CLAUDE_CODE_SESSION_ID (claude -r $CLAUDE_CODE_SESSION_ID)"
bd dolt push
tm comment <id> "shipped in #<number> from session $CLAUDE_CODE_SESSION_ID (claude -r $CLAUDE_CODE_SESSION_ID)"
```

The note is plain text. `claude -r` resumes the session until Claude Code's cleanup deletes it after `cleanupPeriodDays` without use.

## 7. Report

The pull request URL, the items step 5 updated and how, what **Revising a body** says to tell the user, and anything the checks or review left for the user. Merging is theirs to ask for.

A pull request whose merge the user already asked for ("ship it and merge once green") gets no merge question: say it merges once what they are waiting for has happened, and invoke `/pr-kit:merge` via the Skill tool, whose **Asked ahead of time** section records the request and waits. When act_on says their words do not cover it, as when they named no pull request because none was open yet, ask once, naming it. The rest of this step is about the others.

When pr-watch's `mcp__pr-watch__watches` tool exists, call it. When its answer says of every pull request the report names that pr-watch wakes you to ask about its merge, and none is a draft or a stack layer, ask nothing now: pr-watch wakes you once each is ready to merge with nothing still running or failed, and a yes given now could merge it before a reviewer the merge does not wait on has finished. End the report by saying you will ask about merging once it is clean.

Otherwise, when review-cycle's `mcp__review-cycle__act_on` tool exists, end the report by asking in your own words whether to merge, on a line of its own, so a "yes" answers it: review-cycle grants a merge only from the user's answer. Ask one question for every pull request the report names as opened or updated that is not a draft, and none when every one is a draft. Name each as `<nameWithOwner>#<n>`, in the question and in act_on's `pulls`, a list, since the report's URLs make a bare number read as another repository's. When they answer, call act_on with their words and step `merge`, and `method` when the repository allows only one merge method; for a stack, step `stack` with its top layer.

## Stack path

For a layer of a github/gh-stack stack, these replace the merge in step 3, the push in step 4, and the pull request commands in step 6, and scope steps 5 and 6 to each layer. Every other step runs as written. Read two things from step 1's `gh stack view --json`:

- `trunk`, the branch the bottom layer merges into. It stands for `<default>` in every step, and may be another branch than the repository's default.
- `branches`, listed from the bottom up. Each has a `name` and a `needsRebase`, and a `pr` with its `number` once it has a pull request. The view does not say whether a pull request is a draft.

Each layer's own work is its range: `<layer below>..<layer>`, with `origin/<trunk>` below the bottom layer.

**Check.** Merge nothing into a layer, since a merge commit in one layer lands in every layer above it. After step 2's commits, read `gh stack view --json` again. A layer with `needsRebase: true` lacks commits of the layer below it (only the layer directly above a new commit is flagged), so stop, tell the user, and offer `gh stack rebase --no-trunk`, which rebases each layer onto the one below without moving the stack onto the trunk; the push after it forces every layer with a lease. Once it completes, ship again from step 3; when it stops on a conflict, show it and offer `gh stack rebase --continue` after the user resolves it, or `gh stack rebase --abort`. When the bottom layer is behind the trunk, say so in the report and offer `gh stack sync`, which rebases the stack onto the trunk and pushes it; run it as its own Bash call with nothing before it, and when it runs, read its output, since a diverged stack prints `Sync aborted` and exits 0 having changed nothing. Run step 3's checks on the top layer, which holds every layer's changes: when the current branch is another layer, check out the top with `gh stack top` and run them there, then return with `git checkout <branch>` whether they pass or fail, before stopping or going on.

**Push.** A layer with no `pr` is a new layer, and this ship opens its pull request. When any layer is new, the current one or one below it included, name every new layer and ask before pushing, since they may still be in progress: say which layers get a new pull request ("This opens pull requests for `three` and `four`."), then end the reply with a question naming each, on a line of its own ("Ship `three` and `four`?"), since a bare yes is read against that last line alone. With review-cycle, when they answer, call `mcp__review-cycle__act_on` with their words, step `stack-submit`, and the new layers the question named as `branches`, so the one answer covers the push, each of those layers' pull requests and the submit; pushing layers that all have a pull request needs no question. On a no, stop before pushing: `gh stack submit` opens a pull request for every layer without one, so tell the user they can run `gh stack submit` in their own terminal and deselect those layers in its editor. Then push every layer, open each new layer's pull request, bottom up, and link them into the stack:

```bash
gh stack push
gh pr create --base <layer below> --head <layer> --title '<title>' --body-file <file>
gh stack submit --auto
```

- **Titles from the start:** write each new layer's title and body, by **Tracker items and pull requests** below, before its `gh pr create`. A check that lints the title runs when the pull request opens, and `gh stack submit --auto` would title a layer of several commits by its branch name. `<layer below>` is the trunk for the bottom layer.
- **Single quotes:** put every `--title`, in `gh pr create` and `gh pr edit` alike, in single quotes, so a backtick or `$` in it stays text; double quotes would run a backtick as a command. A single quote in a title is written as `'\''`, as in `--title 'fix(x): don'\''t ask twice'`, never read back from a file with `$(cat …)`: the gate cannot read a command built at run time, so a layer's pull request would ask again.
- **Already open:** before a new layer's `gh pr create`, run `gh pr list --head <layer> --state open --json number,baseRefName`: a layer it lists has its pull request, whatever the view says, so open none for it. When that pull request's base is not the layer below, `submit` leaves it out of the stack, so set it first with `gh pr edit <number> --base <layer below>`.
- **Drafts:** add `--draft` to a new layer's `gh pr create` only when the user asked for drafts. `submit` leaves every pull request's draft state as it is.
- **No editor:** `gh stack submit --auto` keeps `submit` from opening its editor when a terminal is attached.
- **Alone:** run `gh stack push`, each new layer's `gh pr create` and `gh stack submit` each as its own Bash call with nothing before it, not even a `cd`: the gate can refuse a stack push that runs beside other commands, and the grant covers a layer's pull request only when its `--head` is read from a command run alone.
- **A stop partway:** when a `gh pr create` fails, or the user says no to a question the gate asks after the push, stop before `submit`, which would open a layer without a pull request under a made-up title. Say which layers are pushed, which have a pull request, that those pull requests are not in the stack until `gh stack submit --auto` runs, and which tracker items moved. Once every new layer has its pull request, `gh stack submit --auto` finishes the ship.
- **Its output:** `submit` exits 0 after a warning, so read every line: any line starting `⚠` or `✗`, or a non-zero exit, ends the ship there; say which layers it pushed, since those stay pushed, and which pull requests are open but not in the stack. When two or more layers have a pull request, the stack is linked only when a line starting `✓` says the stack was created, updated or linked, or is up to date (`✓ Stack updated on GitHub with 4 PRs`, `✓ Stack with 4 PRs is up to date`), not `✓ Pushed and synced` alone; without one, report the pull requests as open but not in the stack, and quote what `submit` printed instead. A stack of one layer has nothing to link and prints no such line. It prints `Created PR #<n> (<url>) for <branch>` only for a layer ship did not open: a pull request the user did not agree to, a draft titled from its commit or its branch name. Tell them, and ask whether to keep it: on a no, offer to close it; on a yes, write its title and body by **Tracker items and pull requests**.
- **A gate refusal:** `gh stack push` and `submit` force every layer they push with a lease, and a stop-before setting can still ask, as for a pull request of a layer the question did not name. When the gate refuses any of these commands, ask the user as the refusal says, and grant it with act_on from their answer; run `submit` only once every new layer has its pull request.

**Tracker items and pull requests.** The layers to write are the new ones, each before its `gh pr create`, and on the update path the current layer too. Name in the report every other layer whose commits the push changed: its Verification is from before the push. For each layer you write, over that layer's range alone:

- Run step 5's listing (`git log --format=%B <range>`), so each layer's pull request updates only what that layer finishes. Run its update, and step 6's session note with that layer's number, only once that layer's pull request is open.
- Read Known issues from the ledger for that range's changed files (`git diff --name-only <layer below>...<layer>`).
- Write its title and body by the reference. Verification names the top layer as where the checks ran.

A layer that already has a pull request is revised by the reference's **Revising a body**:

```bash
gh pr edit <number> --title '<title>' --body-file <file>
```
