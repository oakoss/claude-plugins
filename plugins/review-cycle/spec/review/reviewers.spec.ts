import { describe, expect, test } from 'vitest';

import { ALL_LEGS, everyLeg, legsOf } from '../../hooks/review/reviewers';

const legs = (code: string[]) => legsOf(code).map((p) => p.leg);

describe('legsOf', () => {
  test('a code change runs every leg, each naming the code once', () => {
    expect(legsOf(['src/a.ts', 'src/a.ts'])).toEqual([
      { leg: 'code-reviewer', reason: 'always' },
      ...ALL_LEGS.slice(1).map((leg) => ({ leg, reason: 'code changed: src/a.ts' })),
    ]);
  });

  test.each([
    'src/a.rs',
    '.github/workflows/ci.yml',
    'plugins/p/hooks/hooks.json',
    '.envrc',
    'web/.prettierrc',
    'CMakeLists.txt',
    'Dockerfile',
    'bin/tool',
  ])('%s runs every leg', (path) => {
    expect(legs([path])).toEqual([...ALL_LEGS]);
  });

  test('markdown alone runs code-reviewer alone, whatever else it is', () => {
    expect(legs(['skills/x/SKILL.md', 'AGENTS.md', 'docs/a.mdx'])).toEqual(['code-reviewer']);
    expect(legs([])).toEqual(['code-reviewer']);
  });

  test('one code path among markdown runs every leg', () => {
    expect(legs(['SKILL.md', 'hooks/a.ts'])).toEqual([...ALL_LEGS]);
  });

  test('the reason names three paths and counts the rest', () => {
    const r = legsOf(['a.ts', 'b.rs', 'c.go', 'd.py'])[1]?.reason;
    expect(r).toBe('code changed: a.ts, b.rs, c.go and 1 more');
  });
});

test('everyLeg names each leg once, with the reason given', () => {
  expect(everyLeg('x')).toEqual(ALL_LEGS.map((leg) => ({ leg, reason: 'x' })));
});
