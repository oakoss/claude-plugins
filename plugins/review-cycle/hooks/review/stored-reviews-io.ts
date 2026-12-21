import { ensureRoot, gitOf, STORE_TAG, storeOf, within, type $ } from '../base/engine';
import { heldTrees, messageOf, type Repo } from '../base/git';
import { entryName } from '../base/journal';
import { reviewState } from './state';
import { readReviews, recordReview } from './stored-reviews';
import type { Review } from './witness';

let saved = 0;
let isSaveFailing = false;

// A review the store does not take is lost, never added: what it covered is
// reviewed again in a later session.
export async function storeReview($: $, root: Repo, review: Review): Promise<void> {
  try {
    const name = entryName(await $.clock.now(), `${STORE_TAG}.${++saved}`);
    await within($, recordReview(storeOf($), root.top, review, name), 'keeping a review');
    isSaveFailing = false;
  } catch (error) {
    if (!isSaveFailing) {
      $.ui.toast(
        `review-cycle could not keep a review for later sessions, so they will review that work again: ${messageOf(error)}`,
      );
    }
    isSaveFailing = true;
  }
}

// A move into another worktree takes back the reviews kept for it, as a session
// start does; resolving the root first is what records the move.
export async function recallMovedReviews($: $): Promise<void> {
  try {
    await ensureRoot($);
  } catch {
    return;
  }
  if (!reviewState.movedUnread) return;
  reviewState.movedUnread = false;
  await recallStoredReviews($);
}

// A session that starts with no reviews takes back the ones kept for this
// worktree whose trees git still holds; they count for coverage, not for the
// next push's rounds.
export async function recallStoredReviews($: $): Promise<void> {
  try {
    const root = await ensureRoot($);
    if (root === null) return;
    const stored = await within($, readReviews(storeOf($), root.top), 'reading kept reviews');
    const ids = [...new Set(stored.flatMap((r) => r.trees))];
    const { held, warning } = await heldTrees(gitOf($), root.top, ids);
    if (warning !== null) {
      $.ui.toast(
        `review-cycle took back the kept reviews git could find, but git warned: ${warning}`,
      );
    }
    const usable = stored
      .filter((r) => r.trees.every((t) => held.has(t)))
      .map((r) => ({ ...r, published: true as const }));
    reviewState.reviews = [...usable, ...reviewState.reviews];
  } catch (error) {
    $.ui.toast(
      `review-cycle could not take back the reviews kept from earlier sessions, so that work is reviewed again: ${messageOf(error)}`,
    );
  }
}
