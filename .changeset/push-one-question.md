---
review-cycle: patch
---

A push that asks for more than one reason now asks one question that covers it. Before, `git push origin main v1` asked "Push to `main`?", then "Push the `v1` tag?", then "Push to `main`?" again, and a lease-forced tag push lost its lease on the tag question, because each yes replaced the one before. The refusal now names every default branch and tag the push updates, at the force it needs ("Push `main` and the `v1` tag?", "Force-push the `v1` tag with a lease?"), and one yes to it runs the push.
