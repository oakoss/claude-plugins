// Counted reviews, kept per worktree so a later session's commit can rest on a
// review an earlier session ran. Pure; `storeOf` in base/engine.ts binds the store.

import { prune, readJournal, writeEntry } from '../base/journal';
import type { Store } from '../base/store';
import { hashOf } from './ledger/ledger';
import type { Review } from './witness';

export const KEPT = 100;

const isStrings = (x: unknown): x is string[] =>
  Array.isArray(x) && x.every((s) => typeof s === 'string');
// A full SHA-1 or SHA-256 object name: git reads anything else as a revision,
// or fails on it, which would stop every kept review from being taken back.
export const objectId = (value: string): boolean => /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(value);

export function isReview(x: unknown): x is Review {
  if (typeof x !== 'object' || x === null) return false;
  const r = x as Record<string, unknown>;
  return (
    typeof r.type === 'string' &&
    isStrings(r.trees) &&
    r.trees.length === 2 &&
    r.trees.every((t) => objectId(t)) &&
    isStrings(r.reviewedPaths)
  );
}

const baseOf = (top: string) => `reviews:${hashOf(top)}@`;

export function readReviews(store: Store, top: string): Promise<Review[]> {
  return readJournal(store, baseOf(top), isReview, KEPT);
}

export async function recordReview(
  store: Store,
  top: string,
  review: Review,
  name: string,
): Promise<void> {
  await writeEntry(store, baseOf(top), name, review);
  await prune(store, baseOf(top), KEPT);
}
