---
review-cycle: patch
---

A `find` over gh's own files (`find ~/Library/Caches/gh ~/.cache/gh -maxdepth 1`, `find ~/.config/gh -name hosts.yml`) no longer asks as an unreadable gh command. `find` runs a program only after `-exec`, `-execdir`, `-ok` or `-okdir`, so a path to gh before them is a file it searches; a gh command after them (`find . -exec gh pr merge 1 \;`) is still read and gated as before.
