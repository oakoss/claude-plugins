# Pull request body

The default title and body for a pull request the ship skill opens. A repository's own `PULL_REQUEST_TEMPLATE.md` takes priority: write each of its sections by the rules below. Follow its comments on what to write and which sections to drop, one that covers the whole file included ("remove empty sections"), then remove them. Keep every heading and required block they do not say to drop.

In a repository that squash-merges with the pull request's title and body as the message, they become the commit on the default branch. The branch's commits stay on the pull request, one click away through the `(#N)` in the title, so the body summarizes; it does not retell.

## Template

```markdown
<What changes for the user, and why, in one or two sentences.>

## Changes

- **<Area>:** <the outcome, in one line>.
- **Release:** <package> <level>.

## Review focus

- <Where a reviewer should look hardest, and why.>

## Verification

- `<command>` <result: counts or exit status>.

## Review

Recorded by review-cycle:

- <tier> tier (<its reason>): <n> iterations, <n> findings fixed, <n> deferred.

## Known issues

- <What was deferred or left alone, in one line> (<why>; <tracker id>).

### Open questions

- <A question the work raised that nobody could settle.>

Closes <id>
```

## Rules

- **Title:** the repository's convention (conventional commits where it uses them), stating the behavior change in at most 72 characters. For a branch with several commits, summarize the branch rather than copy one commit.
- **Lead:** one or two sentences. A reader who stops there knows what the pull request does and why. If anything must be done after merging, say so here.
- **Changes:** one line per change, stating the outcome, not the mechanism. A branch with several commits gets one bullet per change, not per commit. Keep a dropped approach when it rules out an obvious alternative, with the reason in one line.
- **Release:** each package the bump files name, with its level (`pr-kit minor`, `review-cycle patch`), or `none` when the bump file releases nothing. Leave the line out in repositories without bump files.
- **Review focus:** one or two places that carry the risk. Leave the section out when nothing stands out.
- **Verification:** the checks that ran for this pull request and what they printed. Never a check that was only configured, and never a narrative of how review went. Tick a box only for a check you saw pass on the branch as it is now, or on its stack's top layer; leave the rest unticked and say what remains. Give each skipped or deferred check its own line, with when it will run or that nothing is set to run it.
- **Review:** what review-cycle recorded for the branch, from its status tool's `branch` field; leave the section out without review-cycle. It opens `Recorded by review-cycle:`, since only reviews run on this machine are recorded. One line per kept cycle, oldest first: its tier and the reason in parentheses, then its iterations, findings fixed and findings deferred, leaving out any the cycle did not record rather than writing zero. With no kept cycle, one line: `Reviewed in <rounds> rounds before push.`; with no rounds either, leave the section out. Add the section after Verification in a repository's own template too.
- **Known issues:** only when something was deferred or left alone, or a question stays open, with the follow-up's tracker id when one exists. Open questions go under `### Open questions` inside it. Leave the section out otherwise.
- **Closes:** one line per work item the branch finishes, in the tracker's own format (`cpl-v0gn`, `#42`, `ENG-123`). A related item the branch leaves open gets a `Refs` line instead.
- **Leave out:** the story of how review went, which the Review section's figures replace, conversation history, screenshots, and agent attribution.
- **Lines:** one line per bullet. GitHub rewraps the squash message, so a long bullet breaks across lines in `git log`.

## Revising a body

For a pull request that already has a body. Where this and the rules above disagree, this wins.

Start from the current body (`gh pr view <number> --json body --jq .body`) and change only the words you can replace. A body does not say who wrote a line or which commit a result ran on, so do not guess either.

- **What you can write again** (the lead, Changes, Release, Review focus and Known issues from the branch; Review from what review-cycle records now): write those words again. A line or a detail in them that the source could not have given you stays, such as the reason a person added to a bullet.
- **A check's result:** replace it with a run you made. One you did not run again keeps its words and its tick; when you know commits came after it, say so beside it.
- **Everything else** stays word for word where it is: notes, risks, credits, links, screenshots, and `Closes` and `Refs` lines, which end the body. Add a `Closes` line there for each item the branch now finishes, in place of its `Refs` line if it has one. Remove a line only when the branch contradicts it.
- **Before publishing,** read the current body again and fold in any edit made since.
- **Tell the user** each line or detail you removed, with why, and each result or Review entry you kept without checking it again.

## Example

Before, as #179 shipped (excerpt):

> - **Stale entries whatever the query**: every entry settled more than 90 days ago comes back on every read, ahead of all others, counted as `reopened`; `matched` counts the rest. The query filter used to hide them, though they are open again by design.
> - **Paging rule in the skill**: read through every reopened entry; then, if `matched` is 0, read again, once, without `query` from offset `reopened`; either way, read on only while entries bear on the change. A simulation of 16 reader variants over 9 ledger shapes found nothing missed, nothing read twice and no loop.

After:

```markdown
Reviews load less context: the ledger read is capped and ranked by the change, and the review skill is a fifth smaller.

## Changes

- **Ledger read:** at most 8,000 characters, ranked by the change's words, with paging.
- **Stale entries:** settled over 90 days ago, they come back on every read, first.
- **Review skill:** pruned from 75,831 to 60,353 characters, with a size cap test.
- **Phase-file split:** reverted; a fresh session skipped its pointers, so later phases ran from memory.
- **Release:** review-cycle patch.

## Review focus

- The ledger paging rule in `skills/review/SKILL.md`: a reader must reach every stale entry exactly once.

## Verification

- `pnpm test` 3,339 passed; `pnpm test:hooks` 486 passed, 0 failed.
- Lint, typecheck, `claude plugin validate --strict` and `oakum check --strict` exit 0.
- Removing the stale-first ordering or the size cap fails its spec.

## Known issues

- The 500-line cap counts the trailing newline, so it allows 499 lines (left alone).
- Loading later phases only when reached needs a mechanism sessions follow (cpl-qxgl).

Closes cpl-v0gn
```
