---
pr-kit: patch
---

PR previews no longer read a commit's subject or a plain word as a squash footer, so a commit titled "Fixes typo" is not reported as a missing `Closes` line. Release checks compare top-level package versions at the PR base and head and flag unavailable evidence. Conflict previews now flag Terraform lockfiles and npm shrinkwrap files for regeneration.
