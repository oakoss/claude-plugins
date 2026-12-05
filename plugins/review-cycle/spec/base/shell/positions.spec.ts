import { describe, expect, test } from 'vitest';

import { programAt } from '../../../hooks/base/shell/positions';
import { parse } from '../../../hooks/base/shell/shell';

const program = (command: string): string | null => {
  const parsed = parse(command);
  if ('error' in parsed) throw new Error(parsed.error);
  const words = parsed.statements[0]?.words ?? [];
  const at = programAt(words);
  return at === null ? null : (words[at]?.text ?? null);
};

const runs = (rows: [string, string][]) => {
  test.each(rows)('%s runs %s', (command, expected) => {
    expect(program(command)).toBe(expected);
  });
};

describe('programAt', () => {
  describe('a bare program', () =>
    runs([
      ['grep x f', 'grep'],
      ['FOO=1 grep x f', 'grep'],
      ['if grep x f; then :; fi', 'grep'],
      ['/opt/homebrew/bin/gh pr merge 1', '/opt/homebrew/bin/gh'],
    ]));

  describe('sudo and doas', () =>
    runs([
      ['sudo grep x f', 'grep'],
      ['sudo -u bob -E grep x f', 'grep'],
      ['sudo -u bob -- grep x f', 'grep'],
      ['sudo --user bob grep x f', 'grep'],
      ['sudo --user=bob grep x f', 'grep'],
      ['doas -u bob grep x f', 'grep'],
    ]));

  describe('timeout', () =>
    runs([
      ['timeout 5 grep x f', 'grep'],
      ['timeout -s KILL 5 grep x f', 'grep'],
      ['gtimeout 5 grep x f', 'grep'],
      ['gtimeout -s KILL 5 grep x f', 'grep'],
    ]));

  describe('env', () =>
    runs([
      ['env grep x f', 'grep'],
      ['env -i FOO=1 grep x f', 'grep'],
      ['env - grep x f', 'grep'],
      ['env -u FOO grep x f', 'grep'],
      ['env -C /tmp grep x f', 'grep'],
      ['env -- ./x.sh', './x.sh'],
    ]));

  describe('nice, nohup, time, command and exec', () =>
    runs([
      ['nice grep x f', 'grep'],
      ['nice -n 5 grep x f', 'grep'],
      ['nice -5 grep x f', 'grep'],
      ['nohup ./x.sh', './x.sh'],
      ['time -p ./x.sh', './x.sh'],
      ['command ./x.sh', './x.sh'],
      ['exec -a name ./x.sh', './x.sh'],
    ]));

  describe('xargs', () =>
    runs([
      ['xargs -I {} cp {} d', 'cp'],
      ['xargs -n 1 rm', 'rm'],
      ['xargs --max-args 1 rm', 'rm'],
      ['xargs --replace cp {} d', 'cp'],
      ['xargs --eof rm', 'rm'],
      ['xargs --max-lines rm', 'rm'],
    ]));

  describe('package runners', () =>
    runs([
      ['npx -p typescript tsc x', 'tsc'],
      ['bunx --package x tsx f', 'tsx'],
      ['uvx --from ruff-pkg ruff check', 'ruff'],
      ['uv run python -', 'python'],
      ['uv run --with x python -c x', 'python'],
      ['pnpm exec tsx fix.ts', 'tsx'],
      ['pnpm --filter a exec tsx fix.ts', 'tsx'],
    ]));

  describe('nested wrappers', () =>
    runs([['sudo -u bob timeout 5 env FOO=1 python3 -', 'python3']]));

  test.each([
    ['uv sync', 'uv has no program outside run'],
    ['pnpm install', 'pnpm has no program outside exec or dlx'],
    ['timeout 5', 'nothing after the duration'],
    ['FOO=1', 'only an assignment'],
  ])('%s runs no program: %s', (command) => {
    expect(program(command)).toBeNull();
  });
});
