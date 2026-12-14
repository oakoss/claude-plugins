import { describe, expect, test } from 'vitest';

import type { Git } from '../../hooks/base/git';
import { ALL_LEGS } from '../../hooks/review/reviewers';
import {
  parseAttrs,
  parseLayout,
  parseNumstat,
  parseSubmodules,
  readTier,
} from '../../hooks/review/tier-git';
import { tierAt } from '../../hooks/review/tier-io';
import type { Review } from '../../hooks/review/witness';

// git's -z output: each field ended by a NUL.
const z = (...fields: string[]) => fields.map((f) => `${f}\u0000`).join('');

describe('parseNumstat', () => {
  test('reads a change, a rename with both its paths, and a binary file', () => {
    const out = z('3\t1\ta.ts', '0\t0\t', 'old.md', 'plugins/p/skills/x/SKILL.md', '-\t-\timg.bin');
    expect(parseNumstat(out)).toEqual([
      { path: 'a.ts', added: 3, deleted: 1 },
      { path: 'plugins/p/skills/x/SKILL.md', from: 'old.md', added: 0, deleted: 0 },
      { path: 'img.bin', added: null, deleted: null },
    ]);
  });
});

describe('parseLayout', () => {
  test('names plugin roots and skill directories, the top as empty', () => {
    const out = z(
      '.claude-plugin/plugin.json',
      'plugins/p/.claude-plugin/plugin.json',
      'SKILL.md',
      'skills/a/SKILL.md',
    );
    expect(parseLayout(out)).toEqual({ roots: ['', 'plugins/p'], skills: ['', 'skills/a'] });
  });
});

describe('parseSubmodules', () => {
  // As git 2.56.1 printed a submodule bump beside a file edit.
  test('names the gitlinks on either side', () => {
    const sha = 'e'.repeat(40);
    const out = z(
      `:160000 160000 ${sha} ${sha} M`,
      'sub',
      `:100644 100644 ${sha} ${sha} M`,
      'a.ts',
      `:000000 160000 ${'0'.repeat(40)} ${sha} A`,
      'new-sub',
    );
    expect([...parseSubmodules(out)]).toEqual(['sub', 'new-sub']);
  });
});

describe('parseAttrs', () => {
  test('reads set as generated and unset as kept', () => {
    const attr = 'linguist-generated';
    const out = z(
      'dist/a.js',
      attr,
      'set',
      'Cargo.lock',
      attr,
      'unset',
      'a.ts',
      attr,
      'unspecified',
    );
    const { generated, kept } = parseAttrs(out);
    expect([...generated]).toEqual(['dist/a.js']);
    expect([...kept]).toEqual(['Cargo.lock']);
  });
});

type Answer = Partial<{ exitCode: number; stdout: string; stderr: string }>;

// A repository whose git answers each read from `answers`, by the first match.
const gitOf =
  (answers: [RegExp, Answer][]): Git =>
  (argv) => {
    const a = argv.join(' ');
    const hit = answers.find(([re]) => re.test(a))?.[1];
    return Promise.resolve({ exitCode: 0, stdout: '', stderr: '', ...hit });
  };

const NO_ATTRS: [RegExp, Answer] = [/check-attr/, { stdout: '' }];

describe('readTier', () => {
  test('a git that lists changed paths but counts no line is an error', async () => {
    const git = gitOf([[/--numstat/, { stdout: '' }]]);
    await expect(readTier(git, '/r', 'a', 'b', ['a.ts'])).rejects.toThrow('counted no lines');
  });

  test("a deleted plugin's agents keep their root from the tree before", async () => {
    const git = gitOf([
      [
        /--numstat/,
        {
          stdout: z('0\t1\tplugins/p/.claude-plugin/plugin.json', '0\t100\tplugins/p/agents/a.md'),
        },
      ],
      [/ls-tree -z --name-only before/, { stdout: z('plugins/p/.claude-plugin/plugin.json') }],
      NO_ATTRS,
    ]);
    const paths = ['plugins/p/.claude-plugin/plugin.json', 'plugins/p/agents/a.md'];
    const v = await readTier(git, '/r', 'before', 'after', paths);
    expect(v?.tier).toBe('full');
  });

  test('a full review of source names every leg', async () => {
    const git = gitOf([
      [/--numstat/, { stdout: z('20\t10\tsrc/a.ts', '3\t0\tREADME.md') }],
      NO_ATTRS,
    ]);
    const v = await readTier(git, '/r', 'a', 'b', ['src/a.ts', 'README.md']);
    expect(v?.legs.map((p) => p.leg)).toEqual([...ALL_LEGS]);
    expect(v?.legs[1]?.reason).toBe('code changed: src/a.ts');
  });

  test('a light read names the full tier legs, for a review raised to full', async () => {
    const git = gitOf([[/--numstat/, { stdout: z('5\t5\tsrc/auth.ts') }], NO_ATTRS]);
    const v = await readTier(git, '/r', 'a', 'b', ['src/auth.ts']);
    expect(v?.tier).toBe('light');
    expect(v?.legs.map((p) => p.leg)).toEqual([...ALL_LEGS]);
  });

  test('a rename from code to markdown still counts its old path', async () => {
    const git = gitOf([
      [/--numstat/, { stdout: z('20\t20\t', 'src/a.ts', 'notes/a.md') }],
      NO_ATTRS,
    ]);
    const v = await readTier(git, '/r', 'a', 'b', ['notes/a.md']);
    expect(v?.legs.map((p) => p.leg)).toEqual([...ALL_LEGS]);
  });

  test('instruction markdown and prose name code-reviewer alone', async () => {
    const git = gitOf([
      [/--numstat/, { stdout: z('40\t0\tAGENTS.md', '3\t0\tLICENSE') }],
      NO_ATTRS,
    ]);
    const v = await readTier(git, '/r', 'a', 'b', ['AGENTS.md', 'LICENSE']);
    expect(v?.tier).toBe('full');
    expect(v?.legs).toEqual([{ leg: 'code-reviewer', reason: 'always' }]);
  });

  test('a submodule bump reads full', async () => {
    const sha = 'e'.repeat(40);
    const git = gitOf([
      [/--numstat/, { stdout: z('1\t1\tsub') }],
      [/--raw/, { stdout: z(`:160000 160000 ${sha} ${sha} M`, 'sub') }],
      NO_ATTRS,
    ]);
    const v = await readTier(git, '/r', 'a', 'b', ['sub']);
    expect(v?.reason).toBe('sub is a submodule');
  });

  test('an attribute read that fails for another reason than an old git throws', async () => {
    const git = gitOf([
      [/--numstat/, { stdout: z('5\t0\ta.ts') }],
      [/check-attr/, { exitCode: 128, stderr: 'fatal: bad tree\n' }],
    ]);
    await expect(readTier(git, '/r', 'a', 'b', ['a.ts'])).rejects.toThrow('git check-attr failed');
  });

  test('a git too old to read attributes counts every file, lockfiles too', async () => {
    const git = gitOf([
      [/--numstat/, { stdout: z('1\t0\tpackage.json', '80\t0\tpnpm-lock.yaml') }],
      [/check-attr/, { exitCode: 129, stderr: "error: unknown option `source'\n" }],
    ]);
    const v = await readTier(git, '/r', 'a', 'b', ['package.json', 'pnpm-lock.yaml']);
    expect(v?.tier).toBe('full');
    expect(v?.reason).toContain('.gitattributes not read');
  });
});

describe('tierAt', () => {
  test('with reviews, reads only the paths no reviewer saw', async () => {
    const to = 'a'.repeat(40);
    const base = 'b'.repeat(40);
    const git = gitOf([
      [/write-tree/, { stdout: `${to}\n` }],
      [/^mktemp/, { stdout: '/tmp/index\n' }],
      [/merge-base/, { stdout: `${base}\n` }],
      // big.ts is as the review saw it; small.ts changed since.
      [new RegExp(`--name-only R1 ${to}`), { stdout: z('small.ts') }],
      [/--no-renames --name-only/, { stdout: z('big.ts', 'small.ts') }],
      [/--numstat -M .* -- small\.ts$/, { stdout: z('3\t0\tsmall.ts') }],
      [/--numstat/, { stdout: z('300\t0\tbig.ts', '3\t0\tsmall.ts') }],
      NO_ATTRS,
    ]);
    const reviews: Review[] = [
      { type: 'code-reviewer', trees: ['R1', 'R1'], reviewedPaths: ['big.ts', 'small.ts'] },
    ];
    const t = await tierAt(git, '/r', 'origin/main', reviews);
    expect(t).toMatchObject({ tier: 'light', lines: 3 });
  });

  test('a coverage git cannot read throws rather than reading a tier', async () => {
    const git = gitOf([
      [/write-tree/, { stdout: `${'a'.repeat(40)}\n` }],
      [/^mktemp/, { stdout: '/tmp/index\n' }],
      [/merge-base/, { stdout: `${'b'.repeat(40)}\n` }],
      [/--no-renames --name-only/, { exitCode: 128, stderr: 'fatal: bad tree\n' }],
      [/--numstat/, { stdout: z('3\t0\tsmall.ts') }],
      NO_ATTRS,
    ]);
    await expect(tierAt(git, '/r', 'origin/main', [])).rejects.toThrow(
      'reading which paths a reviewer saw failed',
    );
  });
});
