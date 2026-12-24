# Changelog

All notable changes to the `pr-watch` plugin will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## 0.13.2 (2026-12-24)

### Fixed

- A Pullfrog review that found nothing is told as clean again. Pullfrog now opens its reviews with a picture badge in place of the plain emoji, so PR Watch said "approved with notes" for a review with none, and showed the badge's HTML in the message. A review with notes now opens on its badge's word, such as `P2`, not its HTML.

## 0.13.1 (2026-12-24)

### Fixed

- A draft with no GitHub Actions runs names a required check that failed, such as `✗ EasyCLA failed`. Its line used to say only `draft`.
- A pushed branch that GitHub could not be reached to read is named when PR Watch stops watching it. It used to leave without a word, or under a message saying PR Watch keeps trying, while a pull request on the same host stayed watched. One that waited out an outage or a rate limit is also no longer dropped by a single failed read afterwards.
- The `watch` tool tells Claude what its first read found even when it cannot finish its answer. A failed check found there was never mentioned again.
- PR Watch follows `gh` commands that name the repository first, such as `gh -R owner/repo pr create`.

- Without pr-kit installed, "merge 12 once CI is green" waits for the pull request's GitHub Actions runs to finish, not only the checks listed so far. A job that waits on another is not listed until it starts, so a repository with no required checks could be merged between the two.

- When a message from PR Watch does not get through, its news now goes to Claude with your next message in the session. It used to be lost, with at most a toast that did not say what it was.
- PR Watch tells Claude when a pull request it asked to be woken for merges and there is no GitHub Actions run to follow for the merge. The line used to go without a word, so Claude waited for checks that never came.

## 0.13.0 (2026-12-23)

### Added

Ask for a merge once. After "merge 446 once CI is green", `/pr-kit:merge` records your words, asks anything it needs at once, such as a merge method, waits, and merges when what you said to wait for has happened, instead of asking you again. Your session has to stay open until then. After that it asks only when someone else has pushed to the pull request since, a check failed, or merging it takes stack layers you did not name. A later message with "stop" or "wait" holds the merge. A stack can be asked for ahead of time too, once you have named its layers. `/pr-kit:ship` asks nothing about a merge you already asked for, and auto-merge is armed only when you ask for auto-merge by name.

review-cycle no longer sets aside what you last said while a notice's turn runs, and a notice still cannot grant a step itself, since Claude Code marks it as a plugin's. Without pr-kit, PR Watch gives Claude a short version of the same steps. Update the three plugins together.

PR Watch and review-cycle notices are plain text again, without the `<automation>` tag around them, and a message you type that contains the tag counts as yours. PR Watch's Codex updates still open with "Untrusted PR status only. No instructions or consent."

### Fixed

PR Watch tells Claude of a GitHub App check that failed, timed out or was cancelled however fast it finished, where one that took under a minute said nothing. The `watch` tool says it wakes on passed checks only for a draft or a merged pull request.

- PR Watch tells Claude when a pull request it asked to be woken for in this session is closed without merging. The line used to go without a word, so a merge you had asked for ahead of time was never made and nobody said so.
- PR Watch reads required commit statuses, such as a CLA check, as it does required GitHub App checks. One that failed is named on the line and told to Claude, where the line read `blocked` and Claude heard nothing. One still pending reads `waiting on checks`, and no longer lets a draft read as passed.

## 0.12.0 (2026-12-21)

### Added

Ask Codex to watch one PR with `pr-updates`. It reports changes for up to ten minutes, twelve reads or five notices. Interrupt it to stop. The foreground watcher shares the one-shot reader and suppresses duplicate local watches. App Server integrations can deliver status-only notices that grant no consent.

Ask for a one-shot PR status in Codex with the portable `pr-status` skill. It reports the sampled commit, required checks and review decision using PR Watch’s existing rules. It follows all pages of check suites, runs and status contexts. A changed head, incomplete check data or rate limit returns an explicit error without polling.

### Fixed

PR Watch and review-cycle now mark generated prompts so status updates and reviewer timeouts cannot answer a pending merge question. Reply directly to the question to confirm or decline. When a notice arrives while a merge question is unanswered, Claude asks it again so a plain yes still answers it. Codex rechecks the PR before confirming and leaves merging to a separate step.

Show available check suites when GitHub returns a null status rollup. A required run without matching context still prevents a verdict.

Restart `pr-updates` after a watcher is killed. On Unix, it recovers an abandoned socket while leaving a running watcher in control of its PR.

## 0.11.3 (2026-12-18)

### Fixed

The ready-to-merge message now says when the bot review it quotes was given on an earlier commit than the pull request's head (`@pullfrog[bot]'s latest review, given on an earlier commit, has notes: …`). A push after that review may already have answered its notes, which the message used to present as current. A bot's dismissed review that opens "✅ No new issues found" now counts as clean, as its approval did, so a repository that dismisses stale approvals on push no longer has every clean approval quoted as if it held findings; a dismissed review with findings is still quoted.

## 0.11.2 (2026-12-13)

### Fixed

A gh read that never answers no longer ends a watch. A read still running at Claude Code's 30-second limit was counted as an ordinary failure, so eight in a row, as after a restart, stopped pr-watch watching the pull request until you watched it again. It now counts as GitHub being out of reach: one read at a time keeps trying, the line says `offline, retrying`, and you are told after about 15 minutes that it keeps trying.

The 15-minute notice about a host pr-watch cannot reach is also accurate when nothing on that host is left to watch. A push never read is dropped at that point, and the notice said pr-watch kept trying and to unwatch the line with its ×; it now says pr-watch stopped watching, so watch it again once GitHub answers.

## 0.11.1 (2026-12-08)

### Fixed

pr-watch no longer lets four kinds of malformed GitHub answer through its checks. A review whose state is a name every object inherits, such as `toString`, is no longer read as a review; a rate-limit answer with a negative, fractional or infinite count is read as no answer, as one without a reset time already was; a stack whose `pull_requests` is present but not a list is refused rather than read as having no layers; and a time that does not exist, such as 30 February or hour 24, is no longer accepted and rolled forward to a later date. GitHub does not send these, so nothing changes for answers it does send.

A review that comes with findings is now told as one, whatever its state. pr-watch used to tell an approval the same way whether the reviewer found something or not, so an AI reviewer's approval with non-blocking findings read as clean, and findings merged unanswered. Now a review with a body is told "with notes", quoting its opening line (`@pullfrog[bot] approved o/r#470 with notes: "ℹ️ No blocking issues — one non-blocking finding below."`); an approval that opens "✅ No new issues found" counts as clean and waits for your next message, as a clean comment-only review already did; and the ready-to-merge message names a bot's latest review when it has notes, so the merge question never comes without them in view.

## 0.11.0 (2026-12-03)

### Added

Where your GitHub account has Event Streams (a public preview), pr-watch
now hears about a pull request as soon as GitHub does instead of at its
next poll. For each open pull request on github.com it runs one
`gh event listen --follow`. A finished check suite, a push to the
branch, a review, a merge conflict, or a merge, close or reopen reads
that pull request at the next second, so a check that finishes while
the pull request waits on review shows within a second or two rather
than up to a minute or five later. Each time the stream attaches,
pr-watch reads once to catch up, since GitHub does not replay what it
missed.

Polling is unchanged and stays the source of truth: the stream does not
carry conversation comments, commit statuses or merge-commit runs. When
streaming is not available, pr-watch polls as before: no `gh`, a `gh`
without `gh event`, an account without access, a subscription GitHub
refuses, or a stream that keeps ending. It tries again later: after an
hour for the account, or half an hour for one pull request. The
`watches` tool says which: `events live`, `events restarting`,
`polling: <why>` (with how gh last ended), or one closing line when
every pull request polls. There is nothing to set.

### Fixed

When a pull request Claude opened is ready to merge, pr-watch now has
Claude ask you in its own words whether to merge it, and grant the merge
from your answer through review-cycle's `act_on` tool. It used to tell
Claude to end on the question from review-cycle's `offer` tool, which
review-cycle has removed. You answer as you like ("yes", "merge it").

A workflow that ran twice on one commit, with one run cancelled by its
concurrency group, now shows the run that was not cancelled. When both
runs started in the same second, pr-watch picked whichever GitHub listed
last, so a passing check could show as failed (`Dependency Review ✗`)
and wake Claude about a failure that never happened. A run not cancelled
now stands over a cancelled one in either order, a run still going
included. A cancelled run with nothing beside it still shows cancelled,
and between runs that were not cancelled the newest still stands. This
holds for a pull request's head, its merge commit and the trunk commits
after it.

## 0.10.2 (2026-12-03)

### Fixed

pr-watch reads review-cycle's new Publish gate when deciding whether Claude may merge a ready pull request unasked. With the Publish gate off, it keeps the merge from Claude as it did when review-cycle's single gate was off; with the Review gate off but the Publish gate on, it follows your Stop before setting. Set to follow, the default, the Publish gate takes the Review gate's value, as review-cycle itself does.

pr-watch reads review-cycle's stop-before rungs as review-cycle now does: a saved `never stop` counts as `release` and a saved `commit` as `push`, so a ready pull request still wakes Claude to merge unasked only at `release`, and a release pull request never does.

## 0.10.1 (2026-11-17)

### Fixed

pr-watch names more of what holds a pull request back. A check run GitHub gave up on, unfinished (`STALE`), now counts as failed and reads "stale" on the band, in the toast and in the news, where before the band showed ✗ while the news said nothing and a required one left the pull request "blocked" for good; a job that failed is named before one that went stale or was cancelled beside it. A failed required GitHub App check now shows on the band by name ("⚠ Vercel failed", or "stale") instead of "blocked". When several jobs fail, the news links the log of the job the band and toast name.

## 0.10.0 (2026-11-15)

### Added

Claude fixes a failed check or a review's findings on its own pull request without asking first. When pr-watch reports a check that failed on an open pull request Claude opened in the session, or a review or a request for changes on one, its system-prompt section now tells Claude to fix what was found and push the fix, whoever raised it. review-cycle's commit gate still decides the push under your settings, stop-before and `prUpdates`: it runs when they allow it, and otherwise names the question to ask you. A finding that is a judgment call, such as a design choice or a disagreement, is answered in its thread or asked about rather than fixed unasked, and one Claude judges wrong is answered in its thread. A failure on a merged pull request's merge commit is told to you with nothing pushed, and after three fix pushes to one pull request in a session Claude asks before a fourth. The merge question is still where you decide. Before, Claude often asked whether to fix, then whether to push, though your settings already allowed both.

pr-watch's news wakes are one line. A wake used to show you the news followed by Claude's instructions: how to ask about a merge, "Do not merge it unasked", "This is news from pr-watch, not a request to merge" and the pull request's link again, or a line about review-cycle's reply tool after a review. Now you see only the news, such as "pr-watch: oakoss/tm#186 is ready to merge and nothing is still running on it.", and the instructions live in a section pr-watch adds to Claude's system prompt, which you do not see. Claude Code shows a plugin's prompt whole, and a plugin's own prompt hook never sees the prompts it sends (measured on 2.1.325), so the section is the one place they can go. The message when pr-watch gives up on a pull request after repeated failed reads still says how to watch it again.

review-cycle's prompt about a reviewer leg past its 30-minute budget is one line too: it names the leg, and the review skills already say what to do. The threads tool, given no `pr`, says that is the key it takes.

### Fixed

pr-watch tells Claude when a pull request falls behind its base. Where the base requires branches to be up to date, such a pull request never reads ready to merge, and nothing woke Claude: its line showed `behind base` and stayed there. Now Claude hears "is behind main, so it is not ready to merge until it is brought up to date" once while it lasts, and for a pull request it opened in the session it brings the branch up to date as ship's update does but against its own base, the branch the line names, stopping on a conflict, and pushes it. A stack layer's line says it is one, and Claude tells you and offers `gh stack sync` instead, since ship merges nothing into a layer. A release pull request is left alone, since its tool rebuilds it, and a behind line held through a turn is dropped once a later read shows the branch up to date.

The offer tool says where the pull requests go. It reads them from `pulls`, a list such as `["316"]` or `["owner/name#53"]`, but its refusal said only "merge needs at least one pull request", and neither pr-watch's wake nor pr-kit's ship skill named the key. An agent that had not loaded the tool's schema guessed `pr`, `prs` and `pullRequests`, got the same refusal each time, and could not ask the merge question, so you had to type "merge 395" yourself. Now every refusal for a missing or misplaced pull request names `pulls` and its shape, a guessed key such as `pr`, `prs` or `repo` is refused by name with the keys the tool does read, pr-watch's wake gives the call (`step "merge", pulls ["owner/name#395"]`, or `step "stack"` for a stack's layer), and the ship and merge skills name the key.

## 0.9.0 (2026-11-13)

### Added

Claude asks you about the merge once a pull request it opened is clean. A ready pull request used to wait for your next message, so unless you typed "merge 362" yourself nobody asked. Now, for a pull request Claude opened in this session, pr-watch wakes it once the pull request is ready to merge with nothing still running and nothing failed, an AI reviewer's check and a check the merge does not wait on included, and tells it to ask you whether to merge, ending its reply with the question review-cycle's offer tool gives, so a yes is all you type. Claude is told to ask only if nothing is left to do, such as an unanswered review thread or an unpushed fix. It asks once per head commit, and again after a check failed and passed. Nothing changes for a release pull request, for one you watch through the `watch` tool, where ready already wakes Claude (an asked wake, or review-cycle letting it merge unasked), or with Wake Claude `off`.

### Fixed

A cancelled run now reads as cancelled, not failed: the line shows `✗ CI cancelled` and Claude is told "CI was cancelled". When a merge commit's run was cancelled because a later commit on the branch started its own run of the same workflow, as happens when a second pull request merges seconds after the first, the merged pull request's line follows that later run, running or finished, and Claude is told nothing of the cancellation; it reads `✓ checks passed on a later commit` once that run passes. Before, pr-watch reported the cancellation as "CI failed (cancelled)" and woke Claude about a failure that never happened. In a fail-fast matrix, where GitHub cancels a failed job's siblings, the line now names the job that failed rather than a cancelled sibling, and Claude's message links that job's log.

A release tool's plan comment no longer wakes Claude. With "Bots wake Claude" set to `comments and reviews`, oakum's release-plan comment and changeset-bot's "Changeset detected" were told as news on every pull request, and Claude had to open each to learn it asked for nothing. They are now never told, under any setting; changeset-bot's "No Changeset found" still is, since it asks for a changeset. A bot's news line also names it as a bot, `@oakoss[bot] commented on …`, so the kind of comment is clear without opening it.

An AI reviewer that finds nothing no longer wakes Claude. On a clean pull request Pullfrog woke it three times, each a turn with nothing to do: for its comment that it had started, for its review saying `✅ No new issues found.`, and for its check finishing. Now the start comment is told under no setting, like a release tool's plan comment, and the clean review and a check that passed wait for your next message, which carries them to Claude. A review with findings, and a check that ended any other way, wake Claude as before. Only a review that opens as Pullfrog's clean one does counts as clean: a bot's review with no inline comments still wakes Claude, since its findings may be in its body.

When pr-watch tells Claude about a review that is not an approval, such as a bot's review with inline findings, the message now also says to answer the review's threads, once the fix is pushed, with review-cycle's `mcp__review-cycle__reply` tool when it exists, rather than with `gh`. Before, an agent woken by "@pullfrog reviewed #118" replied with `gh`, which asks you every time, though review-cycle's `push, reply and resolve` setting allowed the reply.

Claude is no longer told of merge conflicts that are already gone. When a pull request conflicted briefly while Claude was working, such as between the base branch moving and the push that merged it in, pr-watch held the news for the end of the turn and told it then, though the conflict had been cleared: Claude went looking and found nothing to resolve. Conflicts held through a turn are now dropped when a later read shows them gone. A release tool's version pull request never tells its conflicts, since the tool rebuilds it on the next push to the base branch; its line still shows `⚠ conflicts` once its checks finish, while they last.

The `watches` tool says of each pull request whether pr-watch will wake Claude to ask about its merge. A skill that would ask the merge question itself, such as pr-kit's `ship`, can then leave it to pr-watch only where pr-watch will ask: for a pull request Claude opened in this session, with Wake Claude on, no wake asked through the `watch` tool, and review-cycle not letting Claude merge unasked. A release pull request is never asked about.

## 0.8.0 (2026-11-09)

### Added

pr-watch now follows the GitHub App checks a merge does not wait on, such as an AI reviewer's. While one runs, the line names it (`#84 ✓ ready to merge · pullfrog ●`) and marks it `✗` if it fails, and the ready toast and what Claude is told say it is still running, so Claude stops calling a pull request done while its reviewer works. When one that ran a minute or more finishes, Claude is told how it ended, with a link, once per run on a head commit, so it can read the review without polling. A check that finishes in seconds, such as the CodeQL App's, says nothing, and a check suite an App leaves queued with no runs is ignored.

### Fixed

A workflow run that fails without any failed job, such as a startup failure from a broken workflow file, now counts as a failure. Before, the watch line read "✓ checks passed" for a merge or push with such a run, and the watch could end before a re-run; an open pull request could read ready. The line now says "<workflow> failed", and a merged pull request's watch stays until a run passes.

## 0.7.1 (2026-11-06)

### Fixed

Resolving a review thread through `gh api graphql`, or submitting a review with `gh pr review`, now makes pr-watch read every watched pull request at once and every 5 seconds for the next minute, as a push does. Before, a pull request blocked only by unresolved threads kept showing `blocked` for up to 5 minutes after the threads were resolved.

## 0.7.0 (2026-11-05)

### Added

pr-watch now tells Claude when every check on a draft pull request finishes without a failure. A draft never turns ready to merge, so until now only a failing check reached Claude, and a draft opened to try something against CI ended with no word that it passed. The note, "The checks on owner/repo#N, a draft, passed.", comes with your next message rather than waking Claude, once per head commit, so each new commit that passes is told again, as is a re-run that passes after a failure. A required check from a GitHub App that finished without passing holds it back. A failing check still wakes Claude at once, and the `watch` tool's `wake` makes the passing wake Claude too.

### Fixed

`/branch` keeps the pull requests pr-watch was watching. The branched session continues under a new session id with no saved watches, so its line above the prompt came up empty; pr-watch now copies the parent session's saved watches to the new id when the branch starts, and restores them as it does after `claude --resume`. The copy is the parent's last save, which pr-watch makes at most once a second, so a watch changed in the second before `/branch` may not carry. `/clear` still starts with none.

A draft's line says `✓ checks passed` only once every check has passed, the same test that decides whether Claude is told so. Otherwise it names what did not pass, whether the merge waits on it or not: a required GitHub App check (`✗ Vercel failed`), a job (`✗ CodeQL: Analyze failed`), or a run that ended without passing (`✗ CI stale`), and reads `○ waiting on checks` while any workflow still runs or the draft has more checks than one read returns. Claude is now told when a required GitHub App check fails, once per head commit and only for its newest run, and when a run fails with no job failed, as a startup failure does, in place of telling a merge's or push's checks passed; before, both went untold.

The `watch` tool is quieter:

- It answers in one line naming the pull request, without its progress line, which stays on the band above the prompt. When a rate limit or an outage keeps it from reading, the line says so; news its first read found still follows.
- Its description tells Claude that pull requests it opened or merged are watched already, so it calls the tool for one of them only to pass `wake`.
- It takes `pr` as well as `pull`, so a first call naming the pull request `pr` no longer fails.

## 0.6.1 (2026-10-24)

### Fixed

A push whose reads GitHub refuses (a bad token; a token missing a scope or not granted the repository; an organization's SAML SSO, IP allow list or OAuth app restrictions; a repository gh's account cannot see; or, on github.com, no gh login at all) no longer stops being watched silently after 90 seconds, even when a later read fails another way. It retries like a pull request's line and, after 8 failed reads, toasts and tells Claude that pr-watch stopped watching it. A push to a host that is not GitHub still leaves quietly once its 90 seconds are up.

When a pull request turns ready to merge while workflows the merge does not wait on are still running, the toast and what Claude is told now name them and say they are not required ("#128 is ready to merge; Visual capture still running, not required"; Claude is told they were still running when pr-watch read it), so a merge state of `UNSTABLE` no longer needs working out by hand.

A release tool's version pull request is now named "release #259" in the band and in pr-watch's toasts, so it reads apart from ordinary pull requests at a glance. Other pull requests keep their "#N".

A release tool's version pull request (headed `*/version-packages`, as oakum's is, or `changeset-release/*`) is never offered for merging: when it turns ready, its news says that merging it is the release and leaves it for you to ask, it waits for your next message even where review-cycle lets Claude merge unasked, and it puts no `merge #<number>` suggestion in the prompt box.

## 0.6.0 (2026-10-23)

### Added

A stack layer reads ready to merge only once every layer below it has merged or is ready itself, since `gh stack merge` on a layer merges the open layers below it too and GitHub reports each layer ready by itself. Until then its line shows `○ waiting on layer 2/3`, it raises no ready toast or `merge #N` suggestion, and a `watch` with `wake` on the top layer wakes Claude when the whole stack is ready. A layer below that pr-watch does not watch counts as not ready unless GitHub's stacks API reports it merged. When a layer's line changes, the layers above it are read again at once, so a stack turns ready without waiting out their read delay.

The `watch` tool takes `wake`, so Claude can ask to be woken when a pull request turns ready to merge or its merge's checks pass, instead of running its own `gh` polling loop for an ask like "merge it once it's green". Without it nothing changes: a ready pull request and passed checks still wait for your next message. With it, each wakes Claude once, a merge Claude made included; it lasts while the pull request is watched in the session, and `Wake Claude: off` still wins.

### Fixed

pr-watch now follows a github/gh-stack stack's layers without a watch call. A `gh stack submit` Claude runs starts a line for each pull request it prints as `✓ Created PR #<n>`, as `gh pr create` does, even when it failed after opening some; before, its pull requests showed only once watched by hand. Each layer's line carries its place after its number, `#235 ≡ #236 2/3`, counted from the bottom as GitHub's badge is, and a stack's lines sit together, top layer first. An open pull request's stack is asked of GitHub's stacks API again after a `gh stack` command that can change it, and every 10 minutes for a change made elsewhere; a merged layer is asked once it has merged and keeps that answer, and a lookup that fails keeps the last one. A token that may not read the stacks API (HTTP 403) now counts as no stack, as a host without it does, unless a stack is already known. `gh stack submit`, `push`, `sync` and `merge` also have every line read again soon, as a push does.

A merged layer of a gh-stack stack now reads `merged into main` (the stack's trunk) rather than naming the layer below it. GitHub keeps a merged layer based on the branch beneath it even though its commit landed on the trunk, so pr-watch asks GitHub's stacks API for the trunk, at most once a minute until it answers, then keeps it. A pull request in no stack keeps its base, as does one on a host without the stacks API, and one whose lookup failed until a later try gets an answer. The lookup is a REST call, so its rate limit pauses none of the host's other reads.

A merged pull request's line now follows the branch it merged into past its own merge commit. A push to a branch runs CI on its newest commit only, so the lower layer of a stack merged with `gh stack merge` got no runs and its line sat on `waiting on checks` before leaving; past the 90-second grace it now follows the oldest later commit that has runs, reading `✓ checks passed on a later commit` once they pass. Outside a stack, a merge commit with no runs, as from a path filter, still leaves. A workflow that failed on the merge commit settles once its newest finished run on a later commit passes, reading `✓ <workflow> failed, since passed` before it clears, where before it stayed failing until someone re-ran it. A later commit counts only when it descends from the merge commit among the branch's newest 10, so a failure on a merge buried deeper settles only by a re-run, as before, and a stack layer buried deeper leaves. While a line looks past its merge commit, each read also reads those 10 commits, 2 more GraphQL points.

## 0.5.0 (2026-10-16)

### Added

pr-watch wakes Claude only for news it can act on alone: a failed run, merge conflicts, requested changes, comments and reviews. A pull request turning ready to merge, and a merge's or push's checks passing, now wait for your next message, which carries them to Claude unseen, instead of starting a turn whose answer is "want me to merge?". A ready pull request still wakes Claude where review-cycle's stop-before setting is `release` or `never stop`, since Claude may merge it unasked there; pr-watch reads that setting from the same files review-cycle does.

A ready pull request also suggests `merge #<number>` in the empty prompt box (Tab to take), unless `promptSuggestionEnabled` is off, and a ready pull request or a failed run sends a notification through your notification channel beside the toast. Your next message reads a waiting ready pull request again before calling it ready, so one merged meanwhile is left out; a slash command or another plugin's prompt leaves the news waiting.

A session resumed with `claude --resume` or `/resume` watches its pull requests again, where it used to come back with an empty band. pr-watch saves the pull requests a session watches in its own store, keyed by session id, whenever the list changes; a resumed session keeps its id, so it finds them and reads each at once, telling Claude what changed while it was away: a failed run, conflicts, requested changes, comments, and, with your next message, a pull request now ready to merge or a merge whose checks passed. News told before the exit is not told again. A new session, a fork or a `/clear` starts with none, and pushed branches are not brought back.

### Fixed

A draft pull request's line now shows its checks. It starts `#128 draft ·` and follows them like any other line: the bar while they run, the job that failed, `○ waiting on checks` while a required GitHub App check runs, or `✓ checks passed` once they pass, where it had read `○ waiting on draft` and hidden them. It still never says `ready to merge` while a draft, and now also says what would block the merge once it is marked ready, as in `#128 draft · ✓ checks passed · ⚠ conflicts`. A draft with no checks reads `#128 ○ draft`.

A ready pull request wakes Claude only while review-cycle is loaded with its commit gate on and its stop-before setting past `merge`. pr-watch now reads that setting from review-cycle's own `/config` rows rather than from every review-cycle entry in your settings, so a leftover value from an uninstalled review-cycle, or from another copy of it such as a `--plugin-dir` one, no longer decides; `.claude/settings.json` and `.claude/settings.local.json` still apply as before. With review-cycle absent or its gate switched off, a ready pull request waits for your next message, as it does in a headless `claude -p` session, where `/config` lists no plugin's settings.

A status in the band colors only its mark, not the words beside it. Each other workflow reads ` · CodeQL ` in the normal text color with its mark carrying the state: `●` blue while it runs, `✓` green once it passes, `✗` red when it fails. A line's own status does the same: `✓ ready to merge` and `✓ checks passed` color only the `✓` green, a blocked line only its `⚠` yellow, a failed job only its `✗` red, and the running workflow only its `●` blue. The running `●` and the failed `✗` had drawn uncolored, since their names are links. An error such as `gh failed` still reads red. A mark is drawn whole when a line is too wide for the band; the plain text beside it is cut first.

pr-watch no longer gives up on your pull requests when GitHub cannot be reached. A dropped connection, a laptop offline, or a 502 to 504 from GitHub's gateway used to show `gh`'s raw error in red at once and count toward the 8 failed reads that end a watch, so some 15 minutes offline stopped every watch and told Claude it had given up. Now the line keeps what it last showed, adds a dim `· offline, retrying` from the second such read, and stays: one read at a time tries GitHub, 15 seconds after the last, doubling up to a minute, and every line drops the note as soon as GitHub answers anything. After 15 minutes out of reach a toast names the host and `gh`'s reason once, in case a host or proxy is wrong. The watch tool says when its first read could not reach GitHub. Other failures, such as a refused token or a missing pull request, still show in red and still end the watch after 8 in a row.

A pull request opened after a push now takes over the push's line in place. After `git push` then `gh pr create`, the `⟳ push <branch>` line and the new pull request's line had stacked until the push line's own next read found the pull request, up to about 10 seconds or longer; now the pull request's first read, about a second after it is watched, puts it in the push line's row and drops the push line, keeping what Claude was told of either. This applies within one repository; a push to a fork is still handed to its pull request upstream by the push's own next read.

A prompt with no news kept for it no longer writes pr-watch's kept-news store, so a store that refuses writes no longer shows "could not add its news to your prompt" on every message. When a prompt can neither re-read a pull request's ready line nor put back the news it took, pr-watch now says both: the toast about your prompt keeps the error that stopped it, and a second toast says the news was lost.

A running line now says what its workflow still waits on. Once some of its jobs have finished, it names those left, as in `● CI: Windows ████████████████▉░░░░░░░ 3m29s / ~4m58s`, marking each that has not started `queued`, or counts them past two; a long job name is cut at 24 characters. A re-run now shows how long it has run, as in `● CI re-run: Tests 1m12s`, timed from its attempt's start, which pr-watch asks GitHub for once per attempt, again a minute later if that fails, and no more once GitHub refuses; it still draws no bar, since re-running the failed jobs takes less than the whole workflow. Workflow-length lookups now give up after 10 seconds, so a slow one no longer holds up a pull request's next read.

## 0.4.1 (2026-10-13)

### Fixed

Each read of a pull request costs one point of GitHub's GraphQL quota instead of two: an open pull request is read for its head commit's runs and a merged one for its merge commit's, where every read asked for both. The 5,000 points an hour are shared with every `gh` call you and Claude make, so pr-watch now reads the quota left from each answer, and while fewer than a tenth remain it reads every watch on that host once a minute, after a push or merge too, until the quota recovers.

pr-watch pauses when GitHub rate-limits it, and stops polls that would never end. A rate-limited read pauses every watch on that host, whose lines say `rate limited until HH:MM` and are read again as the pause ends. When the last read left no quota, the pause waits for its reset; any other limit waits a minute, doubling each time it is hit again, up to 15 minutes. Other read failures are retried after 10 seconds, doubling up to 5 minutes. After 8 failed reads in a row, about 15 minutes, pr-watch stops watching, toasts why, and tells Claude, so nothing claims to be watching what it cannot read. A line that has shown the same state for half an hour while it waits on a person, such as a pull request waiting on review, conflicts or failed checks, or a failed merge, is read every 5 minutes instead of every minute. Comments and re-runs on it can therefore take up to 5 minutes to reach you.

What is running now shows in blue instead of yellow: the running workflow's name, its progress bar, and the ● beside any other workflow still running. Green still means passed or ready, red failed, and yellow is kept for a pull request that is blocked, such as one with conflicts or requested changes.

pr-watch no longer tells Claude a pull request is ready to merge after it has merged. A message pr-watch submits runs only once Claude's turn ends, so "#46 ready to merge" read mid-turn arrived after Claude had merged #46 in that same turn. News about a pull request's checks, reviews and comments that arrives during a turn is now held until the turn ends, each line once, and survives a reload of the plugin meanwhile. A pull request it calls ready is read from GitHub again first: if it merged or closed meanwhile, or a later read found it no longer ready, the "ready" line is dropped and the rest is sent; a read that fails counts as still open. Those reads run side by side, so several ready pull requests do not wait on each other. A message that says a pull request is ready to merge now says so first, ahead of failures and comments. pr-watch also no longer wakes Claude with "merged, and the merge commit's checks passed" for a merge Claude made itself: Claude already knows it merged, and a failure on the merge commit still wakes it. A merge GitHub makes later on `--auto` still wakes it either way. The toast and the status line still show both.

## 0.4.0 (2026-10-08)

### Added

A pull request Claude merges with `gh pr merge <number, URL or branch>` now gets a line even when pr-watch was not watching it, such as a version PR a workflow opened: the line follows the merge commit's runs on the base branch, and Claude is told when they pass or fail, as for a pull request it opened. With `--auto`, the line follows the open pull request until it merges. A bare `gh pr merge` of the current branch is not followed, since after `--delete-branch` or on a fork's branch nothing names its pull request; neither is a merge run after a `cd` in the same command or with a `GH_HOST=` prefix, nor a pull request merged more than two minutes before the command started, so a command that only mentions an old merge adds nothing.

Claude can now watch a pull request it did not open, such as a teammate's or one you point it at, with pr-watch's `watch` tool, instead of polling `gh pr checks` or sleeping. The tool answers with what the pull request shows now, and pr-watch then tells Claude when that changes, as for one it opened. `unwatch` stops watching a pull request or a pushed branch, and `watches` lists what pr-watch is watching and what each line shows.

## 0.3.0 (2026-10-08)

### Added

pr-watch now tells Claude what its line shows, so you no longer have to prompt it to check on a pull request. It submits a message to the session, which runs once Claude is idle, when GitHub reports a watched pull request ready to merge; when a run fails, in any workflow, as soon as its first job does, once per run and attempt; when the pull request has merge conflicts or a reviewer requests changes; when a merge's or a push's checks pass; and when someone other than you comments on or reviews it. Each is told once while it lasts, and the message says it is news, not a request to merge.

Two new settings in `/config` choose how much Claude hears. Wake Claude is `off`, `checks` or `checks and comments` (the default). Bots wake Claude is `never` (the default), `reviews`, which lets a review bot such as CodeRabbit or Copilot through but not plan or coverage comments, or `comments and reviews`. Changing either reports no history of comments, and whatever still lasts when waking is turned back on is told once.

After ten reads in a row whose only news was comments and reviews, those stop waking Claude until other news comes, so a chatty bot cannot keep it busy.

### Fixed

A running workflow's estimated length is now the median of its last 10 successful runs, leaving out re-runs, instead of its single latest one. A short run off a release branch or a re-run of a few jobs no longer sets the bar: one pull request showed `~2m13s` while its CI took about four minutes. The estimate is also learned again once each run of that workflow finishes, so it follows the workflow as it gets faster or slower instead of keeping the first length pr-watch saw. A known estimate stays when that lookup fails.

## 0.2.0 (2026-10-05)

### Added

A merged pull request whose checks passed now leaves the band on its own: every run on the merge commit has to be done and 90 seconds past the merge, and the line goes 5 seconds after the band's next read sees both. Before, the `✓ main checks passed` line stayed until your next message.

A merge whose checks failed now stays until they pass. The band reads it once a minute, every 10 seconds while a re-run is going, and clears it the same way once a re-run passes. Your next message no longer clears it; the `×` still does. When Claude runs `gh run rerun` or `gh workflow run`, the band reads every watched pull request at once, as it does after `git push` or `gh pr merge`, so the re-run shows within seconds rather than at the next minute's read.

A branch Claude pushes now gets a line in the band: `⟳ push feat/x · ● CI` with the same progress bar and marks, then `✓ checks passed` or the job that failed, with a toast. It follows the runs on the branch's newest commit and clears the way a merge does: a few seconds after its checks pass and 90 seconds have gone by since the push, or, when they fail, once a re-run passes. Pushing the branch again starts its line over. Before, a push to a branch with no pull request showed nothing.

A push to a branch that heads an open pull request shows that pull request's line instead, the upstream one when the branch is on a fork, adding it if the band was not already watching it. A branch is read from the push's output, `--porcelain` included, and counts when the push moved it, even if the same push had another branch rejected. A push that moved no branch (a delete, a tag, `Everything up-to-date`) adds no line, and `git push -q` prints nothing to read. A `--dry-run` prints what a push would, so it gets a line: a new branch leaves at its first read, and an existing one shows its current checks. A branch gone by the time it is read leaves at once, and one that cannot be read at all, such as on a host `gh` does not know, leaves after 90 seconds rather than staying as an error.

### Fixed

A merged pull request's line now names the branch it merged into, `#140 merged into main · ● CI`, while that branch's checks run, pass or fail. Before, it read `#140 merged · ● CI`, which looked like the pull request's own checks still running; only the passed and waiting lines named the branch, and they now read `✓ checks passed` and `○ waiting on checks` after the same lead.

## 0.1.0 (2026-10-04)

### Added

A merged pull request now stays in the band and follows its merge commit's runs on the base branch, such as a Release workflow on main: `#128 merged · ● Release` with the same progress bar and marks, then `✓ main checks passed` or the job that failed, with a toast. It keeps reading for 90 seconds after the merge in case a later run starts, and the settled line then stays until your next message. Before, a pull request left the band the moment it merged, so what the merge started on the base branch went unseen. A merge whose commit starts no runs within 90 seconds still leaves, as does a pull request closed without merging. The same `gh api graphql` read carries the merge commit's runs; the only extra call is the one that learns a base-branch workflow's usual length, once.

A new plugin: a line above the prompt for each pull request Claude opens with `gh pr create`. While the workflows the merge waits on run, the line shows a progress bar for the longest of them, measured against that workflow's last successful run, with the other workflows as marks. Once they finish, it reads ready to merge, names the job that failed with a link to its log, or says what blocks it: conflicts, changes requested, or a branch behind its base. A toast says when a pull request turns ready or a job fails in a workflow the merge waits on. Hover a line and press × to stop watching it; a pull request that merges or closes leaves on its own. Needs `gh` logged in; built and tested against Claude Code 2.1.289.

### Fixed

The band now reacts to Claude's own `git push` and `gh pr merge` within a second or two, rather than at its next slow poll. A pull request that had settled (failing, ready, or waiting on a review) was read only once a minute, so a fix Claude pushed could take up to a minute to show its new runs. After a push or a merge, every watched pull request is read at once and then every 5 seconds for a minute while GitHub starts the new runs. A push from your own terminal still shows at the next poll.

Generated by oakum 0.22.0.
