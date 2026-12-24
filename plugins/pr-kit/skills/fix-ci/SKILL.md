---
name: fix-ci
description: Drive a pull request's CI checks to green — watch the check set, diagnose the root failure, apply the smallest fix, route it through review, then commit and push; repeat until green. Use when the user asks to "fix CI", "get the checks green", "loop on CI", or "the PR build is failing".
argument-hint: "[<pr number or url>]"
---

# Fix CI

Iterate on failing PR checks until they're green. Getting CI green inherently requires pushing, so this skill commits and pushes — but every fix goes through review first, and hooks are never bypassed.

## Source of truth

Use `gh pr checks` for the check set — it covers **all** PR-attached checks, not just GitHub Actions (`gh run list` misses external checks). Re-read it after every push; the set can change.

```bash
gh pr view <number> --json number,url,headRefName,headRefOid,baseRefName
gh pr checks <number> --json name,bucket,state,workflow,link
```

`$ARGUMENTS` may name the PR; otherwise use the current branch.

## The loop

Each round:

1. **Read the check set.** If checks are still pending, watch them: `gh pr checks <number> --watch --fail-fast`. If they've already failed, skip the wait and diagnose.
2. **Diagnose one failure.** Take a single failing check and find the root error — the first actionable failure, not a downstream symptom. For GitHub Actions, read the failed logs:

   ```bash
   gh run view <run-id> --log-failed
   ```

   For an external check, follow its `link` to find the failing command or service.
3. **Apply the smallest safe fix** for that one cause. Don't batch unrelated fixes into one round — one cause at a time keeps each push diagnosable.
4. **Review before it leaves your machine.** Route the fix through your review gate so it's never pushed unreviewed:
   - If `review-cycle` is installed: invoke `/review-cycle:review` via the Skill tool. It commits the fix, reviews what no reviewer has seen, and applies its fixes, tiering a one-line lint correction down to a light pass. Its gate then admits the push only if a reviewer saw everything it publishes, and only if the user's setting allows it or their words granted it through act_on.
   - If not: show the diff and get the user's OK before pushing.
5. **Commit and push.** With review-cycle the review commits the fix; without it, `git add` the reviewed files and commit — never `--no-verify`. Edit nothing between the review and the push: an edit after the review is content no reviewer saw. With review-cycle installed, the gate grants a push only through its `mcp__review-cycle__act_on` tool, and "fix CI" asks for no push: unless their setting allows a push, before each push ask the user in your own words whether to push the branch, naming it, or, on a layer of a github/gh-stack stack, whether to push the stack, and end your answer on that question. When they answer, call act_on with their words, verbatim, as `quote`, and step `push` with the branch, or step `stack-push` on a stack layer; a grant covers one push, so ask again before a later round's. Skip the question when the `mcp__review-cycle__status` tool reports `mayPush` true, as under the setting or a job started with `/pr-kit:do-epic <id>`: the push needs no grant then, and nobody may be there to give one. On a layer of a github/gh-stack stack (`gh stack view --json` lists the branch), push with `gh stack push` instead, after `gh stack rebase --upstack` when layers sit above it, each as its own command with nothing before it, not even a `cd`, since the gate refuses a plain push of a layer and can refuse a stack push beside other commands; a rebase that stops on a conflict is aborted with `gh stack rebase --abort` and handed back.
6. **Re-check** the full set and repeat, within the round cap below. Read `headRefOid` again after a push, then every run on it, `gh run list --commit <headRefOid> --limit 200 --json databaseId,name,status,conclusion`, then the check set, in that order: a job that waits on another is not listed until it starts, but its run is not `completed` until it ends. Call the checks green only when every run is `completed` and the set lists some, each `pass` or `skipping`. A run that is `waiting`, or concluded `action_required`, waits for someone's approval: hand back, naming it. One concluded `failure` or `startup_failure`, and not passed since, may have run no job, as from a broken workflow file, which the checks may not show: diagnose it as a failure. While any other is unfinished, `gh run watch <run-id>`, then read again.

## Guardrails

- **One failure cause per round.** Minimal, low-risk fixes before any broader change.
- **Flaky checks:** retry once, only to tell a flake from a real failure; a retry pushes nothing, so it is not a round. A pass on retry fixes nothing: read the failed attempt for what stopped it (a timeout, a runner shutdown, a race, a network call), with `gh run view <run-id> --attempt <n>` for its annotations, where a timeout shows only there, and `gh run view <run-id> --attempt <n> --log-failed` for its step logs, since without `--attempt` both read the newest attempt, the one that passed. Report the flake with that cause, or with "cause unknown" and what you read. A second failure is a real one. Never retry again, add sleeps, raise timeouts or skip the check to turn a flake green.
- **Failures unrelated to this PR** that are already green on the base branch: merge the base in, then re-review and push, instead of bloating the PR with unrelated fixes. Use the PR's own `baseRefName` rather than assuming `main`:

  ```bash
  git fetch origin <baseRefName>
  git merge origin/<baseRefName>
  ```

  If that conflicts, invoke `/pr-kit:fix-merge-conflicts` via the Skill tool rather than improvising a resolution mid-loop. In a repository that rejects merge commits on a PR branch, rebase onto the base instead and say so when you hand back.
- **Never bypass hooks** (`--no-verify`) to force a check green.
- **Stop after three rounds, or two on the same check, whichever comes first.** Every round pushes a commit, so a fix for check A that breaks check B — whose fix re-breaks A — writes unbounded commits to a live PR while never tripping a same-check test, because each round visibly changed something. The cap is the real brake; "no progress" is a judgement you will talk yourself out of.
- **Hand back early** when a failure needs human judgment — a flaky infra outage, a genuinely ambiguous test, a fix that would change behavior rather than repair it. Report what you found instead of pushing another round.

## Output

```text
PR #<n> — CI: <green / still failing / stuck>

Rounds:
  1. <check> failed — root cause: <…> — fix: <…> (reviewed via <review-cycle / approved>, pushed)
  2. ...

Flakes: <none / <check> passed on retry — cause: <what stopped it / unknown, read: <…>>>
Current checks: <summary>
Next: <PR URL once green, or what needs a human>
```

## Do NOT

- Do NOT push an unreviewed fix — route through `/review-cycle:review` or get explicit approval.
- Do NOT bypass hooks (`--no-verify`).
- Do NOT exceed three rounds, or two on the same check — stop and report.
- Do NOT bundle unrelated fixes into one round.
