---
pr-watch: patch
---

- A draft with no GitHub Actions runs names a required check that failed, such as `✗ EasyCLA failed`. Its line used to say only `draft`.
- A pushed branch that GitHub could not be reached to read is named when PR Watch stops watching it. It used to leave without a word, or under a message saying PR Watch keeps trying, while a pull request on the same host stayed watched. One that waited out an outage or a rate limit is also no longer dropped by a single failed read afterwards.
- The `watch` tool tells Claude what its first read found even when it cannot finish its answer. A failed check found there was never mentioned again.
- PR Watch follows `gh` commands that name the repository first, such as `gh -R owner/repo pr create`.
