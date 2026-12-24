---
name: merge
description: Merge a pull request the user asked to merge, or a github/gh-stack stack of them, by the repository's merge method. Use when the user asks to merge ("merge 47", "lets merge it", "merge the stack", "merge up to #42").
---

# Merge

Merge what the user asked for, in one command, then report what landed. The user's request names what merges: this skill runs only on an explicit ask, never offers a merge itself, and arms auto-merge (`--auto`) only when the user asked for auto-merge by name. A merge asked for once something has happened ("merge 12 once CI is green") follows **Asked ahead of time**, below. review-cycle's gate grants a merge only through its `mcp__review-cycle__act_on` tool: a merge runs when their stop-before setting is `release`, and otherwise needs a grant. Then, before merging, call act_on with the words of the user's message that ask for the merge, verbatim, as `quote`, when no stop word in it (wait, not yet, hold, don't) is about the merge, and the step (`merge` with the pull requests as `pulls`, a list); when act_on says their words do not cover it, ask them in your own words, end your turn, and call it again with their answer. Merging the version pull request is a release, which the user must name, whatever the setting: grant it as step `release` with the pull request in `pulls`.

Run every command that writes as its own Bash call. A gate such as review-cycle's judges a merge alone; when it refuses one, report its words and stop, or ask the user as it says, since a refusal is never retried in another shape. Name each pull request in the question by its number ("merge #41 and #42?"), one in another repository than the session's as `owner/name#n`, and end your reply on it: a bare "yes", or the number alone, takes what it grants from that last line. Pass `--admin` only when the user asked for it in so many words.

## 1. Orient

The pull request is the one the user named, or the current branch's when they named none.

```bash
gh pr view <number> --json number,state,isDraft,mergeStateStatus,baseRefName,headRefName,headRefOid,url
gh repo view --json squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed,deleteBranchOnMerge,defaultBranchRef
gh api -X GET 'repos/{owner}/{repo}/stacks' -f pull_request=<number>
gh pr list --base <headRefName> --state open --json number,headRefName
```

- **Not mergeable yet:** stop and say why when `state` is not `OPEN`, `isDraft` is true, or `mergeStateStatus` is `BLOCKED`, `BEHIND` or `DIRTY`, and offer `/pr-kit:fix-ci` for failing checks or `/pr-kit:fix-merge-conflicts` for conflicts. For `BEHIND` against the default branch, offer "push it" from a checkout of `headRefName`: ship's update merges the default branch in and pushes. For a stack layer, ship's stack path offers `gh stack sync` or `gh stack rebase --no-trunk` instead. Against any other base, say ship does not merge it. `UNSTABLE` means a check has not passed: one that failed, or one still running. Read them with `gh pr checks <number> --json name,bucket`, and the required ones with `gh pr checks <number> --required --json name,bucket`; both exit 0 while checks are pending, and when none is required the second exits 1 with `no required checks reported`, which means no check is required. Ignore `pass` and `skipping`. When any is `fail` or `cancel`, name it and ask before merging. When the others are `pending`, at least one check is required and every required check is `pass` or `skipping`, merge, and name the pending ones in the report as still running: the repository does not require them, so a merge the user asked for does not wait on them. When no check is required, or a required one is pending, name the pending ones and ask. `UNKNOWN` means GitHub has not computed it yet: read it again once before stopping. When the user asked for auto-merge by name, `BLOCKED` and pending checks are what it waits for, so go on to step 2 past them, though a draft, a conflict or a failed check still stops it.
- **Method:** the one merge method the repository allows (`squash`, `merge` or `rebase`, from the three `…Allowed` fields), or the one the user named. When several are allowed and the user named none, ask once which.
- **Stack:** the stacks call answers `[]` for a pull request in no stack. Any stack it lists makes this a stack merge: follow **Stack**, below. Merging a layer by itself with `gh pr merge` would merge it into the layer below, not into the trunk.
- **Built on, but no stack:** when the stacks call answers `[]` and `gh pr list` lists open pull requests based on this one's branch, they are layers GitHub does not know as a stack. A plain merge leaves their branches holding this pull request's original commits, which after a squash merge can conflict with the default branch and take a rebase and a force-push to clear. Follow the chain up, running the same `gh pr list` for each listed branch until it lists none. Merge nothing: name them, and give the user the command to link them, to run in their own terminal: this pull request's number, then each one above it (`! gh stack link <number> <number above>…`). Run here, the link needs a push and pull requests that the user's setting allows or their words grant through act_on, which a grant to merge does not. When a branch has more than one pull request based on it, they form no single stack: name them, with no command. Once linked, a new ask to merge finds the stack. Say too that asking again without linking, in a plain "merge <number>", merges this one alone: when this stop already named them earlier in the conversation and the user asks again to merge this one, merge it by step 2.

## 2. Merge a pull request

```bash
gh pr merge <number> --<method> --delete-branch
```

`--delete-branch` removes the local branch too, moving a checkout of it to the default branch. Add `--auto` when the user asked for auto-merge by name.

## 3. Report

The merge commit on the default branch (`gh pr view <number> --json mergeCommit,mergedAt`, where after a stack merge `<number>` is the top pull request of the set, never the stack's number), every pull request it merged, and what is left: open layers above it, a version pull request the merge triggered. An empty `mergedAt` right after the merge means it has not merged yet, as when a merge queue took it: say so rather than report it merged. Bringing the local default branch current (`git pull --ff-only` on it) needs no question.

Then, in a repository with a `.config/tm.toml`, close the tm items the merge finished: once the default branch is current, run `tm git scan` and report what it moved. A tracker ship already closed, such as beads, needs nothing here.

When pr-watch's watch tool exists and the repository has an open release pull request, one whose head branch (`gh pr list --state open --json number,headRefName`) is `version-packages`, ends in `/version-packages`, or starts with `changeset-release/`, call the tool on it without `wake`, so its rebuild and checks show above the prompt. Never offer or run its merge: merging it is the release, and stays the user's ask.

## Asked ahead of time

The user asks for the merge once, and it runs when what they said to wait for has happened.

1. **Record it first.** Call act_on at once, as above, with only the pull requests they named, before you ask anything: it takes only their latest message, and the grant then stands until the merge runs, whatever they say in between that is no stop.
2. **Ask now, not later.** Run step 1's reads and ask what they raise while the user is here: the method ("Merge #47 by squash or rebase?"), the set of a stack, layers above it GitHub does not know as a stack, or a version pull request, whose merge is a release they must name. An answer that names more than they first asked for, such as a stack's set or the release, takes its own act_on. Not mergeable yet is no stop here: say what holds it, and wait.
3. **Wait.** Do both, when they apply:
   - **For checks**, run `gh pr checks <number> --repo <owner/name> --watch` in the background. When it ends, read `headRefOid` again, then every run on it, `gh run list --repo <owner/name> --commit <headRefOid> --limit 200 --json databaseId,name,status,conclusion`, then `gh pr checks <number> --repo <owner/name> --json name,bucket`, in that order: a job that waits on another is not listed until it starts, but its run is not `completed` until it ends. The checks are done when every run is `completed` and the checks list some and none is `pending`, and when any is `fail` or `cancel`, name it and ask. A run that is `waiting`, or concluded `action_required`, waits for someone's approval, and one concluded `failure` or `startup_failure`, and not passed since, may have run no job, as from a broken workflow file; the checks may show neither: name it and ask. While any other is unfinished, run `gh run watch <run-id> --repo <owner/name>` in the background, then read all three again. `no checks reported` means they may not have started, and a pull request GitHub calls ready right after a push proves nothing about them. On that, or an error from `gh`, run it again after a minute; when it repeats, tell the user and ask.
   - **For anything else that holds the merge**, such as a review, call pr-watch's `watch` tool on each with `wake`, even one you opened, and again after a resume: it wakes you when GitHub calls the pull request ready. Without the tool, or when its answer says waking is off, tell the user you will not hear when it is ready.
4. **Merge.** Once what they said to wait for has happened and nothing is left to do on it (no review thread unanswered, no fix unpushed), read step 1 once more and merge without asking again: the grant still stands, so act_on is not called again. Ask instead when someone else has pushed to it since they asked, when a check has failed and not passed since, or when merging it takes stack layers they did not name.

Ask about the merge nowhere else, such as at the end of ship's report.

## Stack

For a pull request in a github/gh-stack stack, `gh stack merge` replaces step 2. It merges the pull request and every unmerged layer below it into the trunk, all or nothing, and GitHub rebases the layers above onto the new trunk itself.

**Name the set.** Read the layers bottom up from the stacks call's `pull_requests` (an unmerged one has `merged_at: null`): the merge takes every unmerged layer from the bottom up to the pull request, or every unmerged layer for "merge the stack". Unless the user's setting merges unasked, or they already named every layer of it, ask once, naming every one ("merge #41 and #42?"), and end the turn: "merge the stack" or "merge up to #42" names no set the user has seen. When they answer, call act_on with their words and step `merge`, every layer of the set in `pulls`. Read every layer in the set with step 1's `gh pr view` and apply its stops to each, since `gh stack merge` itself checks only that each is open and not a draft.

**Pick the number.** `gh stack merge` reads a bare number as a stack's number first, then as a pull request's. For "merge the stack", pass the stack's own `number` from the stacks call. For a pull request, check that its number is no stack's: `gh api 'repos/{owner}/{repo}/stacks/<number>'` must fail with `HTTP 404`. When it answers, `gh stack merge <number>` would merge that other stack: stop and tell the user to run `gh stack merge` with no number in their own terminal, from a checkout of one of the stack's branches, and pick #<number> in its wizard; where it cannot prompt it merges the whole stack.

**Merge.** `--yes` keeps it from prompting and merges up to that pull request; without a method it would use whichever was last used. A stack takes no `--auto` and no `--admin`: a request to merge it once ready follows **Asked ahead of time**, and one to merge it past the rules stops here with that said.

```bash
gh stack merge <number> --yes --<method>
```

Run it as its own Bash call with nothing before it, not even a `cd`: the gate cannot tell which pull requests a stack merge beside other commands reaches.

**Sync, when layers stay open.** The local branches of the open layers are stale until `gh stack sync`, which force-pushes every layer with a lease, so offer it rather than run it: "Force-push the stack with a lease?". When the user agrees, run it as its own Bash call with nothing before it, not even a `cd`, which would change whose stack it pushes. When it runs, read its output, not its exit code: a diverged stack prints `Sync aborted` and exits 0 having changed nothing, so report that, and that the stacks on GitHub and here disagree.

Change the stack itself (`gh stack modify`, `gh stack switch`) only from the user's own terminal: both are interactive, so give the command and say why.
