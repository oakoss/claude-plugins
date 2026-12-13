// The reviewer-recall eval's own guards, checked without paying for a reviewer
// or the judge: case repositories hold exactly their trees and no tracker
// mapping, the brief drops the falsifiable question, and the grade follows the
// judge's verdict.

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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
  withBackoff: <T>(
    fn: () => Promise<T>,
    retry: { count: number },
    deadline?: number,
    tries?: number,
  ) => Promise<T>;
  withTimeout: <T>(fn: () => Promise<T>, seconds: number, label: string) => Promise<T>;
  reportSha: (output: string) => string;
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
  test('past the wall-clock ceiling fails as a timeout and kills its child', async () => {
    const pidFile = path.join(WORK, 'claude.pid');
    execFileSync('mkdir', ['-p', bin]);
    writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\necho $$ > '${pidFile}'\nexec sleep 30\n`);
    chmodSync(path.join(bin, 'claude'), 0o755);
    const PATH = process.env.PATH;
    process.env.PATH = `${bin}:${PATH}`;
    try {
      await expect(
        run.withTimeout(() => run.runCase(cases[0], { variant: 'baseline' }), 3, 'case'),
      ).rejects.toMatchObject({ failure_class: 'timeout' });
    } finally {
      process.env.PATH = PATH;
    }
    const pid = Number(readFileSync(pidFile, 'utf8'));
    await new Promise((r) => {
      setTimeout(r, 200);
    });
    expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
  }, 20_000);

  test('a judge killed before it read a large prompt fails as a timeout', async () => {
    execFileSync('mkdir', ['-p', bin]);
    writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nexec sleep 30\n');
    chmodSync(path.join(bin, 'claude'), 0o755);
    const PATH = process.env.PATH;
    process.env.PATH = `${bin}:${PATH}`;
    const c = { ...cases[0], secondaries: [] };
    try {
      await expect(
        run.withTimeout(
          () => run.gradeCase(c, { output: 'x'.repeat(300_000) }, null, {}),
          1,
          'judge',
        ),
      ).rejects.toMatchObject({ failure_class: 'timeout' });
    } finally {
      process.env.PATH = PATH;
    }
  }, 20_000);

  test('a judge that answers without reading a large prompt is not scored', async () => {
    const verdict = JSON.stringify({
      structured_output: {
        caught: true,
        matching_finding: '',
        above_bar: true,
        secondaries_caught: [],
        other_above_bar: 0,
        reason: 'r',
      },
    });
    execFileSync('mkdir', ['-p', bin]);
    writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nprintf '%s\\n' '${verdict}'\n`);
    chmodSync(path.join(bin, 'claude'), 0o755);
    const PATH = process.env.PATH;
    process.env.PATH = `${bin}:${PATH}`;
    const c = { ...cases[0], secondaries: [] };
    try {
      await expect(
        run.gradeCase(c, { output: 'x'.repeat(300_000) }, null, {}),
      ).rejects.toMatchObject({
        failure_class: 'grader',
        message: expect.stringContaining('did not read its input'),
      });
    } finally {
      process.env.PATH = PATH;
    }
  });

  test.each([
    [529, 1],
    [429, 1],
    [400, 0],
  ])('ended by an API error %i is retried %i times', async (status, retried) => {
    const result = {
      type: 'result',
      subtype: 'success',
      is_error: true,
      result: `API Error: ${status}`,
      api_error_status: status,
      usage: {},
    };
    const retry = { count: 0 };
    const error: unknown = await withStub(JSON.stringify(result), () =>
      run.withBackoff(() => run.runCase(cases[0], { variant: 'baseline' }), retry, Infinity, 2),
    ).catch((error_: unknown) => error_);
    expect(error).toMatchObject({ failure_class: 'harness', status });
    expect(retry.count).toBe(retried);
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

  test('a judge run ended by an API error carries its status, so it is retried', async () => {
    const out = JSON.stringify({ is_error: true, api_error_status: 529, usage: {} });
    const c = { ...cases[0], secondaries: [] };
    await expect(
      withStub(out, () => run.gradeCase(c, { output: 'a review' }, null, {})),
    ).rejects.toMatchObject({ failure_class: 'grader', status: 529 });
  });
});

describe('the main pass', () => {
  test('keeps a retried reviewer attempt in its own error row', { timeout: 120_000 }, () => {
    const flow = mkdtempSync(path.join(WORK, 'main-'));
    mkdirSync(path.join(flow, 'bin'));
    writeFileSync(path.join(flow, '_state.json'), JSON.stringify({ legs: ['code-reviewer'] }));
    const overloaded =
      '{"type":"result","subtype":"success","is_error":true,"result":"API Error: 529","api_error_status":529,"usage":{"output_tokens":11}}';
    const review =
      '{"type":"result","subtype":"success","is_error":false,"result":"a review","usage":{"output_tokens":5}}';
    const verdict = JSON.stringify({
      structured_output: {
        caught: true,
        matching_finding: '',
        above_bar: true,
        secondaries_caught: Array.from({ length: 20 }, () => false),
        other_above_bar: 0,
        reason: 'r',
      },
      usage: {},
    });
    const once = path.join(flow, 'failed-once');
    writeFileSync(
      path.join(flow, 'bin', 'claude'),
      `#!/bin/sh\ncat >/dev/null\ncase "$*" in *--json-schema*) printf '%s\\n' '${verdict}';; *) if [ -f '${once}' ]; then printf '%s\\n' '${review}'; else touch '${once}'; printf '%s\\n' '${overloaded}'; fi;; esac\n`,
    );
    chmodSync(path.join(flow, 'bin', 'claude'), 0o755);
    const r = spawnSync(
      process.execPath,
      [
        path.join(ROOT, 'evals/reviewer-recall/run-eval.mjs'),
        '--flow',
        flow,
        '--variant',
        'baseline',
        '--approve-harness',
      ],
      {
        cwd: ROOT,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${path.join(flow, 'bin')}:${process.env.PATH}`,
          REVIEWER_RECALL_CASES: cases[0].case,
        },
      },
    );
    expect(r.status, r.stderr).toBe(0);
    const lines = (file: string) =>
      readFileSync(path.join(flow, 'baseline', file), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l));
    expect(lines('errors.jsonl')).toEqual([
      expect.objectContaining({ retried: true, usage: { output_tokens: 11 } }),
    ]);
    expect(lines('results.jsonl')).toEqual([
      expect.objectContaining({ meta: expect.objectContaining({ retries: 1 }) }),
    ]);
  });
});

// --extras over a fake pass of one case and leg, the judge a stub that logs
// each call and answers by a marker in the report it is shown.
describe('--extras', () => {
  const VERDICTS: Record<string, string> = {
    MARK_OK:
      '{"structured_output":{"extras":[{"finding":"a","verdict":"real","reason":"r"},{"finding":"b","verdict":"false","reason":"r"}]},"usage":{}}',
    MARK_BAD:
      '{"structured_output":{"extras":[{"finding":"a","verdict":"overrated","reason":"r"}]},"usage":{}}',
  };
  const OVERLOADED = '{"is_error":true,"api_error_status":529,"usage":{"output_tokens":3}}';
  let id: string;
  let flow: string;
  const calls = () => {
    try {
      return readFileSync(path.join(flow, 'calls'), 'utf8').split('\n').filter(Boolean).length;
    } catch {
      return 0;
    }
  };
  const row = (rep: number, other: number, extra: object = {}) =>
    `${JSON.stringify({ prompt_id: id, rep, grade: { caught: 1, caught_above_bar: 1, other_above_bar: other }, ...extra })}\n`;
  const trace = (rep: number, mark: string) =>
    writeFileSync(
      path.join(flow, 'baseline', 'traces', `${id}_rep${rep}.json`),
      JSON.stringify([
        { role: 'user', content: 'x' },
        { role: 'assistant', content: mark },
      ]),
    );
  function setUp(results: string) {
    flow = mkdtempSync(path.join(WORK, 'extras-'));
    mkdirSync(path.join(flow, 'baseline', 'traces'), { recursive: true });
    mkdirSync(path.join(flow, 'bin'));
    const judge = path.join(flow, 'bin', 'claude');
    writeFileSync(
      judge,
      `#!/bin/sh\np=$(cat)\necho x >> '${path.join(flow, 'calls')}'\ncase "$p" in *MARK_BAD*) printf '%s\\n' '${VERDICTS.MARK_BAD}';; *MARK_FLAKY*) if [ "$(wc -l < '${path.join(flow, 'calls')}')" -eq 1 ]; then printf '%s\\n' '${OVERLOADED}'; else printf '%s\\n' '${VERDICTS.MARK_OK}'; fi;; *) printf '%s\\n' '${VERDICTS.MARK_OK}';; esac\n`,
    );
    chmodSync(judge, 0o755);
    writeFileSync(path.join(flow, '_state.json'), JSON.stringify({ legs: ['code-reviewer'] }));
    writeFileSync(path.join(flow, 'baseline', 'results.jsonl'), results);
    trace(0, 'MARK_OK');
    trace(1, 'MARK_OK');
  }
  const extras = (env: Record<string, string> = {}) => {
    const r = spawnSync(
      process.execPath,
      [
        path.join(ROOT, 'evals/reviewer-recall/run-eval.mjs'),
        '--flow',
        flow,
        '--variant',
        'baseline',
        '--extras',
        '--approve-harness',
      ],
      {
        cwd: ROOT,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${path.join(flow, 'bin')}:${process.env.PATH}`,
          REVIEWER_RECALL_CASES: cases[0].case,
          ...env,
        },
      },
    );
    return { status: r.status, out: r.stdout };
  };
  beforeAll(() => {
    id = `code-reviewer.${cases[0].case}`;
  });

  test('rates a whole pass, then judges nothing on resume', { timeout: 120_000 }, () => {
    setUp(row(0, 2) + row(1, 0));
    const first = extras();
    expect(first.status).toBe(0);
    expect(first.out).toContain('recall 2/2 (100%)');
    expect(first.out).toContain('0.50 real, 0.50 false');
    expect(calls()).toBe(1);
    expect(extras().status).toBe(0);
    expect(calls()).toBe(1);
  });

  test('keeps the spend of a retried judge call in its own error row', { timeout: 120_000 }, () => {
    setUp(row(0, 2) + row(1, 0));
    trace(0, 'MARK_FLAKY');
    expect(extras().status).toBe(0);
    expect(calls()).toBe(2);
    const errors = readFileSync(path.join(flow, 'baseline', 'extras-errors.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    expect(errors).toEqual([
      expect.objectContaining({ rep: 0, retried: true, judge_usage: { output_tokens: 3 } }),
    ]);
  });

  test('judges a run again when its report changed', { timeout: 120_000 }, () => {
    setUp(row(0, 2) + row(1, 0));
    extras();
    trace(0, 'MARK_OK changed');
    expect(extras().status).toBe(0);
    expect(calls()).toBe(2);
  });

  test(
    'judges a stored row again when the judge or its rubric changed',
    { timeout: 120_000 },
    () => {
      setUp(row(0, 2) + row(1, 0));
      appendFileSync(
        path.join(flow, 'baseline', 'extras.jsonl'),
        `${JSON.stringify({
          prompt_id: id,
          rep: 0,
          // Of the judge and the report, but not the rubric.
          report_sha: createHash('sha256')
            .update('judge-a')
            .update('MARK_OK')
            .digest('hex')
            .slice(0, 16),
          extras: [{ finding: 'a', verdict: 'real', reason: 'r' }],
        })}\n`,
      );
      expect(extras({ REVIEWER_RECALL_JUDGE: 'judge-a' }).status).toBe(0);
      expect(calls()).toBe(1);
      expect(extras({ REVIEWER_RECALL_JUDGE: 'judge-a' }).status).toBe(0);
      expect(calls()).toBe(1);
      expect(extras({ REVIEWER_RECALL_JUDGE: 'judge-b' }).status).toBe(0);
      expect(calls()).toBe(2);
    },
  );

  test('judges a stored row again when its verdicts are not whole', { timeout: 120_000 }, () => {
    setUp(row(0, 2) + row(1, 0));
    appendFileSync(
      path.join(flow, 'baseline', 'extras.jsonl'),
      `${JSON.stringify({
        prompt_id: id,
        rep: 0,
        report_sha: run.reportSha('MARK_OK'),
        extras: [{ finding: 'a', verdict: 'overrated', reason: 'r' }],
      })}\n`,
    );
    expect(extras().status).toBe(0);
    expect(calls()).toBe(1);
  });

  test('prints no rates when the judge answers outside the verdicts', { timeout: 120_000 }, () => {
    setUp(row(0, 2) + row(1, 0));
    trace(0, 'MARK_BAD');
    const r = extras();
    expect(r.status).toBe(1);
    expect(r.out).toContain('no rates, 1 of 2 runs unjudged');
    expect(r.out).not.toContain('per run');
  });

  test('skips a torn line when the pass is still whole', { timeout: 120_000 }, () => {
    setUp(`${row(0, 2)}{"prompt_id":"torn\n${row(1, 0)}`);
    expect(extras().status).toBe(0);
  });

  test.each([
    ['a run missing from the pass', () => row(1, 0)],
    ['a torn line hiding a run', () => `{"prompt_id":"torn\n${row(1, 0)}`],
    ['a repeated run', () => row(0, 2) + row(1, 0) + row(1, 0)],
    ['a rep that is not a whole number', () => row(0, 2) + row(1, 0, { rep: 'x' })],
    [
      'a caught score other than 0 or 1',
      () => row(0, 2) + row(1, 0, { grade: { caught_above_bar: 2, other_above_bar: 0 } }),
    ],
    [
      'a negative count of other findings',
      () => row(0, 2) + row(1, 0, { grade: { caught_above_bar: 1, other_above_bar: -1 } }),
    ],
    ['a case no loaded case is', () => row(0, 2) + row(1, 0) + row(0, 0, { prompt_id: 'nope.x' })],
  ])('refuses %s', { timeout: 120_000 }, (_, results) => {
    setUp(results());
    const r = extras();
    expect(r.status).toBe(2);
    expect(r.out).toBe('');
    expect(calls()).toBe(0);
  });
});
