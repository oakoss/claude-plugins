import { describe, expect, test } from 'vitest';

import type { Git } from '../../hooks/base/git';
import { churnLines, churnOf, parseShortstat, readChurn } from '../../hooks/review/churn';
import { missingFields, withChurnLines } from '../../hooks/review/cycles';

describe('churnOf', () => {
  test('names the files every fixing round changed, once two rounds fixed', () => {
    const sets = [['a.ts', 'b.ts'], [], ['a.ts'], ['a.ts', 'c.ts']];
    expect(churnOf(sets)).toEqual({ files: ['a.ts'], fixing: 3, rounds: 4 });
  });

  test('one fixing round is no churn, nor are rounds with no file in common', () => {
    expect(churnOf([['a.ts'], []])).toEqual({ files: [], fixing: 1, rounds: 2 });
    expect(churnOf([['a.ts'], ['b.ts']])).toEqual({ files: [], fixing: 2, rounds: 2 });
  });
});

describe('parseShortstat', () => {
  test.each([
    [
      ' 3 files changed, 307 insertions(+), 70 deletions(-)\n',
      { files: 3, added: 307, deleted: 70 },
    ],
    [' 1 file changed, 1 insertion(+)\n', { files: 1, added: 1, deleted: 0 }],
    [' 1 file changed, 2 deletions(-)\n', { files: 1, added: 0, deleted: 2 }],
    [' 1 file changed, 0 insertions(+), 0 deletions(-)\n', { files: 1, added: 0, deleted: 0 }],
    ['', null],
  ])('%j', (out, want) => {
    expect(parseShortstat(out)).toEqual(want);
  });
});

const at = (files: string[], growth: { files: number; added: number; deleted: number }) => ({
  files,
  fixing: 3,
  rounds: 4,
  growth,
});

describe('churnLines', () => {
  test('writes none when nothing churned or changed', () => {
    expect(churnLines(at([], { files: 0, added: 0, deleted: 0 }))).toEqual({
      churn: 'none',
      growth: 'none',
    });
  });

  test('names the churned files and the growth', () => {
    expect(churnLines(at(['a.ts'], { files: 1, added: 9, deleted: 2 }))).toEqual({
      churn: 'a.ts (3 of 3 fixing rounds)',
      growth: '+9 -2',
    });
  });

  test('a binary or mode change grows no lines, but is not none', () => {
    expect(churnLines(at([], { files: 2, added: 0, deleted: 0 })).growth).toBe(
      '+0 -0 (2 files changed, no lines)',
    );
  });
});

type Answer = Partial<{ exitCode: number; stdout: string; stderr: string }>;

const gitOf = (answer: (args: string) => Answer, seen: string[] = []): Git => {
  return (argv) => {
    const a = argv.join(' ');
    seen.push(a);
    return Promise.resolve({ exitCode: 0, stdout: '', stderr: '', ...answer(a) });
  };
};

describe('readChurn', () => {
  test("diffs each round's tree to the next, the last to now, and growth from round 1", async () => {
    const seen: string[] = [];
    const sets: Record<string, string> = {
      't1 t2': 'a.ts\u0000b.ts\u0000',
      't2 t3': 'a.ts\u0000',
      't3 now': 'a.ts\u0000c.ts\u0000',
    };
    const git = gitOf((a) => {
      const pair = /--name-only (\S+) (\S+)$/.exec(a);
      if (pair !== null) return { stdout: sets[`${pair[1]} ${pair[2]}`] ?? '' };
      return { stdout: ' 3 files changed, 12 insertions(+), 4 deletions(-)\n' };
    }, seen);
    const c = await readChurn(git, '/r', ['t1', 't2', 't3'], 'now');
    expect(c).toEqual({
      files: ['a.ts'],
      fixing: 3,
      rounds: 3,
      growth: { files: 3, added: 12, deleted: 4 },
    });
    expect(seen.filter((a) => a.includes('--name-only'))).toEqual([
      'git diff-tree -r -z --name-only t1 t2',
      'git diff-tree -r -z --name-only t2 t3',
      'git diff-tree -r -z --name-only t3 now',
    ]);
    expect(seen).toContain('git diff --shortstat t1 now');
  });

  test('a failed read throws, with the exit code when git says nothing', async () => {
    const git = gitOf(() => ({ exitCode: 128 }));
    await expect(readChurn(git, '/r', ['t1'], 'now')).rejects.toThrow(
      'git diff-tree failed: exit 128',
    );
  });

  test('a shortstat that names nothing for trees that differ throws', async () => {
    const git = gitOf((a) => (a.includes('--name-only') ? { stdout: 'a.ts\u0000' } : {}));
    await expect(readChurn(git, '/r', ['t1'], 'now')).rejects.toThrow(
      'printed nothing for trees that differ',
    );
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
      '`Tier:` opening with light or full',
      '`Cost:`',
      '`Findings fixed inline:` opening with a count',
      '`Findings deferred:` opening with a count',
    ]);
    expect(
      missingFields('Tier: full\nCost: 1 min\nFindings fixed inline: three\nFindings deferred: 0'),
    ).toEqual(['`Findings fixed inline:` opening with a count']);
    const full =
      'Tier: light\nIterations: 1\nCost: iteration 1: 1 min\nFindings fixed inline: 0\nFindings deferred: 0';
    expect(missingFields(full)).toEqual([]);
  });

  const filled =
    'Tier: full\nCost: iteration 1: 1 min\nFindings fixed inline: 0\nFindings deferred: 0';
  const premise =
    '`Premise:` naming the assumption the held fixes shared and the run that tested it, or `none shared` and why';

  test.each([
    ['a held round', 'Iterations: 3 (converged)', true],
    ['an own-work exit', 'Iterations: 2 (generating its own work, 4 findings held)', false],
    ['an empty Premise line', 'Iterations: 2 (converged)\nPremise:   ', true],
  ])('asks for a Premise after %s', (_, iterations, held) => {
    expect(missingFields(`${iterations}\n${filled}`, held)).toEqual([premise]);
  });

  test.each([
    ['no round held', 'Iterations: 2 (converged)', false],
    [
      'the Premise is given',
      'Iterations: 3 (converged)\nPremise: none shared: unrelated findings',
      true,
    ],
  ])('asks for no Premise when %s', (_, iterations, held) => {
    expect(missingFields(`${iterations}\n${filled}`, held)).toEqual([]);
  });
});
