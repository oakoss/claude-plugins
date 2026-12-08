---
review-cycle: patch
---

`act_on`'s refusals now name their cause. When a bare answer such as "yes" or "Ok, lets do that" follows a reply whose question was not its last line, the refusal quotes that question and asks the agent to ask again ending on it; the gate still never takes an earlier question in its place, since a line after it can change what the answer agrees to. When a pull request is passed as `owner/name#n` and the session's own repository could not be read, the refusal says so and suggests passing the number alone. `codex_command`'s refusal of a brief holding a dollar-prefixed name now shows how to write it, such as `id` for `$id`.
