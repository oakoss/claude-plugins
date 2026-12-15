---
review-cycle: patch
---

A grant you say the agent misread is now taken back even when review-cycle cannot read its record of grants. `consent_misread` used to stop at a failed read of that record, so the grant kept standing and a later step could run on it; it now takes the grant back first, saves that on every misread, and says the grant is taken back when the record could not be read.
