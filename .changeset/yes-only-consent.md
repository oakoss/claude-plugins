---
review-cycle: minor
---

Consent is now your stop-before setting or a yes to the agent's question, and nothing else you write. A push or pull request below your rung runs; at or past it the gate refuses and the agent ends its reply with one question from `mcp__review-cycle__offer`, and only a bare yes to that question ("yes", "ok", "ok, lets do that") runs the step it names. Requests in your own words ("push it", "ship it", "merge 46", "merge it once CI passes") grant nothing, and holds and mentions ("don't push yet", "anything else before we merge?") hold nothing: to stop a step your rung allows, press Esc or change the setting in `/config`. A message you type while the agent is working leaves the current grant as it is. When the gate is wrong, run the step yourself with `!`.

A release always asks its own question, whatever the rung: the `never stop` rung is gone and a saved one reads as `release`, and a yes to "Merge #130?" no longer releases oakum's version pull request, which asks "Release #130?". The `commit` rung is gone too and reads as `push`, along with the commit and finish offer questions and the status tool's `mayCommit`. A do-epic job starts only from the typed `/pr-kit:do-epic <id>`, not from "do epic <id>" in a message, and ends at your next message that starts a turn. A yes to "Release #N?" covers that pull request alone, and the status tool names a retired rung it read.

Breaking for headless runs: `claude -p "ship it"` no longer grants a push or pull request. Set the stop-before rung to `merge` for those to run.
