---
review-cycle: patch
---

A push, delete or tag grant now fits only a write to the repository its question named. A yes to "Delete `old` from `origin`?" used to cover a branch named `old` anywhere, so `git push upstream --delete old`, or `gh api -X DELETE repos/other/r/git/refs/heads/old`, could run unasked and use up the grant before the delete you approved. Now a `git push` fits a grant only where the grant's remote pushes, compared by repository (SSH and HTTPS URLs of one repository match; a fork does not), and a `gh api` or `gh pr update-branch` write only in the session's own repository. A write whose repository cannot be read asks again, and a grant kept from an earlier version is set aside on upgrade, since it names no remote.
