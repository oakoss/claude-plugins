// Each step a setting let run without the user asking, kept per repository for
// the status tool's rollup. Pure; consent-check.ts binds the store.

import { prune, readJournal, writeEntry } from '../base/journal';
import type { Store } from '../base/store';
import type { Ladder, Step } from './ladder';
import type { PrUpdates } from './pr-updates';

// `setting`: the stop-before value in force, and `source` where it came from,
// which a read does not require. A push the prUpdates setting let through also
// names that setting and the pull request it updated.
export type UnaskedEntry = Readonly<{
  id: string;
  at: number;
  step: Step;
  setting: Ladder['stopBefore'];
  source?: Ladder['source'];
  prUpdates?: PrUpdates;
  pull?: number;
}>;

export const KEPT = 200;

const baseOf = (common: string) => `unasked@${common}@`;

const isEntry = (x: unknown): x is UnaskedEntry =>
  typeof x === 'object' &&
  x !== null &&
  typeof (x as UnaskedEntry).id === 'string' &&
  Number.isFinite((x as UnaskedEntry).at) &&
  typeof (x as UnaskedEntry).step === 'string' &&
  typeof (x as UnaskedEntry).setting === 'string';

export function readUnasked(store: Store, common: string): Promise<UnaskedEntry[]> {
  return readJournal(store, baseOf(common), isEntry, KEPT);
}

export async function writeUnasked(
  store: Store,
  common: string,
  name: string,
  entry: UnaskedEntry,
): Promise<void> {
  await writeEntry(store, baseOf(common), name, entry);
  await prune(store, baseOf(common), KEPT);
}
