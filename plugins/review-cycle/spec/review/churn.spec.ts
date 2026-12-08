import { describe, expect, test } from 'vitest';

import { churnLines, churnOf, parseShortstat } from '../../hooks/review/churn';
import { missingFields, withChurnLines } from '../../hooks/review/cycles';

describe('churnOf', () => {
  test('names the files every fixing round changed, once two rounds fixed', () => {
    const sets = [['a.ts', 'b.ts'], [], ['a.ts'], ['a.ts', 'c.ts']];
    expect(churnOf(sets)).toEqual({ files: ['a.ts'], fixing: 3, rounds: 4 });
  });

  test('one fixing round is no churn', () => {
    expect(churnOf([['a.ts'], []])).toEqual({ files: [], fixing: 1, rounds: 2 });
  });
});

describe('parseShortstat', () => {
  test.each([
    [' 3 files changed, 307 insertions(+), 70 deletions(-)\n', { added: 307, deleted: 70 }],
    [' 1 file changed, 1 insertion(+)\n', { added: 1, deleted: 0 }],
    [' 1 file changed, 2 deletions(-)\n', { added: 0, deleted: 2 }],
    ['', { added: 0, deleted: 0 }],
  ])('%j', (out, want) => {
    expect(parseShortstat(out)).toEqual(want);
  });
});

describe('churnLines', () => {
  test('writes the summary lines, none when nothing churned or grew', () => {
    const growth = { added: 0, deleted: 0 };
    expect(churnLines({ files: [], fixing: 1, rounds: 1, growth })).toEqual({
      churn: 'none',
      growth: 'none',
    });
    const churned = { files: ['a.ts'], fixing: 3, rounds: 4, growth: { added: 9, deleted: 2 } };
    expect(churnLines(churned)).toEqual({
      churn: 'a.ts (3 of 3 fixing rounds)',
      growth: '+9 -2',
    });
  });
});

describe('withChurnLines', () => {
  const lines = { churn: 'a.ts (2 of 2 fixing rounds)', growth: '+5 -1' };

  test("replaces the agent's own lines", () => {
    const text = 'Tier: full\nChurn: none\nGrowth: +999 -0\nFindings fixed inline: 0';
    expect(withChurnLines(text, lines)).toBe(
      'Tier: full\nChurn: a.ts (2 of 2 fixing rounds)\nGrowth: +5 -1\nFindings fixed inline: 0',
    );
  });

  test('adds them before the findings when the block has none', () => {
    expect(withChurnLines('Tier: full\nFindings fixed inline: 0', lines)).toBe(
      'Tier: full\nChurn: a.ts (2 of 2 fixing rounds)\nGrowth: +5 -1\nFindings fixed inline: 0',
    );
  });
});

describe('missingFields', () => {
  test('names each field the rollup reads that the block left out', () => {
    expect(missingFields('Iterations: 1 (converged)')).toEqual([
      'Tier',
      'Cost',
      'Findings fixed inline',
      'Findings deferred',
    ]);
    const full =
      'Tier: light\nIterations: 1\nCost: iteration 1: 1 min\nFindings fixed inline: 0\nFindings deferred: 0';
    expect(missingFields(full)).toEqual([]);
  });
});
