---
review-cycle: patch
---

A forced push to the default branch or of a tag now runs. Before, the gate asked the force question, whose yes led to the branch or tag question, whose yes led back to the force question, so neither yes ever ran it. A yes to "Force-push `main` to `origin` without a lease?" (or with a lease) now names `main`, and a forced tag push, by `git push --force` or a forced `gh api` tag update, asks one question, "Force-push the `v1` tag without a lease?", whose yes covers both. A bare force you typed without naming the default branch, or the tag of a forced `gh api` tag update, still takes two questions: the branch or tag question first, then the force question.
