import { describe, expect, test } from 'vitest';

import { citedOf, ownWorkOf, parseRanges } from '../../hooks/review/own-work';

// `git diff -U0` between round 1's tree and round 2's, as git prints it.
const DIFF = [
  'diff --git a/hooks/gate/push-judge.ts b/hooks/gate/push-judge.ts',
  'index 1111111..2222222 100644',
  '--- a/hooks/gate/push-judge.ts',
  '+++ b/hooks/gate/push-judge.ts',
  '@@ -40,0 +41,3 @@ export function judge',
  '+a',
  '+b',
  '+c',
  '@@ -90 +93 @@ function other',
  '-x',
  '+y',
  '@@ -120,2 +122,0 @@',
  '-gone',
  '-gone',
  'diff --git a/x y.ts b/x y.ts',
  '--- a/x y.ts\t',
  '+++ b/x y.ts\t',
  '@@ -2 +2,2 @@',
  '-b',
  '+B',
  '+c',
  'diff --git a/old.ts b/old.ts',
  'deleted file mode 100644',
  '--- a/old.ts',
  '+++ /dev/null',
  '@@ -1,2 +0,0 @@',
  '-a',
  '-b',
].join('\n');

describe('the lines the fixes changed', () => {
  const ranges = parseRanges(DIFF);

  test('are read by path, new side', () => {
    expect(ranges.get('hooks/gate/push-judge.ts')).toEqual([
      [41, 43],
      [93, 93],
      [122, 123],
    ]);
    expect(ranges.get('x y.ts')).toEqual([[2, 3]]);
    expect(ranges.has('old.ts')).toBe(false);
  });
});

test('an added line that reads like a header stays inside its hunk', () => {
  const diff = [
    '--- a/c.cpp',
    '+++ b/c.cpp',
    '@@ -1,0 +2,2 @@',
    '+++ value;',
    '+--- other;',
    String.raw`\ No newline at end of file`,
    '@@ -5 +7 @@',
    '-x',
    '+y',
  ].join('\n');
  expect(parseRanges(diff).get('c.cpp')).toEqual([
    [2, 3],
    [7, 7],
  ]);
});

describe('a round from the fixes', () => {
  const ranges = parseRanges(DIFF);
  const fix = { path: 'hooks/gate/push-judge.ts', line: 42 };
  const original = { path: 'hooks/gate/push-judge.ts', line: 10 };

  // CPL-427 and CPL-489: the second round's findings sat in the first round's fixes.
  test('holds when most of its findings cite the fixes', () => {
    const o = ownWorkOf([fix, { path: 'x y.ts', line: 3 }, original], ranges, false);
    expect(o).toMatchObject({ fromFixes: 2, findings: 3, hold: true });
    expect(o.counted).toBe("2 of 3 from this cycle's fixes");
    expect(o.next).toContain('before the structural fix in this branch (Phase 10)');
    expect(o.next).toContain('write down the premise the held fixes shared and run what tests it');
  });

  test('a finding saying a fix is wrong is the fixes’, wherever it points', () => {
    const o = ownWorkOf([{ ...original, fixWrong: true }, { path: 'a.ts' }], ranges, false);
    expect(o).toMatchObject({ fromFixes: 1, hold: false });
  });

  test('half is not most', () => {
    expect(ownWorkOf([fix, original], ranges, false).hold).toBe(false);
  });

  test('a line beside the changed ones is the original work’s', () => {
    const o = ownWorkOf(
      [
        { ...fix, line: 40 },
        { ...fix, line: 44 },
      ],
      ranges,
      false,
    );
    expect(o.fromFixes).toBe(0);
  });

  test('a finding with no line is the original work’s', () => {
    expect(ownWorkOf([{ path: fix.path }], ranges, false).fromFixes).toBe(0);
  });

  test('a confirmation pass never holds, and says it was one', () => {
    const o = ownWorkOf([fix], ranges, true);
    expect(o.hold).toBe(false);
    expect(o.counted).toBe("1 of 1 from this cycle's fixes (confirmation pass)");
  });

  test('no findings hold nothing', () => {
    expect(ownWorkOf([], ranges, false).hold).toBe(false);
  });
});

describe('the findings a caller passes', () => {
  test.each([
    ['x', 'findings must be a list'],
    [[{}], 'each finding needs its path'],
    [[{ path: 'a', line: 0 }], 'the line of a must be a positive whole number'],
    [[{ path: 'a', fixWrong: 'yes' }], 'fixWrong on a must be true or false'],
  ])('%j is refused', (input, said) => {
    expect(citedOf(input)).toBe(said);
  });

  test('keep only the keys read', () => {
    expect(citedOf([{ path: 'a', line: 3, extra: 1 }])).toEqual([{ path: 'a', line: 3 }]);
  });
});
