---
pr-watch: patch
---

pr-watch no longer lets four kinds of malformed GitHub answer through its checks. A review whose state is a name every object inherits, such as `toString`, is no longer read as a review; a rate-limit answer with a negative, fractional or infinite count is read as no answer, as one without a reset time already was; a stack whose `pull_requests` is present but not a list is refused rather than read as having no layers; and a time that does not exist, such as 30 February or hour 24, is no longer accepted and rolled forward to a later date. GitHub does not send these, so nothing changes for answers it does send.
