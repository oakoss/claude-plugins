---
review-cycle: patch
---

A command whose program name is built from a variable, a substitution or a pattern (`$GIT commit -m x`, `"$(which git)" push`) is now refused with what to do next: write the program by its name or path. It used to say to run the commit as its own command, which does not help, and said so even when no commit was involved. A path to `git` or `gh` under your home directory (`~/bin/git push`, `~/tools/gh pr view 7`) is now read by its program's name, as `/usr/bin/git` is, instead of being refused as a name built at run time; any other program written that way is still refused with the new advice.
