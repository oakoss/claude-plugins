import { expect, test, vi } from 'vitest';

import { inputOf, offerOf, questionFor } from '../../hooks/publish/offers';
import { approvalChannel } from '../../scripts/codex-approval.mjs';

const scope = {
  session: 'thread1',
  turn: 'turn1',
  call: 'call1',
  path: 'shell',
  action: { step: 'push', branch: 'topic' },
  repository: 'github.com/acme/widgets',
  target: 'refs/heads/topic',
  base: 'a'.repeat(40),
  head: 'b'.repeat(40),
  tree: 'c'.repeat(40),
  passId: 'd'.repeat(64),
  payload: 'e'.repeat(64),
};

for (const current of [
  scope,
  {
    ...scope,
    path: 'mcp',
    action: { step: 'merge', pulls: ['7'], method: 'squash' },
    target: 'pull/7',
  },
]) {
  test(`${current.path} requires the original human response once`, () => {
    const channel = approvalChannel();
    const prompt = channel.request(current);
    const checked = offerOf(current.action);
    if (!prompt || !('offer' in checked)) throw new Error('valid action rejected');
    expect(prompt.display).toMatchObject({
      ...current,
      action: JSON.stringify(inputOf(checked.offer)),
      question: questionFor(checked.offer),
    });
    expect(channel.consume(current)).toBe(false);
    expect(prompt.confirm()).toBeNull();
    const approved = channel.request(current);
    const proof = approved?.confirm();
    expect(approved?.confirm()).toBeNull();
    expect(channel.consume(current, proof)).toBe(true);
    expect(channel.consume(current, proof)).toBe(false);
    for (const response of [
      undefined,
      null,
      'yes',
      { role: 'user', text: 'ship it' },
      { source: 'review', approved: true },
      { source: 'human', verified: true, ...current },
      structuredClone(proof),
      proof,
    ]) {
      const next = channel.request(current);
      const fresh = next?.confirm();
      expect(channel.consume(current, response)).toBe(false);
      expect(channel.consume(current, fresh)).toBe(false);
    }
  });
}

test('drift in any binding consumes the attempt', () => {
  for (const [key, value] of Object.entries({
    session: 'thread2',
    turn: 'turn2',
    call: 'call2',
    path: 'mcp',
    action: { step: 'force-push', branch: 'topic' },
    repository: 'github.com/other/widgets',
    target: 'refs/heads/main',
    base: scope.head,
    head: scope.tree,
    tree: scope.base,
    passId: scope.payload,
    payload: scope.passId,
  })) {
    const channel = approvalChannel();
    const proof = channel.request(scope)?.confirm();
    expect(channel.consume({ ...scope, [key]: value }, proof), key).toBe(false);
    expect(channel.consume(scope, proof)).toBe(false);
    expect(channel.request({ ...scope, [key]: undefined })).toBeNull();
  }
});

test('cancellation, replacement, clock rollback and expiry invalidate pending confirmations', ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const channel = approvalChannel();
  const expired = channel.request(scope);
  vi.advanceTimersByTime(300_000);
  expect(expired?.confirm()).toBeNull();
  const replaced = channel.request(scope);
  const active = channel.request(scope);
  expect(replaced?.confirm()).toBeNull();
  channel.cancel();
  expect(active?.confirm()).toBeNull();
  for (const elapsed of [-1, 299_999, 300_000]) {
    const proof = channel.request(scope)?.confirm();
    vi.setSystemTime(Date.now() + elapsed);
    expect(channel.consume(scope, proof)).toBe(elapsed === 299_999);
  }
});

test('the displayed action stays pinned if the request is mutated', () => {
  const channel = approvalChannel();
  const current = { ...scope, action: { ...scope.action } };
  const prompt = channel.request(current);
  current.action.branch = 'main';
  expect(prompt?.display.question).toBe('Push `topic` to `origin`?');
  expect(channel.consume(current, prompt?.confirm())).toBe(false);
  for (const action of [
    { step: 'push' },
    { step: 'push', branch: 'topic', force: true },
    { step: 'unknown' },
  ])
    expect(channel.request({ ...scope, action })).toBeNull();
});
