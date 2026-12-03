---
review-cycle: minor
---

You grant a step in your own words now; the exact yes is gone. When the
gate refuses a push, pull request, merge, release, approval or reply past
your stop-before setting, it hands the agent the step. When your latest
message already asks for it ("merge 446"), the agent calls the new
`act_on` tool at once with your words, verbatim, and runs the step.
Otherwise it asks you in its own words and ends its turn, and you answer
however you like ("push it", "merge 446 once CI is green", "ship it"),
which the agent quotes the same way. The `offer` tool and its fixed
questions are removed, and a bare "yes" no longer grants anything by
itself. It grants only when the agent quotes it with `act_on` and the
question it answered names the step.

`act_on` checks your words, not the agent's. The quote must stand in your
latest message, outside any paste. It is refused when it holds a stop
word, or shares its sentence with one before or after it, so neither
"don't merge 446" nor "merge 446, no, hold off" grants "merge 446". It is refused too when its sentence is a question ("should we merge
116?", "any reason not to merge 446?"), unless the question opens with
"can you", "could you", "will you", "would you" or "please", or is the
request alone ("merge 446?"). A quote that names a step or a target is read on its own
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
reply covers only the pull request it names. Every other step is spent
once it has run, whichever grant or setting let it through. A push grant
covers only the refs it names, and never deletes them, so a push that
lands a branch and a tag runs as one push for each. A step that reports
an error keeps its grant, except a release, force push or delete, which
may have run anyway. Each grant shows one line on screen ("merge #446
granted by "merge 446"").

To take grants back, tell the agent; it calls `act_on` with
`cancel: true` and a quote of your words. A message with "wait", "stop",
"don't", "do not", "hold", "cancel", "abort" or "no" holds every standing
grant; "no problem", "no worries", "no rush" and "no doubt" do not. A
grant made later releases only the held grants of its own step whose
targets it names, so "wait, don't merge yet. approve 447 though" leaves
the merge held. Ending the session (or `/clear`) drops them.

Each grant is recorded per repository, keeping the newest 200. When you
say the agent misread you, it calls the new `consent_misread` tool,
which takes the grant back. A misread whose step already ran is shown on
screen at once. The status tool's new `consent` section lists the
standing grants and whether each is held, and counts this version's
grants and misreads. It also says when a grant could not be recorded or
the tools could not be registered. Its `pushRequested`, `prRequested`
and `commentRequested` fields are gone.
