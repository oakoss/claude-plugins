import { describe, expect, test } from 'vitest';

import { named, namedGit, StepFailed, stepOf, type Git } from '../../hooks/base/git';

describe('stepOf', () => {
  test.each([
    [['git', 'rev-parse', 'HEAD'], 'git rev-parse'],
    [['git', '-C', '/r', 'rev-parse', '--show-toplevel'], 'git rev-parse'],
    [['git', '-c', 'core.quotePath=false', 'diff', '-U0'], 'git diff'],
    [['git', '--literal-pathspecs', 'diff-tree', '-r', 'a', 'b', '--', 'x.ts'], 'git diff-tree'],
    [['git', '--version'], 'git'],
    [['mktemp'], 'mktemp'],
    [['rm', '-f', '/tmp/x'], 'rm'],
    [[], 'a command'],
  ])('%j is %s', (argv, step) => {
    expect(stepOf(argv)).toBe(step);
  });
});

const rejecting: Git = () => Promise.reject(new Error('timed out'));
const exits: Git = () => Promise.resolve({ exitCode: 128, stdout: '', stderr: 'fatal: x' });

describe('namedGit', () => {
  test('a run the runner gives up on is named by its command', async () => {
    await expect(namedGit(rejecting)(['git', '-C', '/r', 'log', '-g'])).rejects.toThrow(
      'git log failed: timed out',
    );
  });
  test('an exit is an answer, not a rejection, and passes through', async () => {
    await expect(namedGit(exits)(['git', 'log'])).resolves.toMatchObject({ exitCode: 128 });
  });
  test("a step's own name replaces the runner's, not nests it", async () => {
    const run = namedGit(rejecting)(['git', 'diff-tree', 'a', 'b']);
    const error = await named('listing what changed since a', run).catch(
      (error_: unknown) => error_,
    );
    expect(error).toBeInstanceOf(StepFailed);
    expect((error as Error).message).toBe('listing what changed since a failed: timed out');
  });
});
