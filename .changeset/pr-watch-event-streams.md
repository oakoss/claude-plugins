---
pr-watch: minor
---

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
