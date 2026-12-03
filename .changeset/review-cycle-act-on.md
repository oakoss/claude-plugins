---
review-cycle: minor
---

The agent can now grant a step by quoting the user. A new `act_on` tool
takes the user's words verbatim from their latest message and the step
they ask for, named as the `offer` tool takes it. The quote must stand
in that message, outside any paste. The quote, or the question it
answered, must name the step's verb and its pull request, branch or
version. A release, force push or branch delete must be named outright.
Only a push or pull request of the branch checked out, when it is not a
default branch, may go unnamed ("push it", "ship it"). Subagents cannot
grant.

A grant stands across messages until the step has run, so "merge 446
once CI is green" holds while CI runs. A push grant covers only the refs
it names. A step that fails leaves its grant standing. Each grant shows
one line on screen ("merge #446 granted by "merge 446"").

To take grants back, the agent calls `act_on` with `cancel: true` and a
quote of the user's words. A message with "wait", "stop", "don't", "do
not", "hold", "cancel", "abort" or "no" holds every standing grant until
the agent quotes that message with `act_on`. Ending the session (or
`/clear`) drops them.

Each grant is recorded per repository, keeping the newest 200. When the
user says the agent misread them, the agent calls the new
`consent_misread` tool, which takes the grant back. A misread whose step
already ran is shown on screen at once. The status tool's new `consent`
section lists the standing grants and counts this version's grants and
misreads.

A bare yes to the question `offer` writes still grants as before.
