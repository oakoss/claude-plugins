import type { KeptPublish } from '../../types';
import { EPIC_ID } from './consent';
import { isStandingGrant } from './standing';

// The tag a KeptPublish is kept under: bump it whenever KeptPublish or what a
// kept grant allows changes, so a reload into new code starts fresh.
export const PUBLISH_SHAPE = 'publish-6';

// A SHA-1 or SHA-256 object name.
const OBJECT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

// The publish gate's state as keptPublishOf reads it; held to KeptPublish by
// state.ts's Equal checks.
export type KeptPublishSource = KeptPublish;

export function keptPublishOf(s: KeptPublishSource): KeptPublish {
  return {
    messages: s.messages,
    lastAnswer: s.lastAnswer,
    mandate: s.mandate,
    pushed: s.pushed,
    grants: s.grants,
  };
}

// The publish gate's state as a reload takes it back, keptPublishOf's inverse.
export type RestoredPublish = KeptPublish;

// Named field by field: a record isKeptPublish accepts may carry other keys,
// which must not reach the gate's state.
export function restoredPublishOf(k: KeptPublish): RestoredPublish {
  return {
    messages: k.messages,
    lastAnswer: k.lastAnswer,
    mandate: k.mandate,
    pushed: k.pushed,
    grants: k.grants,
  } satisfies Record<keyof RestoredPublish, unknown>;
}

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

// While off, nothing the user said grants once the gate is back on.
export function offKeptPublish(k: KeptPublish): KeptPublish {
  return { ...k, lastAnswer: '', mandate: null, grants: [] };
}

// Every field the gate reads, element by element, so taking a record back
// cannot throw or leave a field unset; the shape tag declines one an older
// KeptPublish wrote.
export function isKeptPublish(k: unknown): k is KeptPublish {
  if (!isRecord(k)) return false;
  return (
    Number.isFinite(k.messages) &&
    typeof k.lastAnswer === 'string' &&
    (k.mandate === null ||
      (isRecord(k.mandate) &&
        typeof k.mandate.epic === 'string' &&
        EPIC_ID.test(k.mandate.epic))) &&
    Array.isArray(k.grants) &&
    k.grants.every((g) => isStandingGrant(g)) &&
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
