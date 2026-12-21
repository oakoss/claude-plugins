---
pr-kit: patch
---

PR previews no longer read a commit's subject or an unhyphenated word as a squash footer, so "Fixes typo" is not reported as a missing `Closes` line. Release checks compare each package's top-level version where the PR branched off and at its head, list a renamed package as removed from its old path and added at the new one, and mark a version they could not read as unverified. Conflict previews now flag Terraform lockfiles and npm shrinkwrap files for regeneration.
