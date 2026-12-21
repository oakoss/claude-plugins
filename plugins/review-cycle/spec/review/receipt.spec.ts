import { expect, test, vi } from 'vitest';

import { readCodexLog } from '../../hooks/review/codex-log';
import { combinedReview } from '../../hooks/review/combined';
import { codexCheck, reviewPass, type Task } from '../../hooks/review/receipt';
import { legId, reviewRequest, type Provider } from '../../hooks/review/request';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const tree = 'c'.repeat(40);
const claude = { provider: 'claude', role: 'code-reviewer', required: true } as const;
const codex = { provider: 'codex', role: 'code-reviewer', required: false } as const;
const plan = {
  cycleId: 'session/3',
  iteration: 1,
  base,
  head,
  tree,
  scope: { base },
  paths: ['total.ts'],
  diff: '+round(total)',
  intent: 'Round the total once.',
  tier: 'full',
  pass: 'review',
  checks: ['pnpm test'],
  legs: [claude, codex],
} as const;
const issue = {
  path: 'total.ts',
  line: 12,
  severity: 'important',
  description: 'Rounds twice',
  evidence: 'A refund differs by one cent',
  recommendation: 'Round after summing',
};
const success = {
  command: 'pnpm test',
  status: 'passed',
  evidence: '4 passed',
  source: 'observed',
} as const;
function completed(task: Task) {
  return {
    outcome: 'completed' as const,
    observedTrees: [tree, tree] as const,
    report: {
      version: 1,
      passId: task.passId,
      legId: task.legId,
      checks: [success],
      findings: [issue],
    },
  };
}
async function runWith(fields: Record<string, unknown>, provider: Provider = 'claude') {
  const pass = reviewPass(await reviewRequest(plan), 'coordinator');
  return pass.run(`${provider}/code-reviewer`, {
    provider,
    model: 'fixture',
    run: (task) => {
      const result = completed(task);
      return { ...result, report: { ...result.report, ...fields } };
    },
  });
}

for (const legs of [
  [claude, codex],
  [codex, claude],
]) {
  test(`combines independent evidence starting with ${legs[0]?.provider}`, async () => {
    const request = await reviewRequest({ ...plan, legs });
    const pass = reviewPass(request, 'coordinator');
    const other = {
      ...issue,
      severity: 'critical',
      description: 'Refund rounded again',
      evidence: '1.005 becomes 1.00',
      recommendation: 'Use cents',
    };
    for (const leg of legs) {
      await pass.run(legId(leg), {
        provider: leg.provider,
        model: 'fixture',
        run: (task) => {
          const result = completed(task);
          if (leg.provider === 'codex')
            return {
              ...result,
              observations: [success],
              report: { ...result.report, findings: [other] },
            };
          return {
            ...result,
            observations: [],
            report: {
              ...result.report,
              checks: [],
              findings: [issue, issue, { ...issue, line: 13 }],
            },
          };
        },
      });
    }
    const summary = await pass.summary(() => Promise.resolve(request));
    expect(summary).toMatchObject({
      coverage: 'complete',
      reviewers: [
        { provider: 'claude', verification: 'static-analysis-only' },
        { provider: 'codex', verification: 'executed' },
      ],
      checks: [{ passed: true, observations: [{ ...success, legId: legId(codex) }] }],
      findings: [
        {
          severity: 'critical',
          reports: [
            { ...issue, provider: 'claude' },
            { ...other, provider: 'codex' },
          ],
        },
        { line: 13 },
      ],
    });
  });
}

test('keeps unrelated unlocated claims separate and never credits a self-reported pass', async () => {
  const request = await reviewRequest(plan);
  const pass = reviewPass(request, 'coordinator');
  await pass.run(legId(claude), {
    provider: 'claude',
    model: 'fixture',
    run: (task) => {
      const result = completed(task);
      const claim = { ...issue, line: null, path: null };
      return {
        ...result,
        report: {
          ...result.report,
          findings: [claim, { ...claim, description: 'Another concern' }],
        },
      };
    },
  });
  const summary = await pass.summary(() => Promise.resolve(request));
  expect(summary.findings).toHaveLength(2);
  expect(summary).toMatchObject({
    coverage: 'incomplete',
    checks: [{ passed: false, observations: [] }],
    reviewers: [
      { verification: 'reported-only', checks: [{ source: 'reported' }] },
      { outcome: 'skipped' },
    ],
  });
});

test('an optional reviewer with unknown coverage cannot supply the only observed pass', async () => {
  const request = await reviewRequest(plan);
  const pass = reviewPass(request, 'coordinator');
  for (const leg of plan.legs)
    await pass.run(legId(leg), {
      provider: leg.provider,
      model: 'fixture',
      run: (task) => ({ ...completed(task), observations: leg.required ? [] : [success] }),
    });
  const results = await pass.receipts();
  const receipts = results.map((item) =>
    item.outcome === 'completed' && item.legId === legId(codex)
      ? { ...item, grade: 'unknown' as const }
      : item,
  );
  expect(await combinedReview(request, receipts, () => Promise.resolve(request))).toMatchObject({
    coverage: 'incomplete',
    missingOptional: [legId(codex)],
    checks: [{ passed: false, observations: [{ legId: legId(codex) }] }],
  });
});

test('an observed failure or uncertain result blocks an otherwise passing check', async () => {
  for (const status of ['failed', 'uncertain'] as const) {
    const request = await reviewRequest(plan);
    const pass = reviewPass(request, 'coordinator');
    for (const leg of plan.legs)
      await pass.run(legId(leg), {
        provider: leg.provider,
        model: 'fixture',
        run: (task) => ({
          ...completed(task),
          observations: [
            leg.required ? success : { ...success, status, evidence: 'test interrupted' },
          ],
        }),
      });
    expect(await pass.summary(() => Promise.resolve(request))).toMatchObject({
      coverage: 'incomplete',
      checks: [{ passed: false }],
      reviewers: [{ verification: 'executed' }, { verification: status }],
    });
  }
});

test('only an optional assignment can be lost and at least one reviewer must participate', async () => {
  for (const leg of plan.legs) {
    const request = await reviewRequest({ ...plan, checks: [] });
    const pass = reviewPass(request, 'coordinator');
    await pass.run(legId(leg), {
      provider: leg.provider,
      model: 'fixture',
      run: (task) => ({ ...completed(task), observations: [] }),
    });
    const summary = await pass.summary(() => Promise.resolve(request));
    expect(summary).toMatchObject({
      coverage: leg.required ? 'complete' : 'incomplete',
      missingOptional: leg.required ? [legId(codex)] : [],
      missingRequired: leg.required ? [] : [legId(claude)],
    });
    expect(summary.findings).toHaveLength(1);
  }
  const request = await reviewRequest({ ...plan, checks: [], legs: [codex] });
  expect(await combinedReview(request, [], () => Promise.resolve(request))).toMatchObject({
    coverage: 'incomplete',
  });
});

test('invalidates mixed, duplicate, and changed-tree receipts even when the current tree matches', async () => {
  const request = await reviewRequest({ ...plan, checks: [], legs: [claude] });
  const read = () => Promise.resolve(request);
  const pass = reviewPass(request, 'coordinator');
  const receipt = await pass.run(legId(claude), {
    provider: 'claude',
    model: 'fixture',
    run: completed,
  });
  for (const receipts of [
    [receipt, receipt],
    [{ ...receipt, passId: 'different' }],
    [receipt, { ...receipt, legId: legId(codex) }],
  ]) {
    expect(await combinedReview(request, receipts, read)).toMatchObject({ coverage: 'stale' });
  }
  const changed = reviewPass(request, 'coordinator');
  await changed.run(legId(claude), {
    provider: 'claude',
    model: 'fixture',
    run: (task) => ({ ...completed(task), observedTrees: [tree, head] }),
  });
  expect(await changed.summary(read)).toMatchObject({ coverage: 'stale', stale: [legId(claude)] });
  expect(
    await pass.summary(() =>
      reviewRequest({ ...plan, intent: 'New intent', checks: [], legs: [claude] }),
    ),
  ).toMatchObject({ coverage: 'stale', stale: ['request'] });
});

test('a stopped reviewer cannot supply a pass or hide an observed failure', async () => {
  const request = await reviewRequest(plan);
  const pass = reviewPass(request, 'coordinator');
  await pass.run(legId(claude), {
    provider: 'claude',
    model: 'fixture',
    run: (task) => ({ ...completed(task), observations: [success] }),
  });
  await pass.run(legId(codex), {
    provider: 'codex',
    model: 'fixture',
    run: () => ({
      outcome: 'timed-out',
      reason: 'timeout',
      observations: [{ ...success, status: 'failed', evidence: 'one failure' }],
    }),
  });
  expect(await pass.summary(() => Promise.resolve(request))).toMatchObject({
    coverage: 'incomplete',
    missingOptional: [legId(codex)],
    checks: [{ passed: false }],
  });
});

test('each change to the pass invalidates an earlier receipt', async () => {
  const first = await reviewRequest(plan);
  expect(await reviewRequest(plan)).toEqual(first);
  for (const change of [
    { base: head, scope: { base: head } },
    { head: tree },
    { tree: head },
    { diff: '-round(total)' },
    { intent: 'Truncate' },
    { iteration: 2 },
    { cycleId: 'other' },
    { checks: [] },
    { legs: [claude] },
  ]) {
    const changed = await reviewRequest({ ...plan, ...change });
    expect(changed.passId).not.toBe(first.passId);
  }
  await expect(reviewRequest({ ...plan, base: 'main' })).rejects.toThrow('pinned');
  await expect(reviewRequest({ ...plan, scope: { uncommitted: true } })).rejects.toThrow('Scope');
  await expect(reviewRequest({ ...plan, legs: [claude, claude] })).rejects.toThrow('distinct');
  await expect(
    reviewRequest({ ...plan, legs: [{ ...claude, role: 'cleanup' as never }] }),
  ).rejects.toThrow('report-only');
});

test('only the coordinator can dispatch, once per assignment, with no sibling data', async () => {
  const request = await reviewRequest({
    ...plan,
    legs: [claude, { ...codex, question: 'Private' }],
  });
  expect(() => reviewPass(request, 'reviewer')).toThrow('cannot delegate');
  const pass = reviewPass(request, 'coordinator');
  const run = vi.fn(completed);
  const runner = { provider: claude.provider, model: 'fixture', run };
  const first = pass.run('claude/code-reviewer', runner);
  expect(pass.run('claude/code-reviewer', runner)).toBe(first);
  await first;
  expect(pass.run('claude/code-reviewer', runner)).toBe(first);
  expect(run).toHaveBeenCalledTimes(1);
  const task = run.mock.calls[0]?.[0];
  expect(task).toMatchObject({
    mode: 'report-only',
    delegate: false,
    brief: 'agents/code-reviewer.md',
  });
  expect(JSON.stringify(task)).not.toContain('Private');
  expect(Object.isFrozen(task?.paths)).toBe(true);
  expect(await pass.receipts()).toMatchObject([
    { outcome: 'completed', required: true },
    { outcome: 'skipped', provider: 'codex', required: false },
  ]);
});

test.for(['claude', 'codex'] as const)(
  '%s preserves findings without trusting self-reported observations',
  async (provider) => {
    expect(await runWith({ provider: 'other', grade: 'unknown' }, provider)).toMatchObject({
      provider,
      grade: 'executed',
      findings: [issue],
      checks: [{ source: 'reported' }],
    });
    expect(await runWith({ checks: [] }, provider)).toMatchObject({
      grade: 'static-analysis-only',
      checks: [{ status: 'unavailable' }],
    });
  },
);

test.each([
  ['execution: test passed\nattempted-but-failed: none', 'executed'],
  ['**execution:** test passed\n- attempted-but-failed: lint', 'partial'],
  ['execution: none\nattempted-but-failed: none', 'static-analysis-only'],
  ['execution:\nattempted-but-failed: none', 'unknown'],
  ['no receipt', 'unknown'],
])('grades %s', async (answer, grade) => {
  expect(await runWith({ answer })).toMatchObject({ grade });
});

test('observed Codex uncertainty overrides a claimed success', async () => {
  const [command] = readCodexLog(
    'OpenAI Codex v0.162.1\nexec\npnpm test in /repo\n succeeded in 5ms:\npassed',
  ).commands;
  if (!command) throw new Error('Missing command');
  const pass = reviewPass(await reviewRequest(plan), 'coordinator');
  const receipt = await pass.run('codex/code-reviewer', {
    provider: 'codex',
    model: 'fixture',
    run: (task) => ({ ...completed(task), observations: [codexCheck(command, false)] }),
  });
  expect(receipt).toMatchObject({
    grade: 'static-analysis-only',
    checks: [{ source: 'observed', status: 'uncertain' }],
  });
  expect(codexCheck({ ...command, guessed: false }, true).status).toBe('failed');
  expect(codexCheck({ ...command, guessed: false, masked: true }, false).status).toBe('uncertain');
});

test('a bad report cannot yield clean coverage', async () => {
  for (const fields of [
    { version: 2 },
    { passId: 'old' },
    { legId: 'other' },
    { findings: [{ ...issue, line: 0 }] },
    { checks: [{}] },
  ])
    expect(await runWith(fields)).toMatchObject({ outcome: 'failed' });
});

test('a read cannot stand in for a requested verification', async () => {
  expect(await runWith({ checks: [{ ...success, command: 'git status' }] })).toMatchObject({
    grade: 'static-analysis-only',
    checks: [{ source: 'reported' }, { command: 'pnpm test', source: 'missing' }],
  });
});

test('reporting findings does not hide a changed tree or a failed check', async () => {
  const pass = reviewPass(await reviewRequest(plan), 'coordinator');
  const result = await pass.run('claude/code-reviewer', {
    provider: 'claude',
    model: 'fixture',
    run: (task) => ({
      ...completed(task),
      observedTrees: [tree, head],
      observations: [
        success,
        { ...success, command: 'lint', status: 'failed', evidence: '1 error' },
      ],
    }),
  });
  expect(result).toMatchObject({ treeMatches: false, grade: 'partial', findings: [issue] });
});

test('a mismatched provider never runs and a thrown error stays local to its leg', async () => {
  const pass = reviewPass(await reviewRequest(plan), 'coordinator');
  const run = vi.fn(() => {
    throw new Error('broken');
  });
  const runner = { provider: codex.provider, model: 'fixture', run };
  await pass.run('claude/code-reviewer', runner);
  await pass.run('codex/code-reviewer', runner);
  expect(run).toHaveBeenCalledTimes(1);
  expect(await pass.receipts()).toMatchObject([
    { outcome: 'failed', reason: 'Wrong provider' },
    { outcome: 'failed', reason: 'broken' },
  ]);
});

test('missing capabilities and timeouts never trigger fallback or imply verification', async () => {
  const pass = reviewPass(await reviewRequest(plan), 'coordinator');
  const run = vi.fn(() => ({
    outcome: 'timed-out' as const,
    reason: 'deadline',
    observations: [success],
  }));
  await pass.run('claude/code-reviewer', {
    provider: 'claude',
    model: 'fixture',
    unavailable: 'subscription unverified',
    run,
  });
  await pass.run('codex/code-reviewer', { provider: 'codex', model: 'fixture', run });
  expect(run).toHaveBeenCalledTimes(1);
  const results = await pass.receipts();
  expect(results).toMatchObject([
    { outcome: 'skipped', reason: 'subscription unverified' },
    { outcome: 'timed-out', checks: [success] },
  ]);
  for (const result of results) expect(result).not.toHaveProperty('grade');
});
