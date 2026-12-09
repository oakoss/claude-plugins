import { expect, test } from 'vitest';

import { hintTail, withTail } from '../../hooks/review/hint';

test.each([
  [{ unreviewed: 0, held: false, reviewing: false }, null],
  [{ unreviewed: 1, held: false, reviewing: false }, 'review-cycle: 1 file unreviewed'],
  [{ unreviewed: 3, held: false, reviewing: false }, 'review-cycle: 3 files unreviewed'],
  [{ unreviewed: 3, held: true, reviewing: false }, 'review-cycle: findings held for your call'],
  [{ unreviewed: 3, held: true, reviewing: true }, null],
])('%o reads %j', (h, tail) => {
  expect(hintTail(h)).toBe(tail);
});

test('a tail joins the one a hook before it set, and leaves it when it has none', () => {
  expect(withTail(undefined, 'ours')).toBe('ours');
  expect(withTail('', 'ours')).toBe('ours');
  expect(withTail('theirs', 'ours')).toBe('theirs · ours');
  expect(withTail('theirs', null)).toBe('theirs');
  expect(withTail(undefined, null)).toBeUndefined();
});
