// Each grant act_on gave, kept per repository, so how often the agent misreads
// the user can be counted. Pure; act-on-io.ts binds the store.

import { prune, readJournal, writeEntry } from '../base/journal';
import type { Store } from '../base/store';
import type { OfferStep } from './offers';

// `ran`: a step it granted has run; `misread`: the user said it was not what
// they asked, `hard` once a step it granted had run.
export type ConsentEntry = Readonly<{
  id: string;
  at: number;
  quote: string;
  step: OfferStep;
  refs: readonly string[];
  version: string | null;
  ran: boolean;
  misread?: 'hard' | 'easy';
}>;

export const KEPT = 200;

const baseOf = (common: string) => `consent@${common}@`;

const isEntry = (x: unknown): x is ConsentEntry =>
  typeof x === 'object' &&
  x !== null &&
  typeof (x as ConsentEntry).id === 'string' &&
  Number.isFinite((x as ConsentEntry).at) &&
  typeof (x as ConsentEntry).quote === 'string' &&
  typeof (x as ConsentEntry).step === 'string' &&
  typeof (x as ConsentEntry).ran === 'boolean';

export function readConsent(store: Store, common: string): Promise<ConsentEntry[]> {
  return readJournal(store, baseOf(common), isEntry, KEPT);
}

// Writing an entry under the name it was first written with replaces it.
export async function writeConsent(
  store: Store,
  common: string,
  name: string,
  entry: ConsentEntry,
): Promise<void> {
  await writeEntry(store, baseOf(common), name, entry);
  await prune(store, baseOf(common), KEPT);
}

export type Tally = { version: string | null; grants: number; misreads: number; hard: number };

export function tallyOf(entries: readonly ConsentEntry[], version: string | null): Tally {
  const mine = entries.filter((e) => e.version === version);
  return {
    version,
    grants: mine.length,
    misreads: mine.filter((e) => e.misread !== undefined).length,
    hard: mine.filter((e) => e.misread === 'hard').length,
  };
}
