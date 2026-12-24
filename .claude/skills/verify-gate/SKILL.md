---
name: verify-gate
description: Check a change to review-cycle's gate in real Claude Code sessions, against throwaway repositories. Use after changing the gate, act_on or the status tool in plugins/review-cycle/hooks, before the branch ships, and after a Claude Code update. Not for docs, prose or tests alone.
---

# Verify the gate

`pnpm test:hooks` raises every event itself and runs no real process, so it cannot show that the module loads in Claude Code, that the gate reads real git, or that an agent gets from a refusal to a grant. These cases do:

```bash
bash .claude/skills/verify-gate/cases.sh
```

The cases run at once, on the plan's limits: 25 seconds and an estimated $0.17 for all of them on Claude Code 2.1.358. `gh` is a stand-in, so nothing reaches GitHub. Name cases to run only those (`cases.sh asked_merge status`); each is a `case_<name>` function in the script.

1. **Run every case.** `control_push` runs without the plugin and `reviewed_push` with a review: both must land their push, or the refusals prove nothing.
2. **Add a case for what you changed** when no case reaches it, and only when the hooks kit cannot show it. Judge it by its effect (a ref on the remote, a call the stand-in logged) and by words only the intended refusal prints: `review-cycle:` opens every refusal, a crashed gate's included.
3. **Compare with the released gate** when a case fails, to tell your change from a Claude Code update: extract the last release's `plugins/review-cycle` with `git archive` into a scratch directory, then run the case with `PLUGIN_DIR` set to it.
4. **Report** each case's verdict and why a failed one failed. `FAIL` says the behavior was not shown, not whose fault that is: the gate may be wrong, its wording may have changed, the agent may never have run the command, or the session or a reviewer may have died. Read the transcript it names before blaming the gate, and run the case again only when the cause was the agent or the session.

A change to the review skill's or a reviewer's text is checked by `plugins/review-cycle/evals` instead.

A lookup the stand-in cannot answer makes the gate refuse for the wrong reason. Before blaming the gate for a merge case, read `gh.log` beside the transcript.
