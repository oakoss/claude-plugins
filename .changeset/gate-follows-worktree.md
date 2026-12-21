---
review-cycle: patch
---

The gate follows a session that moves into another worktree with EnterWorktree. It used to keep judging the worktree the session started in, so every commit and push after the move was refused as coming from another worktree. Commits and pushes now run in the worktree the session is in, with the reviews kept for that worktree taken back, so work reviewed there before is not reviewed again. The worktree it left is refused like any other, and a reviewer still running when the session moves is not counted, so that work is reviewed again.
