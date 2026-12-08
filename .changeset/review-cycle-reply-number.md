---
review-cycle: patch
---

Answering a merge or release question about another repository's pull request by its number now works. In a session whose repository is not the pull request's, the agent asks "Merge jbabin91/tt-packages-demo#153?", and "merge 153" used to be refused because a bare number meant the session's own #153; only "yes" got through. Now a number alone grants the pull request of that number the answered question named, for merge, release, merge-release, approve, comment and stack steps. When the question names that number in two repositories, or in this one and another, the gate still asks for the full name, and with no such question a number still means the session's own pull request.
