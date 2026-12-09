import { describe, expect, test } from 'vitest';

import { ALL_LEGS, everyLeg, legsFor, legsOf } from '../../hooks/review/reviewers';
import type { Facts } from '../../hooks/review/tier';

const legs = (code: string[]) => legsOf(code).map((p) => p.leg);
const change = (path: string, from?: string) => ({ path, from, added: 1, deleted: 1 });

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

describe('legsFor', () => {
  const facts: Facts = {
    layouts: [{ roots: [], skills: [] }],
    generated: new Set(),
    kept: new Set(),
  };
  test('media and prose beside code are not named as code', () => {
    const picks = legsFor(
      [change('assets/logo.png'), change('NOTES.txt'), change('src/a.ts')],
      facts,
    );
    expect(picks.map((p) => p.leg)).toEqual([...ALL_LEGS]);
    expect(picks[1]?.reason).toBe('code changed: src/a.ts');
  });

  test('media alone runs code-reviewer alone', () => {
    expect(legsFor([change('assets/logo.png')], facts)).toEqual([
      { leg: 'code-reviewer', reason: 'always' },
    ]);
  });

  test('a rename from code to markdown counts its old path', () => {
    const picks = legsFor([change('docs/a.md', 'src/a.ts')], facts);
    expect(picks[1]?.reason).toBe('code changed: src/a.ts');
  });
});

test('everyLeg names each leg once, with the reason given', () => {
  expect(everyLeg('x')).toEqual(ALL_LEGS.map((leg) => ({ leg, reason: 'x' })));
});
