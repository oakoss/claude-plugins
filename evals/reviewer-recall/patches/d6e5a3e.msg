feat(review-cycle): the ledger refuses below-the-bar findings

Below-the-bar deferrals were 116 of 145 deferrals across 81 recorded
cycles, and each came back into every later brief as settled work.
ledger_record's parseRecord now refuses a deferred or left-alone entry
whose reason names the bar or the reporting threshold, naming every
such index in one error and pointing a carried entry at resolve. The
review summary already lists them and the summary tool counts them by
leg (cycles byLeg deferred.below). The check sits in parseRecord, not
newEntryOf, so storedOf still reads the entries already stored; a spec
fails if it moves. Phase 9 records only findings deferred above the
bar, and Phase 11 resolves only fixed findings the ledger holds.

Refs CPL-514

