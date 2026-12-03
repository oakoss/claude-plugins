---
review-cycle: minor
---

The agent can now grant a step by quoting the user. A new `act_on` tool
takes the user's words verbatim from their latest message and the step
they ask for, named as the `offer` tool takes it. The quote must stand
in that message, outside any paste. It is refused when it holds a stop
word, or follows one in its sentence, so "don't merge 446" never grants
"merge 446". A quote that names a step or a target is read on its own
words. Only a bare "yes" or "do it" takes them from the question it
answered. A release, force push or branch delete must be named outright.
Another repository's pull request must be named with its repository.
Only a push or pull request of the branch checked out may go unnamed
("push it", "ship it"), and only when that branch is known not to be a
default branch. Subagents cannot grant. The same quote and step grant
once per message.

A grant stands across messages, so "merge 446 once CI is green" holds
while CI runs. A merge of several pull requests ("merge 377 and 378")
spends each one as it merges, including a merge named by its branch,
which spends the pull request GitHub resolves it to. An approval or a
reply covers only the pull request it names. Every other step is spent once it has run,
whichever grant or setting let it through. A push grant covers only the
refs it names, and never deletes them. A step that reports an error
keeps its grant, except a release, force push or delete, which may have
run anyway. Each grant shows one line on screen ("merge #446 granted by
"merge 446"").

To take grants back, the agent calls `act_on` with `cancel: true` and a
quote of the user's words. A message with "wait", "stop", "don't", "do
not", "hold", "cancel", "abort" or "no" holds every standing grant; "no
problem", "no worries", "no rush", "no need" and "no doubt" do not. A
grant made later releases only the held grants of its own step whose
targets it names, so "wait, don't merge yet. approve 447 though" leaves
the merge held. Ending the session (or `/clear`) drops them.

Each grant is recorded per repository, keeping the newest 200. When the
user says the agent misread them, the agent calls the new
`consent_misread` tool, which takes the grant back. A misread whose step
already ran is shown on screen at once. The status tool's new `consent`
section lists the standing grants and whether each is held, and counts
this version's grants and misreads. It also says when a grant could not
be recorded or the tools could not be registered.

A bare yes to the question `offer` writes still grants as before.
