---
review-cycle: minor
---

The findings ledger no longer records findings a review deferred as below the bar. They were four of every five deferrals and came back into every later review's brief, where they read as open work. The review summary still lists each one with its reviewer, and the summary tool counts them by reviewer, so nothing is lost from the record of what a cycle found. The review now always gives such a deferral the reason `below the bar`, and `mcp__review-cycle__ledger_record` refuses a deferral whose reason opens with that label, however it is quoted, naming every one in the batch; it says to list them in the summary and pass a carried entry's id in `resolve`. Any other reason is recorded as before, including one that only mentions the bar, such as "held at the ceiling, not below the bar". Below-the-bar entries already in the ledger stay readable until a cycle resolves them.
