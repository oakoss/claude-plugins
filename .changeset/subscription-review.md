---
review-cycle: minor
---

Verify Claude usage credits are off before the first Claude review in a session. Verification expires after 24 hours and stays in memory. Each review checks the login and fallback settings, and skips when subscription-only execution cannot be verified. It waits for usage data when the dialog opens without cached results, and a skipped review shows the detected and verified Claude Code versions when they differ.
