---
review-cycle: minor
---

A push now publishes only content a reviewer saw. For each branch or tag a `git push`, `gh stack push` or `gh stack submit` updates, every path the branch changed since it left the default branch must hold reviewed content, or content the destination already holds; otherwise the push is refused, naming the paths, and the agent runs the review first. A push whose dry run fails or whose target is built at run time is refused, since the gate cannot see what it publishes. `gh stack sync` is refused in favor of `gh stack rebase`, a review, then `gh stack push`. Writes that commit files on GitHub itself (`push_files`, `create_or_update_file`, `delete_file`, `gh api` writes to `contents/`, GraphQL `createCommitOnBranch`) are refused whatever the setting.
