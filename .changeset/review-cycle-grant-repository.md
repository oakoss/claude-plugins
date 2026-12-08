---
review-cycle: patch
---

A push, delete or tag grant now fits only a GitHub write to the session's own repository. A yes to "Delete `old` from `origin`?" used to cover a branch named `old` in any repository, so `gh api -X DELETE repos/other/r/git/refs/heads/old` could run unasked and use up the grant before the delete you approved. Now a `gh api` or `gh pr update-branch` write that names another repository, a fork of the same name included, asks again, and so does one naming a repository when the session's own cannot be read. Tag writes through `gh api` are bound the same way.
