import { describe, expect, test } from 'vitest';

import {
  must,
  named,
  namedGit,
  noneIsAnswer,
  StepFailed,
  stepOf,
  type Git,
} from '../../hooks/base/git';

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

const exitsWith = (exitCode: number, stderr = '') =>
  Promise.resolve({ exitCode, stdout: '', stderr });

describe('must', () => {
  test('any exit but 0 fails a step that accepts only 0', async () => {
    await expect(must('x', exitsWith(1, 'error: y'))).rejects.toThrow('x failed: error: y');
  });
  test('exit 1 is an answer to a step that takes it as none', async () => {
    await expect(must('x', exitsWith(1), noneIsAnswer)).resolves.toMatchObject({ exitCode: 1 });
  });
  test('an exit above 1 still fails a step that takes 1 as none', async () => {
    await expect(must('x', exitsWith(2), noneIsAnswer)).rejects.toThrow('x failed: exit 2');
  });
});

describe('namedGit', () => {
  test('a run the runner gives up on is named by its command', async () => {
    await expect(namedGit(rejecting)(['git', '-C', '/r', 'log', '-g'])).rejects.toThrow(
      'git log failed: timed out',
    );
  });
  test('an exit is an answer, not a rejection, and passes through', async () => {
    await expect(namedGit(exits)(['git', 'log'])).resolves.toMatchObject({ exitCode: 128 });
  });
  test('a git exit a step names is renamed by an enclosing step, not nested', async () => {
    const run = must('git show', exits(['git', 'show']));
    const error = await named('outer', run).catch((error_: unknown) => error_);
    expect((error as Error).message).toBe('outer failed: fatal: x');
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
