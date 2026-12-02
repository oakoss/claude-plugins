---
pr-kit: minor
---

pr-kit's skills follow review-cycle's yes-only gate. "ship it" and "push it" still start `ship`, and "merge 47" still starts `merge`, but the gate no longer reads them as permission: a push, pull request or merge runs when your stop-before setting allows it, and otherwise the skill ends its reply with the gate's question, which a yes answers. `fix-ci` asks that question once before its first push unless your setting allows a push. `do-epic` starts a job only from the typed `/pr-kit:do-epic <id>`; asked for in words, it tells you to type the command, and the job ends at your next message that starts a turn.
