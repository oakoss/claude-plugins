import { expect, test } from 'vitest';

import { isSpan, isSpend, minutesOf, NO_SPEND, spentWith } from '../../hooks/review/spend';

const usage = (input: number, write: number, read: number, output: number) => ({
  input_tokens: input,
  cache_creation_input_tokens: write,
  cache_read_input_tokens: read,
  output_tokens: output,
});

test('each response adds a step and its four counts', () => {
  const once = spentWith(NO_SPEND, usage(1, 2, 3, 4));
  expect(spentWith(once, usage(10, 20, 30, 40))).toEqual({
    steps: 2,
    input: 11,
    cacheWrite: 22,
    cacheRead: 33,
    output: 44,
  });
});

test('a spend is five whole counts, none negative', () => {
  expect(isSpend(NO_SPEND)).toBe(true);
  expect(isSpend({ ...NO_SPEND, output: 1.5 })).toBe(false);
  expect(isSpend({ ...NO_SPEND, input: -1 })).toBe(false);
  const { steps: _, ...missing } = NO_SPEND;
  expect(isSpend(missing)).toBe(false);
  expect(isSpend(null)).toBe(false);
});

test('legs side by side count once, and a wait between rounds not at all', () => {
  const min = 60_000;
  expect(minutesOf([])).toBe(0);
  expect(
    minutesOf([
      [0, 3 * min],
      [min, 2 * min],
      [2 * min, 5 * min],
    ]),
  ).toBe(5);
  expect(
    minutesOf([
      [60 * min, 61 * min],
      [0, 2 * min],
    ]),
  ).toBe(3);
});

test('a span is two times in order', () => {
  expect(
    [[1, 2], [1, 1], [2, 1], [1], [1, Infinity], ['1', 2], null].map((x) => isSpan(x)),
  ).toEqual([true, true, false, false, false, false, false]);
});
