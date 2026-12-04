// The reviewer-recall eval's own guards, checked without paying for a reviewer
// or the judge: case repositories hold exactly their trees and no tracker
// mapping, the brief drops the falsifiable question, and the grade follows the
// judge's verdict.

import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '..');
const WORK = mkdtempSync(path.join(tmpdir(), 'reviewer-recall-spec-'));
process.env.REVIEWER_RECALL_WORK = WORK;
process.env.REVIEWER_RECALL_SKIP_DEPS = '1';

type Case = {
  case: string;
  base: string;
  head?: string;
  base_patch?: string;
  head_patch?: string;
  primary: string;
  secondaries: string[];
};
type Repo = { dir: string; base: string; files: string[] };
type Eval = {
  loadCases: (ctx: { state: { legs: string[] } }) => Promise<Case[]>;
  caseRepo: (c: Case) => Promise<Repo>;
  brief: (repo: Repo, runDir: string, scratch: string, skill?: string) => string;
  codexBrief: (text: string) => string;
  gradeCase: (
    c: Case,
    run: { output: string },
    ref: null,
    ctx: object,
  ) => Promise<{ grade: Record<string, number> }>;
  runCase: (c: Case, ctx: { variant: string }) => Promise<object>;
  spendOf: (e: unknown, lastRun: object | null) => Record<string, unknown>;
};

let run: Eval;
let cases: Case[];
beforeAll(async () => {
  run = await import(pathToFileURL(path.join(ROOT, 'evals/reviewer-recall/run-eval.mjs')).href);
  cases = await run.loadCases({ state: { legs: ['code-reviewer'] } });
});
afterAll(() => rmSync(WORK, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
const tree = (cwd: string, rev: string) =>
  git(cwd, 'ls-tree', '-r', rev)
    .split('\n')
    .filter((l) => l && !l.endsWith('\t.config/tm.toml'))
    .join('\n');
const patchFiles = (file: string) =>
  [
    ...readFileSync(path.join(ROOT, 'evals/reviewer-recall', file), 'utf8').matchAll(
      /^diff --git a\/(\S+)/gm,
    ),
  ]
    .map((m) => m[1])
    .toSorted((a, b) => a.localeCompare(b));

describe('case repositories', () => {
  test(
    'hold exactly the named trees, never the tracker mapping',
    { timeout: 180_000 },
    async () => {
      for (const c of cases) {
        const repo = await run.caseRepo(c);
        for (const rev of ['HEAD~1', 'HEAD'])
          expect(
            git(repo.dir, 'ls-tree', '-r', '--name-only', rev),
            `${c.case} ${rev}`,
          ).not.toMatch(/^\.config\/tm\.toml$/m);
        if (c.head) {
          expect(tree(repo.dir, 'HEAD~1'), `${c.case} base`).toBe(tree(ROOT, c.base));
          expect(tree(repo.dir, 'HEAD'), `${c.case} head`).toBe(tree(ROOT, c.head));
        } else {
          const changed = git(repo.dir, 'diff', '--name-only', 'HEAD~1', 'HEAD')
            .split('\n')
            .filter(Boolean);
          expect(
            changed.toSorted((a, b) => a.localeCompare(b)),
            `${c.case} head`,
          ).toEqual(patchFiles(c.head_patch ?? ''));
          if (c.base_patch) {
            for (const f of patchFiles(c.base_patch))
              expect(
                git(repo.dir, 'ls-tree', '--name-only', 'HEAD~1', '--', f),
                `${c.case} ${f}`,
              ).not.toBe('');
          }
        }
        expect(git(repo.dir, 'log', '--all', '--format=%s').trim().split('\n')).toHaveLength(2);
        expect(git(repo.dir, 'status', '--porcelain'), c.case).toBe('');
      }
    },
  );
});

test('a case built from a tree holding the eval leaves out its cases and results', async () => {
  const repo = await run.caseRepo({
    ...cases[0],
    base: 'HEAD~1',
    head: 'HEAD',
    base_patch: undefined,
    head_patch: undefined,
  });
  expect(git(ROOT, 'ls-tree', '--name-only', 'HEAD', 'evals/reviewer-recall')).not.toBe('');
  for (const rev of ['HEAD~1', 'HEAD']) {
    const files = git(repo.dir, 'ls-tree', '-r', '--name-only', rev).split('\n');
    for (const leak of ['.config/tm.toml', 'evals/reviewer-recall', '.claude/hillclimb'])
      expect(files.filter((f) => f === leak || f.startsWith(`${leak}/`))).toEqual([]);
  }
});

test('a change only to the left-out paths still builds', async () => {
  const patch = path.join(WORK, 'eval-only.patch');
  writeFileSync(
    patch,
    'diff --git a/.claude/hillclimb/x b/.claude/hillclimb/x\nnew file mode 100644\n--- /dev/null\n+++ b/.claude/hillclimb/x\n@@ -0,0 +1 @@\n+x\n',
  );
  const here = path.join(ROOT, 'evals/reviewer-recall');
  const eval_only = {
    ...cases[0],
    base: 'HEAD',
    head: undefined,
    base_patch: undefined,
    head_patch: path.relative(here, patch),
    message_file: path.relative(here, patch),
  };
  const repo = await run.caseRepo(eval_only);
  expect(git(repo.dir, 'diff', '--name-only', 'HEAD~1', 'HEAD')).toBe('');
  await expect(
    withStub('', () => run.runCase(eval_only, { variant: 'baseline' })),
  ).rejects.toMatchObject({
    failure_class: 'harness',
    message: expect.stringContaining('left-out paths'),
  });
});

describe('the brief', () => {
  test('for Codex drops only the receipt ask', async () => {
    const repo = await run.caseRepo(cases[0]);
    const skill = readFileSync(
      path.join(ROOT, 'plugins/review-cycle/skills/review/SKILL.md'),
      'utf8',
    );
    const text = run.brief(repo, '/run', '/scratch', skill);
    const codex = run.codexBrief(text);
    expect(codex).not.toContain('Open your report');
    expect(text.length - codex.length).toBeLessThan(260);
    expect(codex).toContain('When findings share a cause');
  });

  test("is the skill's spawn prompt without the falsifiable question", async () => {
    const skill = readFileSync(
      path.join(ROOT, 'plugins/review-cycle/skills/review/SKILL.md'),
      'utf8',
    );
    const repo = await run.caseRepo(cases[0]);
    const text = run.brief(repo, '/run', '/scratch', skill);
    expect(text).toMatch(/^Review the changes in \/run since [0-9a-f]{40} /);
    expect(text).not.toMatch(/Settle this first|falsifiable question/);
    expect(text).not.toMatch(
      /<(PROJECT_ROOT|reviewBase|brief|list|SCRATCH)>|\$\{CLAUDE_PLUGIN_ROOT\}/,
    );
    expect(text).toContain(`${path.join(WORK, 'tools')}/copy-tree.sh`);
    expect(text).not.toContain(path.join(WORK, 'plugins'));
  });
});

const bin = path.join(WORK, 'bin');
// A `claude` on PATH that prints `out` whatever it is asked.
function stubClaude(out: string) {
  execFileSync('mkdir', ['-p', bin]);
  const script = path.join(bin, 'claude');
  writeFileSync(script, `#!/bin/sh\ncat >/dev/null\nprintf '%s\\n' '${out}'\n`);
  chmodSync(script, 0o755);
}
async function withStub<T>(out: string, f: () => Promise<T>): Promise<T> {
  stubClaude(out);
  const PATH = process.env.PATH;
  process.env.PATH = `${bin}:${PATH}`;
  try {
    return await f();
  } finally {
    process.env.PATH = PATH;
  }
}

describe('a reviewer run', () => {
  test('stopped at its turn limit fails as a timeout and keeps its spend', async () => {
    const usage = { input_tokens: 5, output_tokens: 7 };
    const result = {
      type: 'result',
      subtype: 'error_max_turns',
      is_error: false,
      result: '',
      usage,
      total_cost_usd: 0.42,
    };
    const error: unknown = await withStub(JSON.stringify(result), () =>
      run.runCase(cases[0], { variant: 'baseline' }),
    ).catch((error_: unknown) => error_);
    expect(error).toMatchObject({ failure_class: 'timeout', usage, reported_cost_usd: 0.42 });
    // No run returned, so the errors.jsonl row has only the error to read.
    expect(run.spendOf(error, null)).toMatchObject({ usage, reported_cost_usd: 0.42 });
  });
});

const grade = async (verdict: object) =>
  withStub(JSON.stringify({ structured_output: verdict, usage: {} }), async () => {
    const c = { ...cases[0], secondaries: [] };
    const graded = await run.gradeCase(c, { output: 'a review' }, null, {});
    return graded.grade;
  });

describe('the grade', () => {
  const whole = { matching_finding: '', secondaries_caught: [], other_above_bar: 0, reason: 'r' };

  test.each([
    [true, true, 1, 1],
    [true, false, 1, 0],
    [false, true, 0, 0],
    [false, false, 0, 0],
  ])('caught %s, above the bar %s', async (caught, above_bar, c, a) => {
    expect(await grade({ ...whole, caught, above_bar })).toMatchObject({
      caught: c,
      caught_above_bar: a,
    });
  });

  test('a verdict missing a field is a grader failure, not a miss', async () => {
    await expect(grade({ ...whole, caught: true })).rejects.toMatchObject({
      failure_class: 'grader',
    });
  });
});
