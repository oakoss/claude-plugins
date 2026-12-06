---
review-cycle: patch
---

A kept review cycle now records the tree its commit holds, beside the commit itself. An autosquash or a rebase that changes nothing rewrites a commit's id but keeps its tree, so a commit you pushed can still be traced to the cycle that reviewed it. Cycles kept before this read as they did, without a tree.
