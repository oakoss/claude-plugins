---
review-cycle: patch
---

A push to the default branch, or of a tag, is now refused with "which needs the user to agree to it by name: a yes to a question naming it does", where it said "which the request did not name". The old wording led an agent to tell the user a bare "yes" would not count and that they had to type "push main", though a yes to a question that names `main` already grants the push.
