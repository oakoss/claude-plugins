import { inputOf, offerOf, questionFor } from '../hooks/publish/offers.ts';

export const approvalLifetime = 5 * 60_000;
const token = /^[\w.:/-]+$/;
const oid = /^(?:[\da-f]{40}|[\da-f]{64})$/;
const digest = /^[\da-f]{64}$/;

function describe(scope) {
  if (!scope || typeof scope !== 'object') return null;
  const {
    session,
    turn,
    call,
    path,
    action,
    repository,
    target,
    base,
    head,
    tree,
    passId,
    payload,
  } = scope;
  if (
    ![session, turn, call, target].every((s) => typeof s === 'string' && token.test(s)) ||
    !['shell', 'mcp'].includes(path) ||
    typeof repository !== 'string' ||
    !/^[\w.-]+\/[\w.-]+\/[\w.-]+$/.test(repository) ||
    ![base, head, tree].every((s) => typeof s === 'string' && oid.test(s)) ||
    ![passId, payload].every((s) => typeof s === 'string' && digest.test(s))
  )
    return null;
  const { offer } = offerOf(action);
  if (!offer) return null;
  const normalized = inputOf(offer);
  if (Object.keys(action).some((key) => !Object.hasOwn(normalized, key))) return null;
  return Object.freeze({
    question: questionFor(offer),
    action: JSON.stringify(normalized),
    repository,
    target,
    base,
    head,
    tree,
    passId,
    payload,
    session,
    turn,
    call,
    path,
  });
}

function fresh(entry) {
  const age = Date.now() - entry.started;
  return age >= 0 && age < approvalLifetime;
}

// The host keeps confirm private to its human control. A message or tool argument
// cannot carry the object identity returned by that control.
export function approvalChannel() {
  let pending;
  function cancel() {
    pending = undefined;
  }
  function request(scope) {
    cancel();
    const display = describe(scope);
    if (!display) return null;
    const entry = { display, started: Date.now(), proof: undefined };
    pending = entry;
    return Object.freeze({
      display,
      confirm() {
        if (pending !== entry || entry.proof) return null;
        if (!fresh(entry)) {
          cancel();
          return null;
        }
        entry.proof = Object.freeze({});
        return entry.proof;
      },
    });
  }
  function consume(current, proof) {
    const entry = pending;
    cancel();
    if (!entry?.proof || proof !== entry.proof) return false;
    return fresh(entry) && JSON.stringify(describe(current)) === JSON.stringify(entry.display);
  }
  return Object.freeze({ request, consume, cancel });
}
