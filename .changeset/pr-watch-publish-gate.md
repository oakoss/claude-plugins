---
pr-watch: patch
---

pr-watch reads review-cycle's new Publish gate when deciding whether Claude may merge a ready pull request unasked. With the Publish gate off, it keeps the merge from Claude as it did when review-cycle's single gate was off; with the Review gate off but the Publish gate on, it follows your Stop before setting. Set to follow, the default, the Publish gate takes the Review gate's value, as review-cycle itself does.
