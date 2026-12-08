---
review-cycle: patch
---

A push, delete or tag grant now fits only a write to the repository its question's remote pushes to. A yes to "Delete `old` from `origin`?" used to cover a branch named `old` anywhere, so `git push upstream --delete old`, or `gh api -X DELETE repos/other/r/git/refs/heads/old`, could run unasked and use up the grant before the delete you approved. Now a `git push` fits a grant only when it goes to one of the grant remote's push URLs, compared by repository (SSH and HTTPS URLs of one repository match; a fork does not), and a `gh api` or `gh pr update-branch` write only in that remote's repository, even when `gh repo set-default` points elsewhere. When the remote's URLs cannot be read, the refusal says why rather than reading as a step nobody asked for. A grant kept from an earlier version is set aside on upgrade, since it names no remote.
