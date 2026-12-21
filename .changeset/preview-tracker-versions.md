---
pr-kit: patch
---

PR previews no longer read a commit's subject as a squash footer, so a commit titled "Fixes typo" is not reported as a missing `Closes` line. Release checks compare each package's top-level version at the PR's base and head, follow a renamed package to its old path, and mark a version they could not read as unverified. Conflict previews now flag Terraform lockfiles and npm shrinkwrap files for regeneration.
