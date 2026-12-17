---
review-cycle: patch
---

A pull request grant now covers only the actions its question named. A yes to "Mark the pull request ready for review?" no longer lets the agent open a pull request, push a branch for one, or link a gh-stack stack on the same grant, and a yes to open a pull request no longer marks one ready or reverts one. act_on takes the actions a refusal names (`does`) and keeps them on the grant; a step that opens pull requests, such as pushing and opening one or submitting a stack, grants opening alone. Each action is spent once it runs, so a yes to open a pull request and mark it ready covers both whether the agent runs them in one command or two. One message grants each action of the pull request step once. The gate's saved grants change shape, so a session reloaded after this update starts with none standing, once.
