---
pr-kit: patch
---

`/pr-kit:ship` on a stack now opens each new layer's pull request itself, with its real title and body, before `gh stack submit --auto` links the layers into the stack. Before, `submit` opened them under titles made from the branch name and ship retitled them afterwards, so a repository that lints pull request titles failed the check that ran when the pull request opened, and editing the title did not run it again.

- **Asking:** ship asks whenever a layer is new, the current one included, naming every new layer ("Ship `three` and `four`?"). Under a stop-before setting that stops at a push or a pull request, it may ask again for each layer's pull request and for the submit.
- **Existing pull requests:** a layer that already has an open pull request gets no second one, and one based on another branch is moved onto the layer below first, since `submit` leaves it out of the stack otherwise.
- **Stopping partway:** when a layer's pull request could not be opened or the user says no partway, ship stops before `submit`, says what is left and that `gh stack submit --auto` finishes it. A layer's tracker items move only once its pull request is open.
- **Reading `submit`:** any warning it prints counts as a failure, and the stack counts as linked only when `submit` says it created, updated or linked the stack on GitHub, or that it is up to date. A pull request `submit` opens that the user did not agree to is reported.
- **Drafts and titles:** new layers open ready for review unless you ask for drafts, even when another layer is a draft, and every existing layer keeps its draft state. Titles are single-quoted in `gh pr edit` as well as `gh pr create`.
