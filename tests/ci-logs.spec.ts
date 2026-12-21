import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'vitest';

function fixture(cleanup: (fn: () => void) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'ci logs-'));
  cleanup(() => rmSync(dir, { recursive: true, force: true }));
  const home = mkdtempSync(join(dir, 'home-'));
  const runnerTemp = mkdtempSync(join(dir, 'runner-'));
  const output = join(dir, 'output');
  const stub = (name: string, body: string) =>
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}`, { mode: 0o700 });
  function run(suite: string) {
    return spawnSync('bash', ['scripts/ci-test.sh', suite], {
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        HOME: home,
        RUNNER_TEMP: runnerTemp,
        GITHUB_OUTPUT: output,
        EXAMPLE_TOKEN: 'private-canary',
      },
      encoding: 'utf8',
      timeout: 10_000,
    });
  }
  return { runnerTemp, output, run, stub };
}

test.for(['full', 'discovery'])(
  'retains the sanitized %s failure and exit code',
  (suite, { onTestFinished }) => {
    const { stub, output, run } = fixture(onTestFinished);
    stub(
      'pnpm',
      `
    test -z "$EXAMPLE_TOKEN$GITHUB_OUTPUT" || exit 90
    echo "$@"
    echo private-canary
    echo '::add-mask::registered-canary'
    echo registered-canary
    echo 'ghp_hidden_canary'
    echo 'cli --token hidden-canary'
    echo 'Authorization: Bearer hidden-canary' >&2
    echo 'https://user:hidden-canary@example.test'
    echo '-----BEGIN OPENSSH PRIVATE KEY-----'
    echo hidden-canary
    echo '-----END OPENSSH PRIVATE KEY-----'
    awk 'BEGIN {for(i=1;i<=20000;i++) print "diagnostic", i}'
    printf 'final stderr' >&2
    exit 37
  `,
    );
    const result = run(suite);
    expect(result.status, result.stderr).toBe(37);
    const path = readFileSync(output, 'utf8').trim().slice('log='.length);
    const log = readFileSync(path, 'utf8');
    expect(
      log.startsWith(`${suite === 'full' ? 'test' : 'test:discovery'} --reporter=verbose\n`),
    ).toBe(true);
    expect(log.match(/^diagnostic /gm)).toHaveLength(20_000);
    expect(log.endsWith('diagnostic 20000\nfinal stderr\n')).toBe(true);
    expect(log).toContain('[REDACTED]');
    expect(result.stdout).toContain(log);
    expect(result.stdout + result.stderr).not.toContain('canary');
  },
);

test.for(['full', 'discovery'])(
  '%s success leaves no log or upload path',
  (suite, { onTestFinished }) => {
    const { stub, run, runnerTemp, output } = fixture(onTestFinished);
    stub('pnpm', 'mkdir -p "$HOME/.cache" "$HOME/.local" && echo passed');
    const result = run(suite);
    expect(result.status, result.stderr).toBe(0);
    expect(readdirSync(runnerTemp)).toEqual([]);
    expect(existsSync(output)).toBe(false);
  },
);

test.for([0, 42])('a broken sanitizer blocks upload after exit %i', (code, { onTestFinished }) => {
  const { stub, run, output } = fixture(onTestFinished);
  stub('pnpm', `echo private-canary; exit ${code}`);
  stub('node', 'cat >/dev/null; exit 9');
  const result = run('full');
  expect(result.status).toBe(code || 1);
  expect(result.stdout).not.toContain('canary');
  expect(existsSync(output)).toBe(false);
});
