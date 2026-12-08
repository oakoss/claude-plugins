import { describe, expect, test } from 'vitest';

import { isProse, LIGHT_LINES, tierOf, type Change, type Facts } from '../../hooks/review/tier';

const NONE: Facts = { roots: [], generated: new Set(), kept: new Set() };
const PLUGIN: Facts = { ...NONE, roots: ['plugins/p'] };
const edit = (path: string, added: number, deleted = 0): Change => ({ path, added, deleted });

describe('isProse', () => {
  test.each([
    ['README.md', true],
    ['docs/guide.mdx', true],
    ['docs/guide.html', false],
    ['site/docs/intro.ts', false],
    ['notes.txt', true],
    ['LICENSE', true],
    ['CHANGELOG.md', true],
    ['.changeset/x.md', true],
    ['src/a.ts', false],
    ['package.json', false],
    ['SKILL.md', false],
    ['skills/x/SKILL.md', false],
    ['AGENTS.md', false],
    ['sub/CLAUDE.md', false],
    ['.claude/agents/x.md', false],
    ['.claude/commands/y.md', false],
  ])('%s is prose: %s', (path, want) => {
    expect(isProse(path, [])).toBe(want);
  });

  test.each([
    ['plugins/p/README.md', true],
    ['plugins/p/LICENSE', true],
    ['plugins/p/CHANGELOG.md', true],
    ['plugins/p/tests/fixture.md', true],
    ['plugins/p/agents/x.md', false],
    ['plugins/p/reference/policies.md', false],
    ['plugins/p/hooks/note.md', false],
    ['plugins/p/docs/x.md', false],
    ['plugins/q/agents/x.md', true],
  ])('under a plugin root, %s is prose: %s', (path, want) => {
    expect(isProse(path, PLUGIN.roots)).toBe(want);
  });

  test('a repository that is itself a plugin reads its top as a plugin root', () => {
    expect(isProse('agents/x.md', [''])).toBe(false);
    expect(isProse('README.md', [''])).toBe(true);
  });

  test('the deepest plugin root decides', () => {
    expect(isProse('plugins/p/README.md', ['', 'plugins/p'])).toBe(true);
  });
});

describe('tierOf', () => {
  test('an empty diff has no tier', () => {
    expect(tierOf([], NONE)).toBeNull();
  });

  test('prose of any size is light, naming the paths it read as prose', () => {
    const v = tierOf([edit('README.md', 400), edit('docs/a.md', 300)], NONE);
    expect(v).toEqual({
      tier: 'light',
      reason: 'every path is prose: README.md, docs/a.md',
      lines: 700,
    });
  });

  test(`code at ${LIGHT_LINES} changed lines is light, and one more is full`, () => {
    expect(tierOf([edit('src/a.ts', 20, 5)], NONE)?.tier).toBe('light');
    const v = tierOf([edit('src/a.ts', 20, 6)], NONE);
    expect(v?.tier).toBe('full');
    expect(v?.reason).toBe('26 changed lines of code, in src/a.ts');
  });

  test('a release note does not count toward the limit, but sizes the cleanup', () => {
    const fix = [edit('.changeset/x.md', 5), edit('src/a.ts', 10, 4), edit('src/a.spec.ts', 10)];
    expect(tierOf(fix, NONE)).toEqual({
      tier: 'light',
      reason: '24 changed lines of code',
      lines: 29,
    });
  });

  test('images and fonts are inert, wherever they sit; another binary is full', () => {
    const shot = { path: 'plugins/p/assets/shot.png', added: null, deleted: null };
    expect(tierOf([edit('docs/a.md', 40), shot], PLUGIN)?.tier).toBe('light');
    expect(tierOf([edit('src/a.ts', 2), shot], PLUGIN)?.tier).toBe('light');
    const wasm = { path: 'lib/a.wasm', added: null, deleted: null };
    expect(tierOf([edit('src/a.ts', 2), wasm], NONE)?.reason).toBe('lib/a.wasm is binary');
  });

  test('instruction markdown in a plugin counts as code', () => {
    expect(tierOf([edit('plugins/p/skills/x/SKILL.md', 30)], PLUGIN)?.tier).toBe('full');
    expect(tierOf([edit('plugins/p/reference/a.md', 30)], PLUGIN)?.tier).toBe('full');
    expect(tierOf([edit('plugins/p/README.md', 30)], PLUGIN)?.tier).toBe('light');
  });

  test('a binary file is full, however few lines', () => {
    const v = tierOf([{ path: 'lib/a.wasm', added: null, deleted: null }], NONE);
    expect(v).toEqual({ tier: 'full', reason: 'lib/a.wasm is binary', lines: 0 });
  });

  test('a rename is prose only when both its paths are', () => {
    const moved: Change = { path: 'docs/a.md', from: 'skills/x/SKILL.md', added: 40, deleted: 0 };
    expect(tierOf([moved], NONE)?.tier).toBe('full');
    const renamed: Change = { path: 'docs/b.md', from: 'docs/a.md', added: 40, deleted: 0 };
    expect(tierOf([renamed], NONE)?.tier).toBe('light');
  });

  test('lockfiles and generated files are left out of the count and named', () => {
    const bump = [edit('package.json', 1, 1), edit('pnpm-lock.yaml', 300, 200)];
    expect(tierOf(bump, NONE)).toEqual({
      tier: 'light',
      reason: '2 changed lines of code; not counted: pnpm-lock.yaml',
      lines: 2,
    });
    const built = { ...NONE, generated: new Set(['dist/a.js']) };
    expect(tierOf([edit('src/a.ts', 3), edit('dist/a.js', 900)], built)?.tier).toBe('light');
  });

  test('a lockfile marked -linguist-generated counts', () => {
    const kept = { ...NONE, kept: new Set(['Cargo.lock']) };
    expect(tierOf([edit('Cargo.toml', 1), edit('Cargo.lock', 80)], kept)?.tier).toBe('full');
  });
});
