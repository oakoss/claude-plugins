import type { KeptPublish } from '../../types';
import { EPIC_ID, isGrant, UNGRANTED } from './consent';
import type { Consent } from './reading';
import { isStandingGrant } from './standing';

// A SHA-1 or SHA-256 object name.
const OBJECT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

// The publish gate's state as keptPublishOf reads it; held to KeptPublish by
// state.ts's Equal checks.
export type KeptPublishSource = Omit<KeptPublish, 'grant'> & { answer: Pick<Consent, 'grant'> };

export function keptPublishOf(s: KeptPublishSource): KeptPublish {
  return {
    grant: s.answer.grant,
    messages: s.messages,
    lastAnswer: s.lastAnswer,
    mandate: s.mandate,
    pushed: s.pushed,
    grants: s.grants,
    suspended: s.suspended,
  };
}

// The publish gate's state as a reload takes it back, keptPublishOf's
// inverse: what only the message's own text explains is not kept, so it
// starts empty.
export type RestoredPublish = Omit<KeptPublish, 'grant'> & {
  answer: Pick<KeptPublish, 'grant'> & { unread: null; said: null };
};

// Named field by field: a record isKeptPublish accepts may carry other keys,
// which must not reach the gate's state.
export function restoredPublishOf(k: KeptPublish): RestoredPublish {
  return {
    answer: { grant: k.grant, unread: null, said: null },
    messages: k.messages,
    lastAnswer: k.lastAnswer,
    mandate: k.mandate,
    pushed: k.pushed,
    grants: k.grants,
    suspended: k.suspended,
  } satisfies Record<keyof RestoredPublish, unknown>;
}

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

// While off, a question is answered unseen.
export function offKeptPublish(k: KeptPublish): KeptPublish {
  return { ...k, ...UNGRANTED, lastAnswer: '', mandate: null, grants: [], suspended: false };
}

// Every field the gate reads, element by element, so taking a record back
// cannot throw or leave a field unset; the shape tag declines one an older
// KeptPublish wrote.
export function isKeptPublish(k: unknown): k is KeptPublish {
  if (!isRecord(k)) return false;
  return (
    isGrant(k.grant) &&
    Number.isFinite(k.messages) &&
    typeof k.lastAnswer === 'string' &&
    (k.mandate === null ||
      (isRecord(k.mandate) &&
        typeof k.mandate.epic === 'string' &&
        EPIC_ID.test(k.mandate.epic))) &&
    Array.isArray(k.grants) &&
    k.grants.every((g) => isStandingGrant(g)) &&
    typeof k.suspended === 'boolean' &&
    Array.isArray(k.pushed) &&
    k.pushed.every(
      (x) =>
        Array.isArray(x) &&
        x.length === 2 &&
        typeof x[0] === 'string' &&
        x[0].includes('\t') &&
        typeof x[1] === 'string' &&
        OBJECT_ID.test(x[1]),
    )
  );
}
