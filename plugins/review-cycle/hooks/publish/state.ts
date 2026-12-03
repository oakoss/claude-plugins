import type { PromptOrigin } from 'claude-code';

import type { KeptPublish } from '../../types';
import type { Equal } from '../base/equal';
import { NO_GRANT } from './consent';
import type { Mandate } from './exact';
import type { RestoredPublish } from './kept';
import type { StopBefore } from './ladder';
import type { PrUpdates } from './pr-updates';
import type { Consent } from './reading';
import type { StandingGrant } from './standing';

export type PublishState = {
  // What the user's latest message settled: a fresh message replaces it, a
  // prompt queued into the running turn leaves it alone.
  answer: Consent;
  // How many messages the user has typed, queued ones included.
  messages: number;
  lastAnswer: string;
  // The user's latest message, the answer it replied to, and where it came from.
  said: { text: string; before: string; origin: PromptOrigin['kind'] | null };
  // From user or managed settings, which alone reach the register options.
  stopBefore: StopBefore | null;
  // The retired rung stopBefore was read from, as ladder.ts retiredOf names it.
  stopBeforeRetired: string | null;
  prUpdates: PrUpdates | null;
  // The user's /config value for showing a step the setting ran unasked.
  unaskedNotice: boolean;
  // A typed /pr-kit:do-epic raises the ladder to merge until the next turn.
  mandate: KeptPublish['mandate'];
  // `<git common dir>\t<remote>/<branch>` and the commit this agent last
  // pushed there, newest last: what gh-stack's leased push may overwrite.
  pushed: [string, string][];
  grants: StandingGrant[];
  suspended: boolean;
};

export const publishState: PublishState = {
  answer: { grant: NO_GRANT, unread: null, said: null },
  messages: 0,
  lastAnswer: '',
  said: { text: '', before: '', origin: null },
  stopBefore: null,
  stopBeforeRetired: null,
  prUpdates: null,
  unaskedNotice: false,
  mandate: null,
  pushed: [],
  grants: [],
  suspended: false,
};

// Each kept field matches the gate's own type exactly, so a field added to one
// and not the other fails the typecheck; the rest start over on a reload.
type Unkept =
  | 'answer'
  | 'said'
  | 'stopBefore'
  | 'stopBeforeRetired'
  | 'prUpdates'
  | 'unaskedNotice';
const _keptFields: Equal<Exclude<keyof PublishState, Unkept> | 'grant', keyof KeptPublish> = true;
const _keptGrant: Equal<Consent['grant'], KeptPublish['grant']> = true;
const _keptMandate: Equal<Mandate | null, KeptPublish['mandate']> = true;
const _keptStanding: Equal<StandingGrant, KeptPublish['grants'][number]> = true;
// recall's Pick<PublishState, keyof RestoredPublish> annotation is what
// type-checks the values it assigns; this keeps it from reaching state that is
// never kept.
const _restoredKeys: Equal<Exclude<keyof RestoredPublish, 'answer'> | 'grant', keyof KeptPublish> =
  true;
