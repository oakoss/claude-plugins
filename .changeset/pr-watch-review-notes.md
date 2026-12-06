---
pr-watch: patch
---

A review that comes with findings is now told as one, whatever its state. pr-watch used to tell an approval the same way whether the reviewer found something or not, so an AI reviewer's approval with non-blocking findings read as clean, and findings merged unanswered. Now a review with a body is told "with notes", quoting its opening line (`@pullfrog[bot] approved o/r#470 with notes: "ℹ️ No blocking issues — one non-blocking finding below."`); an approval that opens "✅ No new issues found" counts as clean and waits for your next message, as a clean comment-only review already did; and the ready-to-merge message names a bot's latest review when it has notes, so the merge question never comes without them in view.
