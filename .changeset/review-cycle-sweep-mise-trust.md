---
review-cycle: patch
---

The sweep at the end of a review cycle now removes the mise trust of the copies it deletes. `copy-tree.sh` trusts each copy of a trusted repository so tools mise wraps run in it, and the copies were deleted with that trust left behind: about two to four entries in mise's `trusted-configs` per cycle, each one trust that would return if its path were made again. The sweep removes only links pointing into the scratch directory it removes, so trust you granted elsewhere, including to your own deleted projects, is untouched. It finds mise's directory as mise does (`MISE_STATE_DIR`, then `XDG_STATE_HOME`, then `~/.local/state`), and a failure is listed among the sweep's errors rather than stopping it. Links left by earlier cycles stay until you remove them.
