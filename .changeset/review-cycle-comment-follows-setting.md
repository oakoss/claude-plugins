---
review-cycle: minor
---

A comment on GitHub now follows your Stop before setting instead of
always asking. That covers `gh pr comment`, `gh issue comment`, a
`gh pr review` that does not approve, and the REST, GraphQL and GitHub
MCP paths that comment. A comment sits on the same rung as opening a
pull request: with Stop before at `merge` or `release` it runs without
asking, and the agent is told it ran unasked as for a push. At `push` or
`open PR` it still needs your request. Asking for Pullfrog's review in a
comment, for example, no longer stops when your setting lets pull
requests open.

When a comment is refused, the step the agent is handed now names the
pull request or issue it lands on ("comment on #446", or
`other/x#446` for another repository) instead of the sample `#116`, and
reads as a comment rather than a reply to a review. `gh issue comment`
and the GitHub MCP server's `add_issue_comment` name their issue the
same way, so a grant to comment there covers them. A comment the gate
cannot place, such as GraphQL's `addComment`, which names its subject by
a node id, is refused at the rung saying so, with no sample number, and the agent
is told to comment by number instead.

Taking back what someone wrote never runs for the agent, whatever the
setting, and a grant to comment does not cover it: dismissing or
deleting a review, deleting a comment (`gh pr comment --delete-last`
and `gh issue comment --delete-last` included), hiding or showing one
again, and reopening a resolved thread. The refusal hands you the
command to run, and with the Publish gate off they run as before.

A top-level comment now spends only itself once it posts, so a second
comment on that pull request asks again. A grant to reply on review
threads still stands through its replies, whether the comment posted
before them or after.

Replies and resolves on review threads still follow `prUpdates` through
the reply tool. A release, a force push, a remote delete, a push to the
default branch, a tag push and `--admin` still ask whatever the setting.
