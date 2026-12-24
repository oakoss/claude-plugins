---
review-cycle: patch
---

- A change git lists only in part, past 4 MiB of file names, is no longer pushed as if everything in it had been reviewed. The push is refused, so push one that large from your own terminal. `gh stack push` is refused the same way when the list of the remote's branches is cut short, where a branch missing from it read as new and could be overwritten. With the Review gate off, Claude asks you first instead.
- `gh stack link` is refused when git fails while a branch is being checked. It used to go ahead as if that branch did not exist here.
- A plain "yes" to a question that offers a choice, such as "Merge #5 or #6?", approves nothing, and Claude asks about one of them.
- When you name a remote for a branch, only a push of it to that remote is approved.
- "Push fix/x and open a pull request" allows one pull request, where a second could be opened from the same words.
- With the Review gate off, a force push that follows a branch switch in the same command is told to run on its own. Claude used to ask you first, and your "yes" was then refused.
- A review whose two opening lines have a list between them counts. It used to be thrown out, and the push refused.
