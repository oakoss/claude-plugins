import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect } from 'vitest';

const head = 'a'.repeat(40);
const url = 'https://github.com/acme/widgets/pull/7';
const view = { url, state: 'OPEN', headRefOid: head, mergedAt: null };
const page = (nodes: unknown[]) => ({ pageInfo: { hasNextPage: false }, nodes });
const gate = { name: 'CI Summary', status: 'COMPLETED', conclusion: 'SUCCESS', isRequired: true };
const suite = {
  status: 'COMPLETED',
  conclusion: 'SUCCESS',
  workflowRun: {
    databaseId: 55,
    createdAt: '2026-01-01T00:00:00Z',
    runAttempt: 1,
    workflow: { databaseId: 1, name: 'CI' },
  },
  checkRuns: page([gate]),
};
const commit = {
  oid: head,
  checkSuites: page([suite]),
  statusCheckRollup: { contexts: page([gate]) },
};
const pr = {
  ...view,
  number: 7,
  baseRefName: 'main',
  mergeStateStatus: 'CLEAN',
  reviewDecision: 'APPROVED',
  isDraft: false,
  commits: { nodes: [{ commit }] },
};
const data = (pull: unknown) => ({ data: { repository: { pullRequest: pull } } });

export function fixture(cwd: string, script: string) {
  const log = join(cwd, 'calls');
  writeFileSync(
    join(cwd, 'gh'),
    `#!/usr/bin/env node
const fs=require('node:fs');
const args=process.argv.slice(2);
fs.appendFileSync('calls',JSON.stringify(args)+'\\n');
if(args[0]==='pr'&&args[1]==='view')console.log(process.env.VIEW);
else if(args[0]==='api'&&args[1]==='graphql'){
 console.log(process.env.RESPONSE);
 if(process.env.FAIL){console.error(process.env.FAIL);process.exitCode=1;}
}else process.exitCode=2;
`,
    { mode: 0o700 },
  );
  function run(response: unknown, first: object = view, fail = '', args = ['#7', 'acme/widgets']) {
    writeFileSync(log, '');
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd,
      encoding: 'utf8',
      env: {
        HOME: cwd,
        PATH: `${cwd}:${process.env.PATH}`,
        VIEW: JSON.stringify(first),
        RESPONSE: JSON.stringify(response),
        FAIL: fail,
      },
    });
    expect(result.stderr).toBe('');
    const output = JSON.parse(result.stdout);
    expect(result.status).toBe(output.kind === 'status' ? 0 : 1);
    const calls = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(calls).toHaveLength(2);
    expect(calls[0].slice(0, 2)).toEqual(['pr', 'view']);
    expect(calls[1].slice(0, 2)).toEqual(['api', 'graphql']);
    expect(calls[1]).toEqual(expect.arrayContaining(['o=acme', 'r=widgets', 'n=7']));
    expect(calls[1].join(' ')).not.toMatch(/mutation|comments\(|reviews\(/);
    return { output, calls };
  }
  const { output, calls } = run(data(pr));
  expect(calls[0]).toEqual([
    'pr',
    'view',
    '7',
    '--repo',
    'acme/widgets',
    '--json',
    'url,state,mergedAt,headRefOid',
  ]);
  expect(calls[1].join(' ')).toContain('isRequired(pullRequestNumber: $n)');
  expect(output).toMatchObject({
    kind: 'status',
    verdict: 'ready',
    head,
    checkedCommit: head,
    required: [{ name: 'CI Summary', result: 'SUCCESS' }],
    summary: '#7 ✓ ready to merge',
  });
  return run;
}

const onCommit = (fields: object) => ({
  commits: { nodes: [{ commit: { ...commit, ...fields } }] },
});

export function scenarios(cwd: string, script: string) {
  const run = fixture(cwd, script);
  const status = (fields: object) => run(data({ ...pr, ...fields })).output;
  const legacy = { context: 'legacy', isRequired: true, state: 'FAILURE' };
  const app = {
    name: 'Pullfrog verdict',
    isRequired: true,
    status: 'IN_PROGRESS',
    conclusion: null,
  };
  const optional = {
    ...suite,
    conclusion: 'FAILURE',
    workflowRun: { ...suite.workflowRun, workflow: { databaseId: 2, name: 'Optional' } },
    checkRuns: page([{ ...gate, name: 'lint', isRequired: false, conclusion: 'FAILURE' }]),
  };
  expect(status(onCommit({ checkSuites: page([suite, optional]) }))).toMatchObject({
    verdict: 'ready',
    summary: expect.stringContaining('Optional ✗'),
  });
  expect(
    status({
      mergeStateStatus: 'BLOCKED',
      ...onCommit({ statusCheckRollup: { contexts: page([gate, legacy]) } }),
    }),
  ).toMatchObject({ verdict: 'blocked', summary: expect.stringContaining('legacy failed') });
  expect(
    status({
      mergeStateStatus: 'BLOCKED',
      reviewDecision: null,
      ...onCommit({
        checkSuites: page([suite, { status: 'IN_PROGRESS', checkRuns: page([app]) }]),
        statusCheckRollup: { contexts: page([gate, app]) },
      }),
    }),
  ).toMatchObject({
    verdict: 'waiting',
    reviewDecision: null,
    required: [{ name: gate.name }, { name: app.name, result: 'IN_PROGRESS' }],
  });
  expect(status({ reviewDecision: 'CHANGES_REQUESTED' }).verdict).toBe('blocked');
  expect(status({ isDraft: true }).summary).toContain('draft');
  const failed = { ...gate, conclusion: 'FAILURE' };
  expect(
    status({
      mergeStateStatus: 'BLOCKED',
      ...onCommit({
        checkSuites: page([{ ...suite, conclusion: 'FAILURE', checkRuns: page([failed]) }]),
        statusCheckRollup: { contexts: page([failed]) },
      }),
    }),
  ).toMatchObject({ verdict: 'failing', required: [{ name: 'CI Summary', result: 'FAILURE' }] });
  const newHead = 'b'.repeat(40);
  for (const fields of [{ headRefOid: newHead }, onCommit({ oid: newHead }), { state: 'CLOSED' }]) {
    const result = status(fields);
    expect(result.kind).toBe('stale');
    expect(result).not.toHaveProperty('summary');
  }
  const merged = {
    ...pr,
    state: 'MERGED',
    mergedAt: '2026-01-01T00:01:00Z',
    mergeCommit: { oid: newHead, checkSuites: page([suite]) },
  };
  expect(run(data(merged), merged, '', [url]).output).toMatchObject({
    head,
    checkedCommit: newHead,
    required: null,
    verdict: 'merged-passed',
  });
  const truncated = { nodes: [], pageInfo: { hasNextPage: true } };
  for (const fields of [
    { reviewDecision: undefined },
    { commits: null },
    onCommit({ statusCheckRollup: { contexts: page([]) } }),
    onCommit({ checkSuites: page([{ ...suite, conclusion: null }]) }),
    onCommit({ checkSuites: truncated }),
    onCommit({ checkSuites: page([{ ...suite, checkRuns: truncated }]) }),
    onCommit({ statusCheckRollup: { contexts: truncated } }),
    onCommit({ statusCheckRollup: { contexts: page([gate, app]) } }),
    {
      isDraft: true,
      ...onCommit({ statusCheckRollup: { contexts: page([{ ...gate, conclusion: 'FAILURE' }]) } }),
    },
    onCommit({ statusCheckRollup: { contexts: page([{ ...gate, isRequired: null }]) } }),
  ]) {
    expect(status(fields).kind).toBe('unavailable');
  }
  expect(run({ ...data(pr), errors: [{ message: 'partial data' }] }).output.kind).toBe(
    'unavailable',
  );
  expect(run(data(null)).output.kind).toBe('unavailable');
  expect(run({}, view, 'error connecting to api.github.com').output.kind).toBe('unavailable');
  expect(run({}, view, 'HTTP 429').output.kind).toBe('rate-limited');
  const resetAt = '2099-01-01T00:00:00.000Z';
  expect(
    run({
      data: { rateLimit: { limit: 5000, remaining: 0, resetAt } },
      errors: [{ type: 'RATE_LIMITED' }],
    }).output,
  ).toMatchObject({ kind: 'rate-limited', retryAfter: resetAt });
}
