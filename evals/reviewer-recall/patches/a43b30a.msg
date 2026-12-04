feat(review-cycle): the status tool counts a round's findings from the cycle's own fixes

Phase 6's stop (hold a round's findings when most came from this
cycle's own fixes) was prose the agent applied, and was broken twice
in one session. The status tool now takes a round's findings, `since`
(the tree the cycle's first round reviewed) and `confirmation`, diffs
that tree against the one the latest reviewer was given, and returns
ownWork with `hold` when more than half the findings cite lines the
fixes changed or say a fix is wrong.

The diff is pinned against the user's git settings (prefixes, textconv,
inter-hunk context), and a cited path that is not a file of the
reviewed tree is refused by name rather than counted as original work.
The tool keeps no state, so a module reload does not affect the count.

Closes CPL-495

