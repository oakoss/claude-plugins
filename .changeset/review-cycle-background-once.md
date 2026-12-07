---
review-cycle: patch
---

A reviewer leg is told once that its background commands go unchecked after they return, on its first background command, instead of on every one. Measured since 2026-09-23 with `scripts/friction.mjs`, that note made 67 of the 211 notes reviewer legs received; a leg running several background commands now reads it once.
