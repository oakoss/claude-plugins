---
review-cycle: patch
---

The status tool now reports a coverage diff that fails as a diff error, not a base error. When the review base read but the diff from it failed, such as a git command timing out, the status gave `reviewBase: null` and put the timeout under `reviewBaseError`, though the base was fine. It now keeps the base it read, and any note on it, and says `could not diff the working tree (<why>)` in `error`, so an agent reading the status looks at the diff, not the base. When the base itself cannot be read, the status is unchanged.

A failure to list what changed now names the base it listed from and the reason, in the status, the tier tool, the review reminder, a reviewer's dropped review and a push refusal: `listing what changed since <base> failed: <reason>`, where the reason is git's first error line or why git could not run. Each said something of its own before, and none gave git's reason. The note on files a command changed says `listing what the command changed failed: <reason>`.

A push whose default-branch lookup git could not run, such as a `git merge-base` that timed out, is now refused as a git failure that names the step (`git failed (<branch>: git merge-base failed: <reason>)`, push again once git answers) rather than as the gate failing.

When git exits with an error, the step the Review gate names in a refusal, the status or a reminder now reads `<step> failed: <reason>`, the reason being git's first error line, or its exit code when it printed none. It used to read `<step>: <reason>`, and the `git config` read of git aliases could give no reason at all. The status tool's `ownWork.error` now names the step that failed (`git ls-tree` or `git diff`) and gives git's first error line where it gave its whole error output.
