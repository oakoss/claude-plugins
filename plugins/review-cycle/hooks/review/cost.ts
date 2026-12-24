// Takes what a review cycle's reviewer legs took, for its summary. Pure, over
// the review state, where endRun, loseRun and addStep total it as they run.

import { measuredOf, type Measured } from './cycles';
import { addTook, NOTHING_TOOK } from './spend';
import { inFlight, reviewState } from './state';

// Takes the total and the finished legs in one step, so what the summary shows
// is what it keeps, and a leg sent back meanwhile is the next cycle's.
// `putBack` returns both, to whatever was added since.
export function takeCost(): { measured?: Measured; putBack: () => void } {
  const { took } = reviewState;
  const codex = [...reviewState.codexRead];
  const finished = [...reviewState.legs].filter(([, l]) => l.counts && l.done);
  const running = [...reviewState.legs.values()].filter(
    (l) => inFlight(l) && l.runFrom !== null,
  ).length;
  reviewState.took = NOTHING_TOOK;
  reviewState.codexRead.clear();
  for (const [id] of finished) reviewState.legs.delete(id);
  return {
    ...measuredOf(
      took,
      codex.map(([, n]) => n),
      running,
    ),
    putBack: () => {
      reviewState.took = addTook(took, reviewState.took);
      for (const [path, n] of codex) reviewState.codexRead.set(path, n);
      for (const [id, leg] of finished) {
        if (!reviewState.legs.has(id)) reviewState.legs.set(id, leg);
      }
    },
  };
}
