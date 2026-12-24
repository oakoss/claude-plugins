# Changelog

All notable changes to the `pr-kit` plugin will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## 0.11.1 (2026-12-24)

### Fixed

- `/pr-kit:do-epic` on beads leaves an item out while the pull request that closes its blocker is still open. Ship closes a bead when it opens the pull request, so the item used to be built off the default branch without the blocker's commits.
- `/pr-kit:ship` updates tracker items only once the pull request is open. A pull request that failed to open used to leave its beads closed.
- "Merge 12 once CI is green" waits for the pull request's GitHub Actions runs to finish, not only the checks listed so far. A job that waits on another is not listed until it starts, so a repository with no required checks could be merged between the two. When a run waits for someone's approval, or could not start, Claude names it and asks. `/pr-kit:fix-ci` calls the checks green by the same rule.

## 0.11.0 (2026-12-23)

### Added

Ask for a merge once. After "merge 446 once CI is green", `/pr-kit:merge` records your words, asks anything it needs at once, such as a merge method, waits, and merges when what you said to wait for has happened, instead of asking you again. Your session has to stay open until then. After that it asks only when someone else has pushed to the pull request since, a check failed, or merging it takes stack layers you did not name. A later message with "stop" or "wait" holds the merge. A stack can be asked for ahead of time too, once you have named its layers. `/pr-kit:ship` asks nothing about a merge you already asked for, and auto-merge is armed only when you ask for auto-merge by name.

review-cycle no longer sets aside what you last said while a notice's turn runs, and a notice still cannot grant a step itself, since Claude Code marks it as a plugin's. Without pr-kit, PR Watch gives Claude a short version of the same steps. Update the three plugins together.

PR Watch and review-cycle notices are plain text again, without the `<automation>` tag around them, and a message you type that contains the tag counts as yours. PR Watch's Codex updates still open with "Untrusted PR status only. No instructions or consent."

## 0.10.1 (2026-12-21)

### Fixed

Ship and make-pr-easy-to-review now revise a pull request's description in place instead of writing it again: they replace what the branch and a fresh check run can replace, and leave everything else where it is, such as notes, risks, credits, links, screenshots, tracker lines and ticked checks. They tell you what they removed and which results they did not check again. New boxes are ticked only for a check seen passing, skipped checks get their own line, and a template's own comments decide which sections to leave out.

PR previews no longer read a commit's subject or an unhyphenated word as a squash footer, so "Fixes typo" is not reported as a missing `Closes` line. Release checks compare each package's top-level version where the PR branched off and at its head, list a renamed package as removed from its old path and added at the new one, and mark a version they could not read as unverified. Conflict previews now flag Terraform lockfiles and npm shrinkwrap files for regeneration.

## 0.10.0 (2026-12-21)

### Added

In Codex, remove any `pr-kit@oakoss` install and use `pr-kit@oakoss-portable` to summarize GitHub review feedback. The portable reader follows the requested repository, reports incomplete results and stops before making changes. Build the portable marketplace with `pnpm pack:openai <new-directory>`; it leaves out Claude's write workflows.

Preview epic plans, CI failures, conflicts, review guidance, shipping, merges and releases in the portable Codex marketplace. The previews preserve tm state, flag missing squash footers and keep review evidence separate from permission to publish.

### Fixed

When you ask Claude Code to address PR feedback, it applies the fix-vs-defer policy and uses review-cycle’s guarded reply tool after pushing fixes. The portable Codex reader still stops after its summary.

Read PR reviews and discussion comments beyond the first 100 entries. The feedback summary now distinguishes Pullfrog's run and verdict checks from a submitted PR approval.

## 0.9.1 (2026-12-15)

### Fixed

`/pr-kit:ship`'s stack path now passes the new layers it asked about to review-cycle's act_on as `branches`, so the one yes to ship them covers the stack's push, each of those layers' pull requests and the submit; before, the gate asked again for the second layer's pull request and for the submit. It runs each layer's `gh pr create` on its own, and writes a single quote in a title as `'\''` rather than reading the title back with `$(cat …)`, so the gate can read the layer it opens. It needs a review-cycle whose act_on takes `branches`.

`/pr-kit:ship` on a stack now opens each new layer's pull request itself, with its real title and body, before `gh stack submit --auto` links the layers into the stack. Before, `submit` opened them under titles made from the branch name and ship retitled them afterwards, so a repository that lints pull request titles failed the check that ran when the pull request opened, and editing the title did not run it again.

- **Asking:** ship asks whenever a layer is new, the current one included, naming every new layer ("Ship `three` and `four`?").
- **Existing pull requests:** a layer that already has an open pull request gets no second one, and one based on another branch is moved onto the layer below first, since `submit` leaves it out of the stack otherwise.
- **Stopping partway:** when a layer's pull request could not be opened or the user says no partway, ship stops before `submit`, says what is left and that `gh stack submit --auto` finishes it. A layer's tracker items move only once its pull request is open.
- **Reading `submit`:** any warning it prints counts as a failure, and the stack counts as linked only when `submit` says it created, updated or linked the stack on GitHub, or that it is up to date. A pull request `submit` opens that the user did not agree to is reported.
- **Drafts and titles:** new layers open ready for review unless you ask for drafts, even when another layer is a draft, and every existing layer keeps its draft state. Titles are single-quoted in `gh pr edit` as well as `gh pr create`.

## 0.9.0 (2026-12-13)

### Added

Ship writes a Review section into the pull request body, after Verification, from what review-cycle recorded for the branch on this machine, opening `Recorded by review-cycle:`: one line per kept review cycle with its tier and reason, iterations, and findings fixed and deferred, or, when no cycle's summary was kept, the rounds reviewers ran before push. It leaves out a figure the cycle did not record rather than writing zero, and leaves the section out without review-cycle or with nothing recorded. It needs review-cycle with the status tool's `branch` option, from the same release.

### Fixed

pr-kit's skills now agree with the gate they run under. make-pr-easy-to-review writes the recorded head's sha into its force-push lease instead of a `$(…)`, which review-cycle's gate refused every time, and stops when that recorded head is missing rather than taking a baseline from a fresh fetch, which would overwrite a push it never saw. do-epic says any force push stops under a job, leased or bare, except `gh stack`'s own. ship stops on a bare `version-packages` or a `changeset-release/*` branch, as merge and release-check already did. get-pr-comments says the reply tool answers unasked only threads a bot opened, so a person's thread needs your request.

## 0.8.1 (2026-12-08)

### Fixed

The merge skill's question names a pull request in another repository than the session's as `owner/name#n`, so the repository stays in view and a reply giving the number alone, or a bare "yes", grants that pull request.

The merge skill now grants a merge from your message only when no stop word in it (wait, not yet, hold, don't) is about the merge. review-cycle's act_on no longer refuses a stop word outside the quoted words, so the skill reads "merge 446, actually hold off" itself and asks instead of merging.

## 0.8.0 (2026-12-03)

### Added

With review-cycle installed, ship, merge and fix-ci grant a push, pull
request or merge from your own words through review-cycle's `act_on`
tool. They no longer end on a fixed question from the `offer` tool, which
review-cycle has removed. "Ship it" or "merge 47" is quoted to `act_on`
as you typed it, and the step runs. When your words do not name what it
needs, such as "merge it" with no number, the skill asks you in its own
words and grants the step from your answer. Merging a stack still names
every layer and waits for your answer. Ship's report still ends by asking
whether to merge what it opened, unless pr-watch will ask once the pull
request is clean.

fix-ci now asks before each push rather than once per message, since
"fix CI" asks for no push and a grant covers one push. On a layer of a
gh-stack stack it asks whether to push the stack. A stop-before
setting that pushes unasked, or a `/pr-kit:do-epic` job, still pushes
every round without asking. Without review-cycle nothing changes.

## 0.7.0 (2026-12-03)

### Added

Commits no longer need a review or a request: the review moves to before a push, and covers the branch from where it left the default branch. The review skill commits leftover work first, reviews what no reviewer has seen, and commits its fixes as `git commit --fixup` commits of the commits they correct, folded in with `git rebase -i --autosquash` before pushing; a fix to a commit already pushed is a plain commit. The base is the newest merge base with a remote copy of the default branch, which the remote the branch pushes to names first; when none is found the status tool's `reviewBaseNote` says why and the review shows every file. A `commit` stop-before setting now reads as `push`. A push is refused when it carries `fixup!`, `squash!` or `amend!` commits not yet folded in, or when a commit or history rewrite runs in the same command, and a push, gh-stack's included, of more than 30 changed files gets a note suggesting a split. A push the gate could not read, such as one inside a script, is followed by a note naming what it published that no reviewer saw. Review rounds are recorded per push, gh-stack's included, instead of per commit. pr-kit's ship and fix-ci skills follow the same order: commit, review what the push publishes, then push.

pr-kit's skills follow review-cycle's yes-only gate. "ship it" and "push it" still start `ship`, and "merge 47" still starts `merge`, but the gate no longer reads them as permission: a push, pull request or merge runs when your stop-before setting allows it, and otherwise the skill ends its reply with the gate's question, which a yes answers. `fix-ci` asks that question once before its first push unless your setting allows a push. `do-epic` starts a job only from the typed `/pr-kit:do-epic <id>`; asked for in words, it tells you to type the command, and the job ends at your next message that starts a turn.

### Fixed

do-epic's report counts review rounds per item again. Since commits run free, review-cycle records rounds per push, so the `rounds` entry do-epic read after each item's commit no longer existed; it now notes `roundsSinceCommit` after each commit, less the last reading on the branch (at its previous commit or shelve, else at the status call before the branch).

## 0.6.3 (2026-11-17)

### Fixed

`/pr-kit:fix-ci` no longer treats a check that passes on retry as settled. The retry only tells a flake from a real failure: the skill now reads the failed attempt for what stopped it, naming `gh run view --attempt`, since without it `gh` reads the attempt that passed, and the report's `Flakes:` line carries that cause, or "cause unknown" and what it read. It never retries again, adds sleeps, raises timeouts or skips the check to turn a flake green. A retry that fails again is handled as a real failure.

## 0.6.2 (2026-11-15)

### Fixed

`do-epic` runs in a tm repository. It planned, claimed and shelved with beads (`bd`) commands only, so in a repository tracked with tm its plan step failed. It now uses the tracker the repository shows: tm when it has a `.config/tm.toml`, beads when it has a `.beads/` directory and no tm config. On tm it reads the epic's children and their blockers with `tm list` and `tm show`, records the plan as a comment on the epic, claims with `tm start`, and gives a shelved Issue back to `todo` with a comment saying why. A child still in `triage` is left out of the plan and named in the report, and one in `in_review`, which ship has already shipped, is not built again; what it blocks waits, named in the report, until its pull request merges.

The offer tool says where the pull requests go. It reads them from `pulls`, a list such as `["316"]` or `["owner/name#53"]`, but its refusal said only "merge needs at least one pull request", and neither pr-watch's wake nor pr-kit's ship skill named the key. An agent that had not loaded the tool's schema guessed `pr`, `prs` and `pullRequests`, got the same refusal each time, and could not ask the merge question, so you had to type "merge 395" yourself. Now every refusal for a missing or misplaced pull request names `pulls` and its shape, a guessed key such as `pr`, `prs` or `repo` is refused by name with the keys the tool does read, pr-watch's wake gives the call (`step "merge", pulls ["owner/name#395"]`, or `step "stack"` for a stack's layer), and the ship and merge skills name the key.

## 0.6.1 (2026-11-13)

### Fixed

Merge now offers "push it", from a checkout of the pull request's branch, when that branch is behind the default branch, since ship's update merges the default branch in and pushes; for a stack layer it names ship's `gh stack sync` or `gh stack rebase --no-trunk`, and for any other base it says ship does not merge it. Before, it offered fix-ci or fix-merge-conflicts, neither of which brings a branch up to date. Fix merge conflicts, during a rebase, now tells you how to check the result once the rebase finishes: `git range-diff --creation-factor=100 <upstream> ORIG_HEAD HEAD` compares each commit before and after it was replayed, so you can read every commit that changed or was dropped and confirm it still does what it meant to.

The ship, merge and fix-ci skills ask their questions in the form review-cycle's gate now reads. fix-ci, before its first push, ends on the gate's own push question, where it used to ask "Should I commit and push the fixes?", a yes to which the gate no longer reads. Ship's stack path, before opening pull requests for layers that have none, names those layers and then ends on the gate's own stack question, where it used to ask "Ship those too?", a yes to which the gate no longer reads. The merge skill no longer says a note in parentheses holds a merge: any words beside the question now leave a yes granting nothing, so it tells the agent to keep the question whole and alone on the last line.

Ship now ends its report with review-cycle's merge question, when review-cycle is installed: one question for every pull request the run opened or updated that is not a draft, naming each as `owner/name#n`, such as "Squash-merge oakoss/claude-plugins#344 and oakoss/claude-plugins#345?". A "yes" then merges them. Before, the report only said merging was yours to ask for, so a reply that named no pull request, such as "ok, lets merge them", was refused and had to be asked again with numbers. The full name matters: the report's links make a bare `#344` read as a pull request in an unknown repository.

`ship` leaves the merge question to pr-watch where pr-watch will ask it. With pr-watch installed, pr-watch has Claude ask once a pull request it opened is ready to merge with nothing still running or failed, so ship's own question at the end of its report came first and too early: a yes to it could merge before a reviewer the merge does not wait on had finished. Ship now calls pr-watch's `watches` tool and asks nothing where that says pr-watch will ask, saying it will ask once the pull request is clean. Everywhere else it reports as before: without pr-watch, and where pr-watch will not ask (Wake Claude `off`, a resumed session), it ends with the merge question; a stack still gets its one `stack` question, and a draft none. If you resume the session before the pull request is clean, pr-watch no longer asks: its ready line comes with your next message instead.

## 0.6.0 (2026-11-09)

### Added

Ship and merge now work with tm as well as beads. Each tracker the repository shows acts only on its own ids: beads items close at ship as before, tm items move to `in_review`, and any other item, GitHub issues included, is left to its own integration and said so in the report. Ship notes the pull request and session on each item it updates, with `bd note` or `tm comment`. In a tm repository, once the default branch is current after a merge, merge runs `tm git scan`, which closes each item a `Closes` line on the default branch names. Before, tm items such as `Closes OT-303` stayed open at ship.

### Fixed

Get PR comments now lists each review thread's id beside its item, and says to answer threads through review-cycle's reply tool, citing the pushed fix commit, when that tool is installed. Before, the list dropped the ids and the agent replied with `gh`, which asks every time even when your `prUpdates` setting lets replies run.

## 0.5.0 (2026-11-06)

### Added

The merge and ship skills take the question for the merge, release or push they ask about from review-cycle's `mcp__review-cycle__offer` tool when it is installed, and end on it, so your yes reads as asked. Without review-cycle they ask as before.

## 0.4.0 (2026-11-05)

### Added

New `/pr-kit:release-check` reads the open release pull request (an oakum or Changesets version PR) before you merge it. It reports each package's old and new version and its new changelog section as it will read, and flags what goes wrong when separate bump-file notes are joined into one release: two notes about the same change, a note leaning on a neighbour that is now elsewhere, a later note undoing an earlier one, and a claim the release itself makes stale. It also flags a manifest left on an old version and a bump file that landed after the pull request was built, and reports the checks, merge state and title. Report-only: say "check the release" before merging the version PR, and fix any finding in its bump file on the base branch.

`/pr-kit:ship` on "push it" for a branch with nothing new to push skips the push and still rewrites the pull request body from the branch, so a body that has drifted from the commits can be brought current without a new commit.

### Fixed

`/pr-kit:ship` no longer re-runs the project's full checks when this conversation just saw them pass on the same tree: HEAD's tree matches the one recorded then, the working tree is clean, and bringing the branch current merged nothing. Verification then quotes that run and says it was reused; any other run, partial or on another tree, counts as none, a gh-stack stack never reuses one, and CI runs every check again after the push. A check the project runs only in CI is named in Verification as left to CI.

`/pr-kit:ship` notes on each bead it closes the pull request and the Claude Code session that shipped it ("shipped in #297 from session <id> (claude -r <id>)"), so a bead leads back to the session that did the work even when that session shipped several pull requests. The `/resume` picker links a session only to its last one. The note is skipped when the session ID is not set; `claude -r` works until Claude Code's cleanup deletes the session after `cleanupPeriodDays` without use.

## 0.3.1 (2026-10-24)

### Fixed

When review-cycle's gate refuses a merge, the merge skill asks its question naming each pull request by number alone ("Merge #41 and #42?"), so your yes covers every one of them.

After a merge, `merge` asks pr-watch to watch the repository's open release pull request (headed `*/version-packages` or `changeset-release/*`), when pr-watch is installed, so the version pull request's rebuild and checks show above the prompt without polling. It never offers or runs that merge: merging it is the release, and stays your ask.

`ship` no longer stops to ask when the branch's name was used before for a pull request that has since merged or closed and the branch holds only new work: that pull request's head commit is not in the branch's history, and every commit the branch adds was authored after it closed. `ship` then renames the local branch to one no pull request has used, says so in its report, and goes on as for a branch with no pull request. A branch that continues the earlier work, a rebased one included, or a gh-stack layer still stops and asks.

## 0.3.0 (2026-10-23)

### Added

New `/pr-kit:do-epic` skill: type "do epic <id>" (or `/pr-kit:do-epic <id>`, adding "as drafts" for draft pull requests) and the agent runs that beads epic to open pull requests without asking anything until its report. It plans the epic's beads into branches and records the plan in the epic's notes, then implements, reviews and commits each branch in turn. Independent branches ship as their own pull requests, and dependent ones as a gh-stack stack. It drives CI to green with `fix-ci`, then reports each pull request with its beads, CI state and review rounds, plus shelved beads, deferred findings, questions and refusals. A bead it cannot finish is stashed and left open, and the skill never merges. It needs review-cycle and `bd`.

Adds `/pr-kit:merge`, which merges the pull request you asked to merge with the repository's merge method, asking which when it allows several, and reports the merge commit and what is left. It stops on a closed, draft, blocked, behind or conflicted pull request, and asks before merging past a failing check that is not required. On a github/gh-stack layer it merges with `gh stack merge`, which merges every unmerged layer below too, so it names them all and asks when your message did not, and checks each is ready; "merge the stack" merges every open layer from any of them. It checks that the number names no stack, since `gh stack merge` reads a stack's number first, and offers `gh stack sync` for the layers left open. `/pr-kit:ship` now reads a stack sync's output, since a diverged stack prints `Sync aborted` and still exits 0.

`/pr-kit:ship` ships a github/gh-stack stack. When the branch is a layer, it pushes every layer and opens each missing pull request with `gh stack submit --auto --open`, then rewrites each new pull request's title and body from that layer's own commits. It checks each layer's pull request first and leaves `--open` off when one is a draft or you asked for drafts, since `--open` would mark existing drafts ready; new layers then open as drafts, and the report says so. Shipping from a lower layer asks first when it would open pull requests for layers above it that have none, since those may still be in progress; updating layers that already have one needs no question. It merges nothing into a layer, stops to offer `gh stack rebase --no-trunk` when a layer is missing commits from the one below, runs the checks on the top layer and returns to your branch, closes each layer's tracker items and lists its known issues from that layer's own commits, and treats a `⚠ failed` line from `submit` as a failure even though it exits 0. A stack it cannot read stops the ship rather than being shipped as an ordinary branch.

### Fixed

The merge skill no longer waits on a check the repository does not require. GitHub reports a pull request as `UNSTABLE` both when such a check failed and while one is still running, and the skill used to treat both as a failure to ask about, so "merge 56" sat waiting for a CodeQL scan while pr-watch already showed the pull request ready. It now reads the checks and the required ones: a failed or cancelled check is still named and asked about, and when the others are only still running and every required check passed, it merges and names them in the report. With no required checks, or one still running, it asks. A repository that wants a check to hold merges makes it a required check.

`/pr-kit:fix-ci` no longer asks "Should I commit and push the fixes?" when review-cycle's gate already lets a push run (its status tool reports `mayPush`), as under a job started with "do epic <id>". Nobody is there to answer during a job, so the question stopped it. On a layer of a gh-stack stack it now pushes with `gh stack push`, rebasing the layers above first, since review-cycle's gate refuses a plain `git push` of a layer.

Merge now checks for open pull requests built on the one being merged when GitHub knows no stack for it. A plain squash merge can leave each such pull request conflicting with the default branch, needing a rebase and a force-push, so merge stops, names them, and gives the user the `gh stack link` command to run in their own terminal; asking to merge again once they are linked takes the stack path, and asking again without linking them merges the one alone, as before. Ship's `gh stack submit` and `gh stack sync`, merge's `gh stack merge` and `gh stack sync`, and fix-ci's `gh stack push` now say to run each as its own command with nothing before it, not even a `cd`, since review-cycle's commit gate can refuse a stack push or merge that runs beside other commands.

## 0.2.1 (2026-10-16)

### Fixed

`/pr-kit:ship` now pushes the branch before closing the beads it finishes. It used to close and sync them first, so a push the commit gate refused left items closed for work that had not shipped, and the report had to name them for you to reopen. Now a refused push stops the ship with nothing closed.

## 0.2.0 (2026-10-14)

### Added

New `/pr-kit:ship` skill takes the current branch to a pull request when you say "ship it", and updates the open one when you say "push it". It reviews and commits leftover work, merges in the default branch when behind, runs the project's full checks and stops on a failure, closes the beads the branch finishes and pushes the task graph, then pushes and writes the title and body. The body follows the repository's own pull request template when there is one, else the new `reference/pr-body.md`: a short lead, one line per change, the checks that ran and what they printed, and known issues. Drafts, auto-merge and agent attribution happen only when you ask, and it stops on a repository that is not yours.

## 0.1.4 (2026-10-01)

### Fixed

`/pr-kit:fix-ci` now asks "Should I commit and push the fixes?" before its first push. Its old question, "commit and push the fixes each round?", never counted as a push request with review-cycle, so a yes to it still left every round's push waiting on the Push dialog. The skill also describes review-cycle's gate as it now works: a commit needs only a review, and the push is what needs your request.

## 0.1.3 (2026-09-25)

### Fixed

`get-pr-comments` no longer drops review threads that are still open. It used to skip every thread GitHub marks outdated, but outdated means only that a later push changed the code the comment was left on, not that anyone resolved the thread. A thread that is outdated but unresolved now appears under **Possibly stale — verify**, located by its original line. Its thread query also pages now: it declares the `$endCursor` variable that `gh api --paginate` needs, so a PR with more than 100 threads is read in full, and a thread with more than 50 comments is read to the end with a follow-up query. (cpl-0ye)

`fix-merge-conflicts` checks the whole tree for leftover conflict markers. The old `git diff --cached --check` looked only at staged files, so it missed the file you forgot to stage, and it failed on trailing whitespace in a correctly resolved file. The skill now lists unmerged paths and runs `git grep` for marker lines over the whole repository, in both the working tree and the staged content, including diff3 base markers and a `conflict-marker-size` above 7. It names the conflicts that leave no markers (binary files, symlinks, and paths one side deleted or both sides renamed), which `git add` would otherwise resolve silently to whatever the working tree holds, and has you keep a side or drop the path explicitly and report it. It also says that a rebase swaps the sides. During `git rebase`, "ours" is the upstream and "theirs" is your own commit, so the skill has you check `git status` for `rebase in progress` before you pick a side. (cpl-r73)

pr-kit now has prose-anchor tests in `plugins/pr-kit/tests/` that pin these fixes and the contracts from the previous audit: the tree guard in `make-pr-easy-to-review`, the round cap in `fix-ci`, that no skill tells the model to invoke a skill with model invocation disabled, that every gh field a skill fills in is one it fetched, and that the README's `gh` requirement matches the skills that call `gh`. (cpl-k3s)

## 0.1.2 (2026-09-23)

### Fixed

`/pr-kit:fix-ci` no longer tells agents about review-cycle's sentinel or `/review-cycle:accept`, which review-cycle has removed. It now describes the new commit gate: a commit is admitted only if a reviewer saw exactly what it records and you asked for it, so the skill says not to edit between the review and the commit, and to ask you once, before the first commit, whether to commit and push the fixes.

## 0.1.1 (2026-09-17)

### Fixed

fix-ci no longer points at `/review-cycle:accept`, which is `disable-model-invocation: true` and exists for a human who reviewed the change themselves — instructing it both dead-ended the step and, if routed around, let the skill self-certify a fix it then pushed. The loop gains a hard cap of three rounds, or two on the same check: the previous same-check heuristic never fired when a fix for one check broke another, so an oscillation could write unbounded commits to a live PR. The merge-the-base guardrail now names its commands and uses the PR baseRefName instead of assuming main, and routes a conflict to /pr-kit:fix-merge-conflicts. The README no longer claims fix-ci stages and hands off; it commits and pushes each round by design, and now says so.

make-pr-easy-to-review now verifies a history rewrite before force-pushing. The tree captured before the rewrite is stored in a git ref rather than a shell variable, which does not survive between tool calls — so the byte-identical check had nothing to compare and the "do not push" rule never fired. The comparison no longer pits two command substitutions against each other either: that form passes when BOTH are empty, and command substitution discards git's exit code, so a git that is absent, shimmed, broken, or run outside a repository produced exit 0 with no output — byte-identical to a genuine pass. It now uses `--verify`, chains with `&&`, and prints `TREES MATCH <sha>`; the instruction is to push only on seeing that token, because a silent exit 0 is a failure rather than a pass. Measured: dead git exits 1, no git on PATH exits 127, outside a repository exits 128. Verification is now one command that works for same-repo and fork PRs alike, replacing a fallback with two failure modes on the fork PRs its surrounding section was written for: `fatal: ambiguous argument` when the head branch name is absent from the base repo, and — worse, because it is quiet — exit 0 with a phantom diff when the base repo happens to carry an unrelated branch of that name. The fork URL is built from headRepository.nameWithOwner rather than headRepositoryOwner, which is an object and produced a malformed URL. The push now states its lease explicitly, against the head recorded before the rewrite: the bare --force-with-lease reads a remote-tracking ref a freshly added fork remote does not have, and is rejected as `stale info` even when nothing is wrong. Measured — the explicit form succeeds with no tracking ref and still refuses when someone else pushed during the rewrite, leaving their commit intact. A `stale info` rejection now means stop and tell the user, never fetch and retry, which would refresh the lease to include their work and then overwrite it.

make-pr-easy-to-review no longer leaves three quieter ways for a history rewrite to reach a force-push unverified. The capture steps chain with `&&` and use `--verify`, so a failed fetch stops the run instead of recording the tree of a tracking ref nobody refreshed. The fork remote is named per PR and its URL confirmed before pushing: `git remote add` exits 3 when the name is taken, and the push then goes to whatever repository the leftover name refers to while the PR under work goes untouched. The exit 3 is measured; whether the lease also passes depends on that repository's branch happening to sit at the recorded sha, so the failure is a misdirected push rather than a guaranteed one. And the capture refs are cleared on abort as well as on success, with the invariant stated that they are written once per run from the fetched ref and never from HEAD, because re-capturing from HEAD after a blocked attempt certifies the rewrite against itself.

## [0.1.0] - 2026-05-28

Initial release. A pull-request workflow toolkit that complements `review-cycle` with PR-stage helpers. Every action that touches the remote or rewrites history stages and hands off, or asks first — nothing pushes or commits unreviewed.

### Added

- **`/pr-kit:get-pr-comments`** — fetches review and discussion comments on the active PR and returns a single prioritized action list grouped by severity and actionability. Read-only. Pairs with the fix-vs-defer policy: triage here, then address.
- **`/pr-kit:fix-merge-conflicts`** — resolves conflicts with minimal, correctness-first edits, regenerates lockfiles with package-manager tooling (never hand-edited), validates build/lint/tests, and **stages** the result. Never commits, pushes, or tags — it hands off to your review and commit gate.
- **`/pr-kit:make-pr-easy-to-review`** — improves reviewability without changing behavior: a TL;DR that matches the diff, separation of core vs generated files, and called-out risks. Commit-history rewrites and force-pushes are **gated behind explicit approval** and verified by tree identity; if the PR is too large to make reviewable with notes, it recommends splitting instead.
- **`/pr-kit:fix-ci`** — drives PR checks to green: watches the check set (`gh pr checks`), diagnoses the root failure, applies the smallest fix, then routes each fix through `/review-cycle:review` before committing and pushing. Retries flaky checks once with evidence, merges `main` for failures already fixed there rather than bloating the PR, and never bypasses hooks (`--no-verify`).

Generated by oakum 0.22.0.
