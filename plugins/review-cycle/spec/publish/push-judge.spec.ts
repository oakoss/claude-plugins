import { describe, expect, test } from 'vitest';

import type { Git, Run } from '../../hooks/base/git';
import { readCommand } from '../../hooks/base/shell/command';
import type { PushSpec } from '../../hooks/base/shell/git-args';
import { NO_GRANT, type Grant } from '../../hooks/publish/consent';
import type { InForce, StopBefore } from '../../hooks/publish/ladder';
import { judgePush, LEASE, stackLayerPushed } from '../../hooks/publish/push-judge';

function specOf(command: string): PushSpec {
  const c = readCommand(command).classification;
  if (c.kind !== 'gated' || c.push === null) throw new Error(`not a push: ${command}`);
  return c.push;
}

const grant = (g: Partial<Grant> = {}): Grant => ({ ...NO_GRANT, ...g });
const NEW_BRANCH = '*\tHEAD:refs/heads/fix/x\t[new branch]';
const TO_MAIN = ' \trefs/heads/main:refs/heads/main\tb65222b..9f4a349';

const ORIGIN_ONLY: Record<string, string> = { origin: '/remote.git' };

const answer = (r: Partial<Run>): Promise<Run> =>
  Promise.resolve({ exitCode: 0, stdout: '', stderr: '', ...r });

// git as the push judging sees it: the dry run's ref lines ('fail' for one
// that fails with none), the remote's default branch (null when unreadable),
// and each remote's push URL.
function world(
  dry: readonly string[] | 'fail' = [NEW_BRANCH],
  head: string | null = 'main',
  remotes: Record<string, string> = ORIGIN_ONLY,
) {
  const calls: string[] = [];
  const envs: (Record<string, string> | undefined)[] = [];
  const git: Git = (argv, opts) => {
    const a = argv.join(' ');
    calls.push(a);
    envs.push(opts?.env);
    if (a === 'git remote') return answer({ stdout: `${Object.keys(remotes).join('\n')}\n` });
    if (a.startsWith('git remote get-url --push --all ')) {
      return answer({ stdout: `${remotes[argv.at(-1) ?? ''] ?? ''}\n` });
    }
    if (argv.includes('--porcelain')) {
      return dry === 'fail'
        ? answer({ exitCode: 128, stderr: 'fatal: Could not read from remote repository.\n' })
        : answer({ stdout: ['To /remote.git', ...dry, 'Done'].join('\n') });
    }
    if (a.startsWith('git ls-remote --symref')) {
      return head === null
        ? answer({ exitCode: 128, stderr: 'fatal: unable to access\n' })
        : answer({ stdout: `ref: refs/heads/${head}\tHEAD\nabc\tHEAD\n` });
    }
    return answer({ exitCode: 1, stderr: `unexpected: ${a}` });
  };
  return { git, calls, envs };
}

const SHOWN = 'the push';

function judge(
  command: string,
  w: ReturnType<typeof world>,
  g = grant(),
  stopBefore: StopBefore = 'push',
  shown = SHOWN,
) {
  const ladder: InForce = { stopBefore, source: 'local' };
  return judgePush(w.git, () => Promise.resolve(ladder), '/repo', shown, specOf(command), g);
}

describe('a push the user did not ask for', () => {
  test('runs unasked below its rung, and is refused at it', async () => {
    const below = await judge('git push origin fix/x', world(), grant(), 'open PR');
    expect(below).toEqual({
      ran: { step: 'push', ladder: { stopBefore: 'open PR', source: 'local' } },
    });
    const at = await judge('git push origin fix/x', world());
    expect(at).toMatchObject({
      deny: expect.stringContaining(
        'otherwise stop, say in your own words what it does, end your reply on the question "Push `fix/x` to `origin`?", and end your turn, and when they answer, call act_on so: a plain yes to that question covers it.',
      ),
    });
    expect(at).toMatchObject({
      deny: expect.stringContaining(
        'To push, when the user\'s latest message already asks to push `fix/x` to `origin`, and no stop word in it (wait, not yet, hold, don\'t) is about this step, call mcp__review-cycle__act_on now with the words of theirs that ask for it as quote and {"step":"push","branch":"fix/x"}',
      ),
    });
  });

  test('asks whatever the setting when it pushes to the default branch', async () => {
    const r = await judge('git push origin main', world([TO_MAIN]), grant(), 'release');
    expect(r).toMatchObject({
      deny: expect.stringContaining(
        'asks whatever the setting: it pushes to `main`, the default branch',
      ),
    });
  });

  test('a bare force names the lease instead, and a lease asks for a force push', async () => {
    const bare = await judge('git push --force origin fix/x', world());
    expect(bare).toMatchObject({ deny: expect.stringContaining(`Use ${LEASE} instead`) });
    expect(bare).toMatchObject({
      deny: expect.stringContaining('"step":"force-push-bare"'),
    });
    const lease = await judge('git push --force-with-lease origin fix/x', world());
    expect(lease).toMatchObject({
      deny: expect.stringContaining('has not asked for a force push'),
    });
    expect(lease).toMatchObject({ deny: expect.stringContaining('"step":"force-push"') });
    expect(lease).not.toMatchObject({ deny: expect.stringContaining('could not check') });
  });

  test('a force refusal whose dry run fails says the target went unchecked', async () => {
    for (const command of [
      'git push --force-with-lease origin fix/x',
      'git push --force origin fix/x',
    ]) {
      const r = await judge(command, world('fail'));
      expect(r).toMatchObject({
        deny: expect.stringContaining(
          'The gate could not check whether it reaches the default branch or a tag (a dry run of it failed',
        ),
      });
    }
  });

  test.each([
    ['git push --all origin', 'it pushes every branch'],
    ['git push --tags origin', 'it pushes tags'],
    ['git push origin "$BRANCH"', 'its remote or branch is built at run time'],
    ['git push "$REMOTE" fix/x', 'its remote or branch is built at run time'],
    ['git fetch && git push origin fix/x', '`git fetch` runs before it in the same command'],
  ])('%s asks whatever the setting: %s', async (command, why) => {
    const r = await judge(command, world(), grant(), 'release');
    expect(r).toMatchObject({ deny: expect.stringContaining(`asks whatever the setting: ${why}`) });
  });

  test('a push whose dry run fails asks whatever the setting', async () => {
    const r = await judge('git push origin fix/x', world('fail'), grant(), 'release');
    expect(r).toMatchObject({
      deny: expect.stringContaining(
        'a dry run of it, which shows what it would push, failed (fatal: Could not read from remote repository.)',
      ),
    });
  });

  test('a bare force with no request says the lease needs one too, and not with one', async () => {
    const none = await judge('git push --force origin fix/x', world());
    expect(none).toMatchObject({
      deny: expect.stringContaining('instead, which also needs their request;'),
    });
    const leased = await judge('git push --force origin fix/x', world(), grant({ push: 'lease' }));
    expect(leased).toMatchObject({ deny: expect.stringContaining(`Use ${LEASE} instead;`) });
  });

  test('the dry run carries the push options and no credential prompt', async () => {
    const w = world();
    await judge('git -c push.default=current push -q origin fix/x', w, grant(), 'release');
    const i = w.calls.findIndex((c) => c.includes('--porcelain'));
    expect(w.calls[i]).toBe(
      'git -c push.default=current push --dry-run -q origin fix/x --dry-run --porcelain --no-verify --no-quiet --recurse-submodules=no',
    );
    expect(w.envs[i]).toEqual({ GIT_TERMINAL_PROMPT: '0' });
  });

  test('a delete says a requested merge covers --delete-branch', async () => {
    const r = await judge('git push origin --delete fix/x', world(), grant(), 'release');
    expect(r).toMatchObject({
      deny: expect.stringContaining('also covers `gh pr merge --delete-branch`'),
    });
    expect(r).toMatchObject({ deny: expect.stringContaining('"step":"delete"') });
  });

  test('a grant to mark a pull request ready lets no push through', async () => {
    const ready = grant({ pr: true, prDoes: ['ready'] });
    expect(await judge('git push origin fix/x', world(), ready)).toMatchObject({
      deny: expect.stringContaining('has not asked for a push'),
    });
  });

  test('a requested pull request lets the plain push through as its own', async () => {
    const r = await judge('git push origin fix/x', world(), grant({ pr: true, prDoes: ['open'] }));
    expect(r).toEqual({
      ran: { step: 'push', ladder: { stopBefore: 'push', source: 'local' }, forPr: true },
    });
  });
});

describe('a push the user asked for', () => {
  test('runs when the request covers it and its targets read clean', async () => {
    const w = world();
    expect(await judge('git push origin fix/x', w, grant({ push: 'push' }))).toEqual({ ran: null });
    expect(w.calls.filter((c) => c.includes('--porcelain'))).toHaveLength(1);
  });

  test('to a default branch it did not name asks, with the step that grants it', async () => {
    const r = await judge(
      'git push origin main',
      world([TO_MAIN]),
      grant({ push: 'push' }),
      'push',
      'git push now',
    );
    expect(r).toMatchObject({
      deny: expect.stringContaining('a plain yes to that question covers it'),
    });
    expect(r).toMatchObject({ deny: expect.stringContaining('The command: git push now') });
    expect(r).toMatchObject({ deny: expect.stringContaining('{"step":"push","branch":"main"}') });
    const named = grant({ push: 'push', pushNamed: ['main'] });
    expect(await judge('git push origin main', world([TO_MAIN]), named)).toEqual({ ran: null });
  });

  test('runs with a note when its dry run fails or its default branch is unread', async () => {
    const failed = await judge('git push origin fix/x', world('fail'), grant({ push: 'push' }));
    expect(failed).toMatchObject({
      ran: null,
      note: expect.stringContaining('a dry run of it failed'),
    });
    const unread = await judge(
      'git push origin fix/x',
      world([NEW_BRANCH], null),
      grant({ push: 'push' }),
    );
    expect(unread).toMatchObject({ note: expect.stringContaining('could not be read') });
  });

  test('asks first when a step before it can change where it goes, or it is built at run time', async () => {
    const after = await judge(
      'git fetch && git push origin fix/x',
      world(),
      grant({ push: 'push' }),
    );
    expect(after).toMatchObject({
      deny: expect.stringContaining('`git fetch` runs before it'),
    });
    const built = await judge('git push origin "$BRANCH"', world(), grant({ push: 'push' }));
    expect(built).toMatchObject({
      deny: expect.stringContaining('Write the remote and branch out.'),
    });
  });

  test('an option built at run time is named, not the remote or branch', async () => {
    const option = await judge('git push -o "$OPT" origin fix/x', world(), grant(), 'release');
    expect(option).toMatchObject({
      deny: expect.stringContaining(
        'asks whatever the setting: an option of it is built at run time',
      ),
    });
    const command = 'git push --force-with-lease="fix/x:$(git rev-parse HEAD)" origin fix/x';
    const leased = await judge(command, world(), grant({ push: 'lease' }));
    expect(leased).toMatchObject({ deny: expect.stringContaining('Write the option out.') });
    expect(leased).not.toMatchObject({ deny: expect.stringContaining('remote or branch') });
  });
});

describe('a refusal offers what the push writes, not a stand-in', () => {
  const DELETED = '-\t:refs/heads/old\t[deleted]';
  const FORCED = '+\tHEAD:refs/heads/feat/y\tabc...def (forced update)';
  const NEW = '*\tHEAD:refs/heads/feat/y\t[new branch]';
  const UPSTREAM = { origin: '/other.git', upstream: '/remote.git' };
  test.each<[string, string[], StopBefore, Record<string, string> | undefined, string[]]>([
    [
      'git push origin --delete old',
      [DELETED],
      'release',
      undefined,
      ['{"step":"delete","branch":"old"}'],
    ],
    [
      'git push upstream --delete old',
      [DELETED],
      'release',
      UPSTREAM,
      ['{"step":"delete","branch":"old","remote":"upstream"}'],
    ],
    [
      'git push --force-with-lease origin feat/y',
      [FORCED],
      'release',
      undefined,
      ['{"step":"force-push","branch":"feat/y"}'],
    ],
    [
      'git push --force origin feat/y',
      [FORCED],
      'release',
      undefined,
      ['{"step":"force-push-bare","branch":"feat/y"}'],
    ],
    ['git push origin feat/y', [NEW], 'push', undefined, ['{"step":"push","branch":"feat/y"}']],
    [
      'git push',
      [NEW],
      'push',
      UPSTREAM,
      ['{"step":"push","branch":"feat/y","remote":"upstream"}'],
    ],
    [
      'git push /remote.git --delete old',
      [DELETED],
      'release',
      undefined,
      ['{"step":"delete","branch":"old"}'],
    ],
    [
      'git push origin --delete old',
      [DELETED],
      'push',
      undefined,
      ['{"step":"delete","branch":"old"}'],
    ],
    [
      'git commit -m next && git push origin feat/y',
      ['=\tHEAD:refs/heads/feat/y\t[up to date]'],
      'push',
      undefined,
      ['{"step":"push","branch":"feat/y"}'],
    ],
    [
      'git push',
      [NEW],
      'push',
      { mirror: '/remote.git', origin: '/remote.git' },
      ['{"step":"push","branch":"feat/y"}'],
    ],
  ])('%s', async (command, dry, stopBefore, remotes, offers) => {
    const r = await judge(command, world(dry, 'main', remotes), grant(), stopBefore);
    for (const offer of offers) expect(r).toMatchObject({ deny: expect.stringContaining(offer) });
    expect(r).not.toMatchObject({ deny: expect.stringContaining('fix/x') });
  });
  test.each<[string, string[] | 'fail', Record<string, string> | undefined]>([
    ['git push --force-with-lease origin feat/y', 'fail', undefined],
    ['git push origin --delete old older', [DELETED, '-\t:refs/heads/older\t[deleted]'], undefined],
    ['git push origin feat/y :old', [NEW, DELETED], undefined],
    ['git push /remote.git --delete old', [DELETED], { origin: '/other.git' }],
    ['git push remote.git feat/y', [NEW], { origin: '/other.git' }],
    ['git push --force-with-lease origin :old', [DELETED], undefined],
    ['git push origin HEAD:refs/for/main', ['*\tHEAD:refs/for/main\t[new reference]'], undefined],
    ['git push origin feat/c++', ['*\tHEAD:refs/heads/feat/c++\t[new branch]'], undefined],
  ])('%s keeps the stand-in offer', async (command, dry, remotes) => {
    const r = await judge(command, world(dry, 'main', remotes), grant(), 'push');
    expect(r).toMatchObject({ deny: expect.stringContaining('"branch":"fix/x"') });
    expect(r).not.toMatchObject({ deny: expect.stringMatching(/"branch":"(?!fix\/x")/) });
  });
  test('a dry run git cannot start still refuses, with the stand-in offer', async () => {
    const w = world();
    const git: Git = (argv, opts) =>
      argv.includes('--porcelain') ? Promise.reject(new Error('spawn EAGAIN')) : w.git(argv, opts);
    const r = await judge('git push origin feat/y', { ...w, git }, grant(), 'push');
    expect(r).toMatchObject({ deny: expect.stringContaining('"branch":"fix/x"') });
  });
});

test('one dry run serves every check on the same push', async () => {
  const w = world([TO_MAIN]);
  const spec = specOf('git push origin main');
  const ladder: InForce = { stopBefore: 'release', source: 'local' };
  const once = () => judgePush(w.git, () => Promise.resolve(ladder), '/repo', SHOWN, spec, grant());
  await once();
  await once();
  expect(w.calls.filter((c) => c.includes('--porcelain'))).toHaveLength(1);
});

test('a refusal names the settings file it could not read', async () => {
  const ladder: InForce = {
    stopBefore: 'push',
    source: 'local',
    unreadable: 'the local settings: bad',
  };
  const r = await judgePush(
    world().git,
    () => Promise.resolve(ladder),
    '/repo',
    SHOWN,
    specOf('git push origin fix/x'),
    grant(),
  );
  expect(r).toMatchObject({
    deny: expect.stringContaining('could not read the local settings: bad'),
  });
});

test('the refusal quotes the command it was given', async () => {
  const r = await judge('git push origin main', world([TO_MAIN]), grant(), 'push', 'git push now');
  expect(r).toMatchObject({ deny: expect.stringContaining('The command: git push now') });
});

const layerRef = (branch: string) => `*\trefs/heads/${branch}:refs/heads/${branch}\t[new branch]`;

describe('stackLayerPushed', () => {
  const ORIGIN = 'https://github.com/o/r.git';
  const CATALOG = JSON.stringify({
    schemaVersion: 1,
    stacks: [
      {
        trunk: { branch: 'main' },
        branches: [
          { branch: 'spike/one', pullRequest: { number: 1, merged: true } },
          { branch: 'spike/two', pullRequest: { number: 2 } },
          { branch: 'spike/three', pullRequest: { number: 3 } },
        ],
      },
    ],
  });

  // git as the steer sees it: the dry run's ref lines under `To <to>`.
  function gitOf(lines: readonly string[], to = ORIGIN) {
    const calls: string[] = [];
    const git: Git = (argv) => {
      calls.push(argv.join(' '));
      if (argv.includes('--porcelain')) {
        return answer({ stdout: [`To ${to}`, ...lines, 'Done'].join('\n') });
      }
      return answer({ stdout: 'ref: refs/heads/main\tHEAD\n' });
    };
    return { git, calls };
  }

  type Io = Parameters<typeof stackLayerPushed>[3];
  const io = (over: Partial<Io> = {}, config: Record<string, string> = {}): Io => ({
    catalog: () => Promise.resolve(CATALOG),
    config: (key) => Promise.resolve(config[key] ?? null),
    remotes: () => Promise.resolve(['origin']),
    urls: () => Promise.resolve({ fetch: ORIGIN, push: ORIGIN }),
    ...over,
  });

  const steer = (command: string, w: ReturnType<typeof gitOf>, i = io()) =>
    stackLayerPushed(w.git, '/repo', specOf(command), i);

  test('names an unmerged layer pushed where gh-stack pushes it', async () => {
    const w = gitOf([layerRef('spike/two')]);
    expect(await steer('git push origin spike/two', w)).toBe('spike/two');
    expect(w.calls.filter((c) => c.includes('--dry-run'))).toHaveLength(1);
  });

  test('a merged layer, the trunk, a branch in no stack, a tag or a deleted layer is not one', async () => {
    for (const ref of [
      layerRef('spike/one'),
      layerRef('main'),
      layerRef('fix/x'),
      // `refs/tags/x` is as long as `refs/heads/`, so this names spike/two if read as a branch.
      '*\trefs/tags/xspike/two:refs/tags/xspike/two\t[new tag]',
      '-\t:refs/heads/spike/two\t[deleted]',
    ]) {
      expect(await steer('git push origin x', gitOf([ref])), ref).toBeNull();
    }
    const both = gitOf(['-\t:refs/heads/old\t[deleted]', layerRef('spike/two')]);
    expect(await steer('git push origin :old spike/two', both)).toBe('spike/two');
    const after = gitOf([layerRef('fix/x'), layerRef('spike/one'), layerRef('spike/two')]);
    expect(await steer('git push origin fix/x spike/one spike/two', after)).toBe('spike/two');
  });

  test('matches the push URL as git prints it, without its user, among several', async () => {
    const ssh = io({
      urls: () => Promise.resolve({ fetch: ORIGIN, push: `${ORIGIN}\ngit@github.com:o/r.git ` }),
    });
    const w = gitOf([layerRef('spike/two')], 'github.com:o/r.git');
    expect(await steer('git push origin spike/two', w, ssh)).toBe('spike/two');
  });

  test('a layer whose remote cannot be picked or read does not stop the next layer', async () => {
    const pushed = [layerRef('spike/two'), layerRef('spike/three')];
    const config = {
      'branch.spike/two.pushRemote': 'gone',
      'branch.spike/three.pushRemote': 'origin',
    };
    const unread = io(
      {
        urls: (remote) =>
          Promise.resolve(
            remote === 'gone' ? { asks: 'no such remote' } : { fetch: ORIGIN, push: ORIGIN },
          ),
      },
      config,
    );
    const command = 'git push origin spike/two spike/three';
    expect(await steer(command, gitOf(pushed), unread)).toBe('spike/three');
    const unpicked = io(
      { remotes: () => Promise.resolve(['origin', 'backup']) },
      { 'branch.spike/three.pushRemote': 'origin' },
    );
    expect(await steer(command, gitOf(pushed), unpicked)).toBe('spike/three');
    const elsewhere = io(
      {
        urls: (remote) =>
          Promise.resolve(
            remote === 'gone'
              ? { fetch: '/backup.git', push: '/backup.git' }
              : { fetch: ORIGIN, push: ORIGIN },
          ),
      },
      config,
    );
    expect(await steer(command, gitOf(pushed), elsewhere)).toBe('spike/three');
  });

  test('a layer pushed to another remote than the one gh-stack picks is not steered', async () => {
    const picked = io({}, { 'branch.spike/two.pushRemote': 'origin' });
    const w = gitOf([layerRef('spike/two')], '/backup.git');
    expect(await steer('git push backup spike/two', w, picked)).toBeNull();
  });

  test('a remote it cannot pick or read leaves the push to the other checks', async () => {
    const several = io({ remotes: () => Promise.resolve(['origin', 'backup']) });
    const pushed = [layerRef('spike/two')];
    expect(await steer('git push origin spike/two', gitOf(pushed), several)).toBeNull();
    const unread = io({ urls: () => Promise.resolve({ asks: 'no such remote' }) });
    expect(await steer('git push origin spike/two', gitOf(pushed), unread)).toBeNull();
  });

  test('without a readable catalog with stacks, or a push it can rerun, there is no dry run', async () => {
    const empty = JSON.stringify({ schemaVersion: 1, stacks: [] });
    for (const catalog of [null, { asks: 'unreadable' }, 'not json', empty] as const) {
      const w = gitOf([layerRef('spike/two')]);
      const none = io({ catalog: () => Promise.resolve(catalog) });
      expect(await steer('git push origin spike/two', w, none)).toBeNull();
      expect(w.calls).toEqual([]);
    }
    const w = gitOf([layerRef('spike/two')]);
    const spec = { ...specOf('git push origin spike/two'), argv: null };
    expect(await stackLayerPushed(w.git, '/repo', spec, io())).toBeNull();
    expect(w.calls).toEqual([]);
  });
});
