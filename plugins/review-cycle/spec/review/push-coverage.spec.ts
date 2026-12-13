import { describe, expect, test } from 'vitest';

import type { Git } from '../../hooks/base/git';
import type { LeaseIo } from '../../hooks/base/shell/stack';
import { stackUnreviewed } from '../../hooks/review/push-coverage';

const stack = (number: number) => ({
  id: String(number),
  number,
  trunk: { branch: 'main', head: 'a1' },
  branches: [{ branch: `feat/${number}`, head: 'b2' }],
});

const unused = (): never => {
  throw new Error('read past the catalog');
};

const io = (branch: string): LeaseIo => ({
  catalog: () =>
    Promise.resolve(JSON.stringify({ schemaVersion: 1, stacks: [stack(1), stack(2)] })),
  branch: () => Promise.resolve(branch),
  config: unused,
  remotes: unused,
  urls: unused,
  heads: unused,
  defaultBranch: unused,
  ghApi: unused,
  pushed: new Map(),
});

describe('a stack push the gate cannot place', () => {
  test('on a trunk two stacks share, names a layer to run it from rather than a retry', async () => {
    const git: Git = unused;
    const r = await stackUnreviewed(git, '/repo', io('main'), null, []);
    expect(r).toEqual({
      deny: expect.stringContaining('`main` is in more than one stack'),
    });
    if (!('deny' in r)) return;
    expect(r.deny).toContain('Check out a layer of the stack, then run it again.');
    expect(r.deny).not.toContain('Push again once git answers');
  });
});
