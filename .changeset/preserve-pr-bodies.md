---
pr-kit: patch
---

Ship and make-pr-easy-to-review now revise a pull request's description in place instead of writing it again: they replace what the branch and a fresh check run can replace, and leave everything else where it is, such as notes, risks, credits, links, screenshots, tracker lines and ticked checks. They tell you what they removed and which results they did not check again. New boxes are ticked only for a check seen passing, skipped checks get their own line, and a template's own comments decide which sections to leave out.
