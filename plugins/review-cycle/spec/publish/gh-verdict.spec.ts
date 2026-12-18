import { describe, expect, test } from 'vitest';

import type { Lookup } from '../../hooks/base/engine';
import type { GhAction } from '../../hooks/base/github';
import type { StackRead } from '../../hooks/base/shell/stack';
import { stepAsked } from '../../hooks/fixtures';
import { grantFor } from '../../hooks/publish/act-on';
import { NO_GRANT, type Grant } from '../../hooks/publish/consent';
import {
  judgeGh,
  parsePullRequest,
  type GhLookups,
  type GhVerdict,
} from '../../hooks/publish/gh-verdict';
import type { InForce, StopBefore } from '../../hooks/publish/ladder';
import { askThem, offerOf, type Offer } from '../../hooks/publish/offers';

// What act_on grants for the step a refusal asks about.
const yesTo = (question: string): Grant => {
  const c = offerOf(stepAsked(question));
  if ('error' in c) throw new Error(c.error);
  return grantFor(c.offer);
};
// The act_on input a refusal hands the agent for a reply on #116.
const ASKS_COMMENT = '{"step":"comment","pulls":["116"]}';

type StackLookup = (n: number) => StackRead | { asks: string; slow?: true };

// What gh prints for oakum's version pull request in this repository.
const VERSION_PR = 'false https://github.com/o/r/pull/62 oakum/version-packages';

// GitHub as the lookups see it, recording each lookup made. The pull request
// lookup answers what gh prints, read as lookups.ts reads it.
function world(
  stopBefore: StopBefore,
  answers: Partial<
    Record<'mergeTarget' | 'branch' | 'repoUrl' | 'pullRequest' | 'defaultBranch', Lookup>
  > = {},
  unreadable?: string,
  stack?: StackLookup,
  lease?: { ok: true } | { asks: string; remedy?: string },
) {
  const calls: string[] = [];
  const ladder: InForce = { stopBefore, source: 'local', ...(unreadable && { unreadable }) };
  const answer = <T>(call: string, value: T) => {
    calls.push(call);
    return Promise.resolve(value);
  };
  const pr = answers.pullRequest ?? { out: 'false https://github.com/o/r/pull/7 fix/x' };
  const lookups: GhLookups = {
    reviewOn: true,
    ladder: () => answer('ladder', ladder),
    // Not ready unless a test says so.
    mergeTarget: (lookup) =>
      answer(
        `mergeTarget ${lookup.join(' ')}`,
        // A stack's layers are looked up by number, each answering for itself
        // in the state the test gives.
        stack === undefined
          ? (answers.mergeTarget ?? { out: 'https://github.com/o/r/pull/1 OPEN BLOCKED' })
          : {
              out: `https://github.com/o/r/pull/${lookup[0]} ${answers.mergeTarget?.out ?? 'OPEN BLOCKED'}`,
            },
      ),
    repoUrl: () => answer('repoUrl', answers.repoUrl ?? { out: 'https://github.com/o/r' }),
    // The checkout is on the branch every pull request here is headed by.
    branch: () => answer('branch', answers.branch ?? { out: 'fix/x' }),
    pullRequest: (head, what) =>
      answer(
        `pullRequest ${head.join(' ')}`,
        pr.asks === undefined
          ? parsePullRequest(pr.out, what)
          : { asks: pr.asks, ...(pr.slow && { slow: pr.slow }) },
      ),
    defaultBranch: (repo) =>
      answer(`defaultBranch ${repo ?? '-'}`, answers.defaultBranch ?? { out: 'main' }),
    stack: (n) => answer(`stack ${n}`, stack?.(n) ?? { asks: 'no stack here' }),
    stackLease: (step, remote) =>
      answer(
        `stackLease ${step} ${remote ?? '-'}`,
        lease ?? { asks: 'this clone tracks no stack' },
      ),
    // Every stack this file pushes holds only reviewed content.
    stackUnreviewed: (remote) => answer(`stackUnreviewed ${remote ?? '-'}`, { note: null }),
    branchesUnreviewed: (remote, branches, base) =>
      answer(`branchesUnreviewed ${remote ?? '-'} ${branches.join(',')} ${base ?? '-'}`, {
        note: null,
      }),
  };
  return { calls, lookups };
}

const grant = (g: Partial<Grant> = {}): Grant => ({ ...NO_GRANT, ...g });
// What the ready lookup prints for pull request `n`.
const pull = (n: number, mergeState: string, repo = 'o/r', state = 'OPEN') => ({
  out: `https://github.com/${repo}/pull/${n} ${state} ${mergeState}\n`,
});
const push = (ref: Extract<GhAction, { kind: 'push' }>['ref']): GhAction => ({ kind: 'push', ref });
const merge = (auto: boolean): GhAction => ({ kind: 'merge', admin: false, auto, lookup: ['1'] });
const READY: GhAction = { kind: 'pr', does: 'ready' };
const there = (n: number, repo: string): GhAction => ({
  kind: 'merge',
  admin: false,
  auto: false,
  lookup: [String(n), '--repo', repo],
});

async function judge(actions: GhAction[], w: ReturnType<typeof world>, granted = grant()) {
  return judgeGh('the call', actions, { grant: granted }, w.lookups);
}

describe('GitHub writes on the ladder', () => {
  test('no write reads no settings', async () => {
    const w = world('push');
    expect(await judge([], w)).toEqual({ ran: [] });
    expect(w.calls).toEqual([]);
  });

  test('a pull request runs below its rung, noted, and is refused at it', async () => {
    const below = await judge([{ kind: 'pr' }], world('merge'));
    expect(below).toEqual({
      ran: [{ step: 'pr', ladder: { stopBefore: 'merge', source: 'local' } }],
    });
    const at = await judge([{ kind: 'pr' }], world('open PR'));
    expect(at).toMatchObject({ deny: expect.stringContaining('has not asked for a pull request') });
    expect(at).toMatchObject({ deny: expect.stringContaining('To open one,') });
    expect(at).toMatchObject({
      deny: expect.stringContaining(
        'end your reply on the question "Open a pull request?", and end your turn',
      ),
    });
    expect(await judge([{ kind: 'pr' }], world('open PR'), grant({ pr: true }))).toEqual({
      ran: [],
    });
  });

  test.each([
    ['ready', 'mark the pull request ready for review'],
    ['revert', 'open a pull request that reverts a merged one'],
  ] as const)('a refused %s asks to %s, under a ship grant too', async (does, what) => {
    for (const layers of [undefined, ['three']]) {
      const r = await judgeGh(
        'the call',
        [{ kind: 'pr', does }],
        { grant: grant(), ...(layers && { layers }) },
        world('open PR').lookups,
      );
      const deny = 'deny' in r ? r.deny : '';
      expect(deny).toContain(`the question "${what.charAt(0).toUpperCase()}${what.slice(1)}?"`);
      expect(deny).toContain('To run it,');
      expect(deny).toContain(`{"step":"pr","does":["${does}"]}`);
      expect(deny).not.toContain('--head <layer>');
    }
  });

  test.each(['link', 'submit'] as const)(
    'a stack %s beside a pull request action is refused before any grant is asked',
    async (step) => {
      const where = { unread: 'it runs beside other commands' };
      const stack: GhAction = { kind: 'stack', step, where };
      for (const actions of [
        [READY, stack],
        [stack, READY],
      ]) {
        const r = await judge(actions, world('open PR'));
        const deny = 'deny' in r ? r.deny : '';
        expect(deny).toContain(`\`gh stack ${step}\``);
        expect(deny).not.toContain('mcp__review-cycle__act_on');
      }
    },
  );

  test('a refused pull request action names no other step of its command', async () => {
    const r = await judge([READY, merge(false)], world('open PR'));
    expect('deny' in r ? r.deny : '').toContain(
      'the question "Mark the pull request ready for review?", and end your turn',
    );
  });

  test('a command repeating a pull request action is run apart, not asked for', async () => {
    const r: GhVerdict = await judge([READY, READY], world('open PR'));
    const twice = 'deny' in r ? r.deny : '';
    expect(twice).toContain('repeats one, so nothing ran. Run each as its own command');
    expect(twice).not.toContain('mcp__review-cycle__act_on');
  });

  test('an unread gh action is refused before a pull request beside it is asked for', async () => {
    const unread: GhAction = { kind: 'unread', why: 'its verb comes from a variable' };
    const r = await judge([READY, unread], world('open PR'));
    expect('deny' in r ? r.deny : '').toContain('its verb comes from a variable');
  });

  test.each([
    [[READY, { kind: 'pr' }], 'mark the pull request ready for review and open a pull request'],
    [[{ kind: 'pr' }, READY], 'open a pull request and mark the pull request ready for review'],
  ] satisfies [GhAction[], string][])(
    'a refusal of %j names every pull request action one grant runs',
    async (actions, what) => {
      for (const layers of [undefined, ['three']]) {
        const r = await judgeGh(
          'the call',
          actions,
          { grant: grant(), ...(layers && { layers }) },
          world('open PR').lookups,
        );
        expect('deny' in r ? r.deny : '').toContain(
          `the question "${what.charAt(0).toUpperCase()}${what.slice(1)}?", and end your turn`,
        );
      }
      expect(await judge(actions, world('open PR'), grant({ pr: true }))).toEqual({ ran: [] });
    },
  );

  test('an unread write is refused with its remedy, or the default one', async () => {
    const own = await judge(
      [{ kind: 'unread', why: 'it is built at run time', remedy: 'Write it out.' }],
      world('release'),
    );
    expect(own).toMatchObject({
      deny: 'it is built at run time, so the gate cannot tell which step it takes, and nothing ran. Write it out. The command: the call',
    });
    const plain = await judge([{ kind: 'unread', why: 'x' }], world('release'));
    expect(plain).toMatchObject({
      deny: expect.stringContaining('Run the gh command itself, written out.'),
    });
  });

  test('unreadable settings are named in the refusal', async () => {
    const r = await judge([{ kind: 'approve' }], world('push', {}, 'the local settings: bad'));
    expect(r).toMatchObject({ deny: expect.stringContaining('could not read the local settings') });
  });

  test('a refused thread reply points at the reply tool, not act_on', async () => {
    const r = await judge([{ kind: 'comment', thread: 'reply' }], world('release'));
    expect(r).toMatchObject({
      deny: expect.stringContaining(
        "with review-cycle's mcp__review-cycle__reply tool instead, taking thread ids from mcp__review-cycle__threads: it runs without asking when the user's prUpdates setting allows the reply",
      ),
    });
    expect(r).not.toMatchObject({ deny: expect.stringContaining('mcp__review-cycle__act_on') });
    // A top-level comment beside the reply still needs the user's grant.
    const mixed = await judge(
      [{ kind: 'comment', thread: 'reply' }, { kind: 'comment' }],
      world('release'),
    );
    expect(mixed).toMatchObject({ deny: expect.stringContaining(ASKS_COMMENT) });
    expect(mixed).not.toMatchObject({ deny: expect.stringContaining('push, reply and resolve') });
    expect(
      await judge([{ kind: 'comment', thread: 'reply' }], world('push'), grant({ comment: true })),
    ).toEqual({ ran: [] });
  });

  test('a refused resolve asks, and names the setting under which the reply tool resolves', async () => {
    const runs: GhAction[][] = [
      [{ kind: 'comment', thread: 'resolve' }],
      [
        { kind: 'comment', thread: 'reply' },
        { kind: 'comment', thread: 'resolve' },
      ],
    ];
    for (const actions of runs) {
      const r = await judge(actions, world('release'));
      expect(r).toMatchObject({
        deny: expect.stringContaining(
          "When the user's prUpdates setting is `push, reply and resolve`, review-cycle's mcp__review-cycle__reply tool resolves a thread a bot opened",
        ),
      });
      expect(r).toMatchObject({ deny: expect.stringContaining(ASKS_COMMENT) });
    }
  });

  test('a comment runs below the rung a pull request does, and asks at it', async () => {
    const comment: GhAction = { kind: 'comment', lookup: ['446'] };
    expect(await judge([comment], world('merge'))).toMatchObject({
      ran: [{ step: 'comment' }],
    });
    const r = await judge([comment], world('open PR'));
    expect(r).toMatchObject({ deny: expect.stringContaining('the question "Comment on #446?"') });
    expect(r).toMatchObject({
      deny: expect.stringContaining('{"step":"comment","pulls":["446"]}'),
    });
    expect(r).not.toMatchObject({ deny: expect.stringContaining('116') });
    expect(await judge([comment], world('push'), grant({ comment: true }))).toEqual({
      ran: [],
    });
  });
  test("a comment elsewhere is named with its repository, and an unnamed one by GitHub's answer", async () => {
    const elsewhere = await judge(
      [{ kind: 'comment', lookup: ['446', '--repo', 'other/x'] }],
      world('push'),
    );
    expect(elsewhere).toMatchObject({
      deny: expect.stringContaining('{"step":"comment","pulls":["other/x#446"]}'),
    });
    const unnamed = await judge([{ kind: 'comment', lookup: [] }], world('push'));
    expect(unnamed).toMatchObject({ deny: expect.stringContaining('"pulls":["1"]') });
  });
  test('a reply on a review thread still needs the request whatever the rung', async () => {
    const r = await judge([{ kind: 'comment', thread: 'resolve' }], world('release'));
    expect(r).toMatchObject({ deny: expect.stringContaining(ASKS_COMMENT) });
    expect(r).toMatchObject({
      deny: expect.stringContaining('show the user what the replies would say'),
    });
  });
});

describe('a push through GitHub', () => {
  test('to a feature branch runs below the rung, after a default-branch lookup', async () => {
    const w = world('open PR');
    const r = await judge([push({ branch: 'fix/x', repo: 'o/r' })], w);
    expect(r).toMatchObject({ ran: [{ step: 'push' }] });
    expect(w.calls).toEqual(['ladder', 'defaultBranch o/r']);
  });

  test('to the default branch asks', async () => {
    const r = await judge([push({ branch: 'main', repo: 'o/r' })], world('release'));
    expect(r).toMatchObject({
      deny: expect.stringContaining('it pushes to `main`, the default branch'),
    });
  });

  test('a lookup that prints nothing asks', async () => {
    const r = await judge(
      [push({ branch: 'main', repo: 'o/r' })],
      world('release', { defaultBranch: { out: '' } }),
    );
    expect(r).toMatchObject({
      deny: expect.stringContaining('looking up the default branch printed nothing'),
    });
  });

  test('surrounding space in a lookup is not part of its answer', async () => {
    const padded = world('release', { defaultBranch: { out: ' main\n' } });
    expect(await judge([push({ branch: 'main', repo: 'o/r' })], padded)).toMatchObject({
      deny: expect.stringContaining('it pushes to `main`, the default branch'),
    });
    const release = world('release', { pullRequest: { out: VERSION_PR } });
    expect(
      await judge([{ kind: 'merge', admin: false, auto: false, lookup: ['62'] }], release),
    ).toMatchObject({
      deny: expect.stringContaining('{"step":"release","pulls":["62"]}'),
    });
  });

  test('a pull request whose branch is empty asks', async () => {
    const w = world('release');
    w.lookups.pullRequest = () => Promise.resolve({ cross: false, repo: 'o/r', branch: '' });
    expect(await judge([push({ head: ['7'] })], w)).toMatchObject({
      deny: expect.stringContaining('names no branch'),
    });
  });

  test('a lookup that rejects reaches the caller, which refuses', async () => {
    const w = world('release');
    w.lookups.defaultBranch = () => Promise.reject(new Error('gh gone'));
    await expect(judge([push({ branch: 'fix/x', repo: 'o/r' })], w)).rejects.toThrow('gh gone');
    w.lookups.ladder = () => Promise.reject(new Error('settings gone'));
    await expect(judge([{ kind: 'pr' }], w)).rejects.toThrow('settings gone');
  });

  test('a failed lookup asks, saying why', async () => {
    const w = world('release', {
      defaultBranch: { asks: 'looking up the default branch failed (x)' },
    });
    const r = await judge([push({ branch: 'fix/x', repo: 'o/r' })], w);
    expect(r).toMatchObject({
      deny: expect.stringContaining('looking up the default branch failed (x)'),
    });
  });

  test("a pull request's branch is looked up on its own host", async () => {
    const w = world('release', {
      pullRequest: { out: 'false https://ghe.example.com/o2/r2/pull/7 release' },
      defaultBranch: { out: 'main' },
    });
    expect(await judge([push({ head: ['7'] })], w)).toMatchObject({ ran: [{ step: 'push' }] });
    expect(w.calls).toEqual(['ladder', 'pullRequest 7', 'defaultBranch ghe.example.com/o2/r2']);
  });

  test("a fork's branch, or a lookup that prints something else, asks", async () => {
    const fork = world('release', {
      pullRequest: { out: 'true https://github.com/f/r/pull/7 x' },
    });
    expect(await judge([push({ head: ['7'] })], fork)).toMatchObject({
      deny: expect.stringContaining("the pull request's fork"),
    });
    for (const out of ['nothing like it', 'false https://github.com/o/r/issues/7 x']) {
      expect(
        await judge([push({ head: ['7'] })], world('release', { pullRequest: { out } })),
      ).toMatchObject({ deny: expect.stringContaining(`printed \`${out}\``) });
    }
  });

  test('a push that asks for its own reason is never let through, and looks nothing up', async () => {
    const w = world('release');
    const r = await judge([push({ asks: 'it pushes a tag', force: false })], w);
    expect(r).toMatchObject({ deny: expect.stringContaining('it pushes a tag') });
    expect(w.calls).toEqual(['ladder']);
  });

  test('a forced update naming no branch is no answer away from running, though a bare force covers it', async () => {
    const forced = push({ asks: 'it force-updates `x`', force: true });
    const r = await judge([forced], world('release'), grant({ push: 'lease' }));
    expect(r).toMatchObject({ deny: expect.stringContaining('no answer lets it run') });
    expect(r).toMatchObject({ deny: expect.not.stringContaining('bare force') });
    expect(await judge([forced], world('push'), grant({ push: 'bare' }))).toEqual({
      ran: [],
      notes: [
        'review-cycle ran the push the user asked for without checking where it goes: it force-updates `x`. If it may have reached the default branch or a tag they did not name, tell them.',
      ],
    });
  });

  test('a requested pull request lets no GitHub push through', async () => {
    const w = world('push');
    const r = await judge([push({ branch: 'fix/x', repo: 'o/r' })], w, grant({ pr: true }));
    expect(r).toMatchObject({ deny: expect.stringContaining('has not asked for a push') });
    // The default branch is read to pick the question a yes must answer.
    expect(w.calls).toEqual(['ladder', 'defaultBranch o/r']);
  });

  test('a requested push to the default branch asks unless the request named it', async () => {
    const main = push({ branch: 'main', repo: 'o/r' });
    expect(await judge([main], world('release'), grant({ push: 'push' }))).toMatchObject({
      deny: expect.stringContaining('`main`, the default branch, so nothing ran. To push there'),
    });
    expect(
      await judge([main], world('push'), grant({ push: 'push', pushNamed: ['main'] })),
    ).toEqual({ ran: [] });
    expect(
      await judge([push({ branch: 'fix/x', repo: 'o/r' })], world('push'), grant({ push: 'push' })),
    ).toEqual({ ran: [] });
  });

  test('a requested tag write asks unless the request named the tag', async () => {
    const tag = push({ asks: 'it pushes a tag', force: false, tag: 'v1.2.0' });
    expect(await judge([tag], world('push'), grant({ push: 'push' }))).toMatchObject({
      deny: expect.stringContaining('{"step":"push-tag","version":"v1.2.0"}'),
    });
    const named = grant({ push: 'push', pushNamed: ['tag:v1.2.0'] });
    expect(await judge([tag], world('push'), named)).toEqual({ ran: [] });
  });

  test('a forced tag write a bare force covers asks the forced question, whose yes runs it', async () => {
    const forced = push({ asks: 'it force-updates `v1`', force: true, tag: 'v1' });
    expect(await judge([forced], world('push'), grant({ push: 'bare' }))).toMatchObject({
      deny: expect.stringContaining('{"step":"force-push-tag","version":"v1"}'),
    });
    const yes = yesTo('Force-push the `v1` tag without a lease?');
    expect(await judge([forced], world('push'), yes)).toEqual({ ran: [] });
  });

  test('a requested forced update or delete of the default branch asks', async () => {
    const forced = push({
      asks: 'it force-updates `main`',
      force: true,
      branch: { name: 'main', repo: 'o/r', deletes: false },
    });
    expect(await judge([forced], world('push'), grant({ push: 'bare' }))).toMatchObject({
      deny: expect.stringContaining('{"step":"force-push-bare","branch":"main"}'),
    });
    const named = grant({ push: 'bare', pushNamed: ['main'] });
    expect(await judge([forced], world('push'), named)).toEqual({ ran: [] });
    const deleted = push({
      asks: 'it deletes `main`',
      force: false,
      branch: { name: 'main', repo: 'o/r', deletes: true },
    });
    expect(
      await judge([deleted], world('push'), grant({ push: 'push', pushNamed: ['main'] })),
    ).toMatchObject({ deny: expect.stringContaining('The gate never does that for the user') });
  });

  test('a requested delete says so when the default branch cannot be looked up', async () => {
    const down = world('push', { defaultBranch: { asks: 'gh is not logged in' } });
    const deleted = push({
      asks: 'it deletes `develop`',
      force: false,
      branch: { name: 'develop', repo: 'o/r', deletes: true },
    });
    expect(await judge([deleted], down, grant({ push: 'push' }))).toEqual({
      ran: [],
      notes: [
        'review-cycle ran the push the user asked for without checking where it goes: gh is not logged in. If it may have reached the default branch or a tag they did not name, tell them.',
      ],
    });
  });

  test('a requested write whose branch is built at run time asks', async () => {
    const built = push({
      asks: 'the branch it names is built at run time',
      force: false,
      unknown: true,
    });
    expect(await judge([built], world('push'), grant({ push: 'push' }))).toMatchObject({
      deny: expect.stringContaining('Write the branch and repository out'),
    });
  });

  test('a requested write that names no branch asks', async () => {
    const unnamed = push({ asks: 'it names no branch', force: false, toDefault: true });
    expect(await judge([unnamed], world('push'), grant({ push: 'push' }))).toMatchObject({
      deny: expect.stringContaining('Write the branch and repository out in the call'),
    });
  });

  test('a requested push to main asks when the default branch cannot be looked up', async () => {
    const down = world('push', { defaultBranch: { asks: 'gh is not logged in' } });
    const main = push({ branch: 'main', repo: 'o/r' });
    expect(await judge([main], down, grant({ push: 'push' }))).toMatchObject({
      deny: expect.stringContaining('`main`, the default branch'),
    });
    const other = await judge(
      [push({ branch: 'fix/x', repo: 'o/r' })],
      down,
      grant({ push: 'push' }),
    );
    expect(other).toEqual({
      ran: [],
      notes: [
        'review-cycle ran the push the user asked for without checking where it goes: gh is not logged in. If it may have reached the default branch or a tag they did not name, tell them.',
      ],
    });
  });
});

describe('a refusal that names a step', () => {
  test.each<Offer>([
    { step: 'merge', pulls: ['116'] },
    { step: 'merge-release', pull: '62' },
    { step: 'approve', pull: '116' },
    { step: 'release', versions: ['v0.25.0'] },
    { step: 'push', branch: 'fix/x' },
    { step: 'force-push', branch: 'fix/x' },
    { step: 'force-push-bare', branch: 'fix/x' },
    { step: 'delete', branch: 'fix/x' },
  ])('$step: says to ask, and hands act_on an input that grants it', (sample) => {
    const refusal = askThem(sample, 'git x');
    expect(refusal).toContain('say in your own words what it does, end your reply on the question');
    expect(refusal).toContain('call mcp__review-cycle__act_on now with the words of theirs');
    // The question itself carries the stand-in, so it says to replace it there too.
    expect(refusal).toMatch(
      /\?" with the real pull request, branch, remote or version in place of/,
    );
    const input = /as quote and (\{.+?\}), with the real/.exec(refusal)?.[1] ?? '';
    const c = offerOf(JSON.parse(input));
    expect('offer' in c && grantFor(c.offer)).not.toEqual(NO_GRANT);
  });

  test('an approval names the approve step', async () => {
    const r = await judge([{ kind: 'approve' }], world('push'));
    expect(r).toMatchObject({ deny: expect.stringContaining('"step":"approve"') });
    expect(r).toMatchObject({ deny: expect.stringContaining('the question "Approve #116?"') });
  });

  test('an approval runs unasked below the merge rung', async () => {
    expect(await judge([{ kind: 'approve' }], world('release'))).toMatchObject({
      ran: [{ step: 'approve' }],
    });
  });

  test('a merge whose pull request cannot be looked up says GitHub could not be read', async () => {
    const lost = world('release', { mergeTarget: { asks: 'looking it up failed (z)' } });
    const r = await judge([there(5, 'o/r')], lost, yesTo('Merge #5?'));
    expect(r).toMatchObject({
      deny: expect.stringContaining('GitHub could not be read (looking it up failed (z))'),
    });
    expect(r).toMatchObject({ deny: expect.stringContaining('`gh auth status`') });
    expect(r).not.toMatchObject({ deny: expect.stringContaining('Merge #116?') });
    expect(r).not.toMatchObject({ deny: expect.stringContaining('which releases') });
  });
});

describe('a merge', () => {
  test('allowed by the setting and unasked, is noted as a merge', async () => {
    const one: GhAction = { kind: 'merge', admin: false, auto: false, lookup: ['1'] };
    const plain = world('release');
    expect(await judge([one], plain)).toEqual(merged('release'));
    expect(plain.calls).toEqual(['ladder', 'pullRequest 1']);
    // A lookup that fails may hide a release, which always asks.
    const lost = world('release', { pullRequest: { asks: 'looking it up failed (x)' } });
    expect(await judge([one], lost)).toMatchObject({
      deny: expect.stringContaining('the merge may be a release'),
    });
  });

  test('a release asked for does not hide an unasked merge of another', async () => {
    const one: GhAction = { kind: 'merge', admin: false, auto: false, lookup: ['1'] };
    expect(await judge([one], world('release'), grant({ release: true }))).toEqual(
      merged('release'),
    );
    // Of the version pull request, the release was asked for, so nothing is noted.
    const version = world('release', { pullRequest: { out: VERSION_PR } });
    expect(await judge([one], version, grant({ release: true }))).toEqual({ ran: [] });
  });

  test("of oakum's version pull request is a release", async () => {
    const w = world('release', { pullRequest: { out: VERSION_PR } });
    const r = await judge(
      [{ kind: 'merge', admin: false, auto: false, lookup: ['62', '--repo', 'o/r'] }],
      w,
    );
    expect(r).toMatchObject({
      deny: expect.stringContaining('{"step":"release","pulls":["62"]}'),
    });
    expect(r).not.toMatchObject({ deny: expect.stringContaining('v0.25.0') });
    expect(w.calls).toEqual(['ladder', 'pullRequest 62 --repo o/r', 'repoUrl']);
  });

  test("asked for, still asks for oakum's version pull request, found by its branch", async () => {
    const w = world('merge', { pullRequest: { out: `false ${PR1} oakum/version-packages` } });
    const r = await judge([merge(false)], w, grant({ merge: true }));
    expect(r).toMatchObject({ deny: expect.stringContaining('has not asked for a release') });
    const released = grant({ merge: true, release: true });
    expect(await judge([merge(false)], w, released)).toEqual({ ran: [] });
  });

  const PR1 = 'https://github.com/o/r/pull/1';
  describe('asked for with no pull request named', () => {
    const away = { branch: { out: 'main' } } as const;
    const unnamedDeny = '#1 is neither this branch';
    test('covers the current branch’s, or a bare gh pr merge', async () => {
      const unnamed = grant({ merge: true });
      expect(await judge([merge(false)], world('merge'), unnamed)).toEqual({ ran: [] });
      const bare: GhAction = { kind: 'merge', admin: false, auto: false, lookup: [] };
      expect(await judge([bare], world('merge', away), unnamed)).toEqual({ ran: [] });
    });

    test('asks before merging another branch’s pull request', async () => {
      const r = await judge([merge(false)], world('merge', away), grant({ merge: true }));
      expect(r).toMatchObject({
        deny: expect.stringContaining(
          `it merges #1, and the user named no pull request, and ${unnamedDeny}`,
        ),
      });
      expect(r).toMatchObject({
        deny: expect.stringContaining('{"step":"merge","pulls":["1"]}'),
      });
    });

    test('asks before merging a fork’s pull request whose branch shares a name', async () => {
      for (const branch of ['fix/x', 'oakum/version-packages']) {
        const fork = world('merge', { pullRequest: { out: `true ${PR1} ${branch}` } });
        expect(await judge([merge(false)], fork, grant({ merge: true }))).toMatchObject({
          deny: expect.stringContaining(unnamedDeny),
        });
      }
    });

    test('names why when a lookup fails, retrying when GitHub was slow', async () => {
      const lost = world('merge', { branch: { asks: 'reading it failed (y)' } });
      expect(await judge([merge(false)], lost, grant({ merge: true }))).toMatchObject({
        deny: expect.stringContaining(
          "the gate cannot tell whether #1 is this branch's or the version pull request: reading it failed (y)",
        ),
      });
      // A checkout on no branch heads no pull request.
      const detached = world('merge', { branch: { out: '' } });
      expect(await judge([merge(false)], detached, grant({ merge: true }))).toMatchObject({
        deny: expect.stringContaining("is neither this branch's nor the version pull request"),
      });
      const headless = world('merge', { pullRequest: { asks: 'looking it up failed (x)' } });
      const failed = await judge([merge(false)], headless, grant({ merge: true }));
      expect(failed).toMatchObject({ deny: expect.stringContaining('looking it up failed (x)') });
      expect(failed).toMatchObject({
        deny: expect.stringContaining('{"step":"merge","pulls":["1"]}'),
      });
      const slow = world('merge', { pullRequest: { asks: 'it timed out', slow: true } });
      expect(await judge([merge(false)], slow, grant({ merge: true }))).toMatchObject({
        deny: expect.stringContaining(
          "to run themselves. If you hand it over, tell the user it may merge oakum's version pull request, which releases. The command:",
        ),
      });
    });

    test('a named merge GitHub was slow to look up is run again, not asked as a release', async () => {
      const named = grant({ merge: true, mergeNamed: ['1'] });
      const slow = world('merge', { pullRequest: { asks: 'it timed out', slow: true } });
      const retried = await judge([merge(false)], slow, named);
      expect(retried).toMatchObject({
        deny: expect.stringContaining('Run the same command again'),
      });
      expect(retried).toMatchObject({
        deny: expect.stringContaining(
          'if it fails the same way again, give the user the gh command that does the same',
        ),
      });
      expect(retried).not.toMatchObject({ deny: expect.stringContaining('merge-release') });
      const lost = world('merge', { pullRequest: { asks: 'looking it up failed (x)' } });
      const asked = await judge([merge(false)], lost, named);
      expect(asked).toMatchObject({
        deny: expect.stringContaining('{"step":"merge-release","pulls":["1"]}'),
      });
      expect(asked).not.toMatchObject({ deny: expect.stringContaining('Run the same command') });
    });

    test("a merge named in another repository is asked about by that repository's pull request", async () => {
      const other = world('merge', {
        mergeTarget: { out: 'https://github.com/x/y/pull/5 OPEN BLOCKED' },
        pullRequest: { asks: 'looking it up failed (x)' },
      });
      const r = await judge(
        [there(5, 'x/y')],
        other,
        grant({ merge: true, mergeNamed: ['x/y#5'] }),
      );
      expect(r).toMatchObject({
        deny: expect.stringContaining('{"step":"merge-release","pulls":["x/y#5"]}'),
      });
    });

    test('reads an Enterprise host served over http', async () => {
      const w = world('merge', {
        pullRequest: { out: 'false http://ghe.example.com/o/r/pull/1 fix/x' },
      });
      expect(await judge([merge(false)], w, grant({ merge: true }))).toEqual({ ran: [] });
    });

    test('never reads a fork’s version branch as a release', async () => {
      const fork = world('push', {
        pullRequest: { out: VERSION_PR.replace('false', 'true') },
        mergeTarget: { out: 'https://github.com/o/r/pull/1 OPEN BLOCKED' },
      });
      const asked = grant({ merge: true, release: true });
      expect(await judge([merge(false)], fork, asked)).toMatchObject({
        deny: expect.stringContaining('it merges #1'),
      });
    });
  });

  test('asked for by number, reaches only the version pull request it names, which still asks', async () => {
    const version = { pullRequest: { out: VERSION_PR } } as const;
    const other = await judge(
      [merge(false)],
      world('release', version),
      grant({ merge: true, mergeNamed: ['131'] }),
    );
    expect(other).toMatchObject({
      deny: expect.stringContaining('it merges #1, and the user asked to merge #131'),
    });
    const named = await judge(
      [merge(false)],
      world('release', version),
      grant({ merge: true, mergeNamed: ['1'] }),
    );
    expect(named).toMatchObject({ deny: expect.stringContaining('has not asked for a release') });
    // Another pull request it did not name is refused, whatever the setting.
    const other131 = grant({ merge: true, mergeNamed: ['131'] });
    expect(await judge([merge(false)], world('release'), other131)).toMatchObject({
      deny: expect.stringContaining('it merges #1, and the user asked to merge #131'),
    });
  });

  test('that may be a release asks when the lookup fails', async () => {
    const w = world('release', {
      pullRequest: { asks: 'looking up the pull request it merges failed (x)' },
    });
    const r = await judge([{ kind: 'merge', admin: false, auto: false, lookup: ['62'] }], w);
    expect(r).toMatchObject({
      deny: expect.stringContaining('{"step":"merge-release","pulls":["62"]}'),
    });
    expect(r).toMatchObject({ deny: expect.stringContaining('"step":"merge-release"') });
  });

  test('not allowed, names why the lookup could not tell', async () => {
    const failed = world('merge', { pullRequest: { asks: 'looking up it failed (x)' } });
    expect(
      await judge([{ kind: 'merge', admin: false, auto: false, lookup: ['62'] }], failed),
    ).toMatchObject({
      deny: expect.stringContaining('This asks whatever the setting: looking up it failed (x).'),
    });
    const garbled = world('release', { pullRequest: { out: 'oakum/version-packages' } });
    expect(
      await judge([{ kind: 'merge', admin: false, auto: false, lookup: ['62'] }], garbled),
    ).toMatchObject({
      deny: expect.stringContaining(
        'looking up the pull request it merges printed `oakum/version-packages`',
      ),
    });
    const unnamed = await judge(
      [{ kind: 'merge', admin: false, auto: false, lookup: { cannot: 'unnamed' } }],
      world('release'),
    );
    expect(unnamed).toMatchObject({
      deny: expect.stringContaining('it does not name the pull request by number and repository'),
    });
  });

  test('beside other steps, or picked elsewhere, cannot be looked up', async () => {
    const beside = await judge(
      [{ kind: 'merge', admin: false, auto: false, lookup: { cannot: 'beside' } }],
      world('release'),
    );
    expect(beside).toMatchObject({
      deny: expect.stringContaining('Run the merge as its own command'),
    });
    expect(beside).toMatchObject({
      deny: expect.stringContaining('`gh pr merge <number> --repo <owner>/<name>`'),
    });
    const elsewhere = await judge(
      [{ kind: 'merge', admin: false, auto: false, lookup: { cannot: 'elsewhere' } }],
      world('release'),
    );
    expect(elsewhere).toMatchObject({ deny: expect.stringContaining('`GH_REPO=`') });
  });

  describe('asked for by a yes', () => {
    test.each([
      ['a failed read', { asks: 'looking up the pull request failed (x)' }, 'failed (x)'],
      [
        'several lines',
        { out: '1 https://github.com/o/r/pull/1 CLEAN\nBLOCKED' },
        'printed "1 https',
      ],
      ['null', { out: 'null' }, 'printed "null"'],
      [
        'trailing words',
        { out: 'https://github.com/o/r/pull/1 OPEN CLEAN extra' },
        'printed "https',
      ],
    ] as const)('refuses a merge it cannot look up on %s', async (_, mergeTarget, why) => {
      const r = await judge([merge(false)], world('release', { mergeTarget }), yesTo('Merge #1?'));
      expect(r).toMatchObject({ deny: expect.stringContaining(why) });
    });

    test('a yes to Release #N? covers that version pull request and no other', async () => {
      const action: GhAction = { kind: 'merge', admin: false, auto: false, lookup: ['62'] };
      const answers = {
        mergeTarget: pull(62, 'CLEAN'),
        pullRequest: { out: VERSION_PR },
      } as const;
      for (const rung of ['push', 'merge'] as const) {
        expect(await judge([action], world(rung, answers), yesTo('Release #62?'))).toEqual({
          ran: [],
        });
        expect(await judge([action], world(rung, answers), yesTo('Release #46?'))).toMatchObject({
          deny: expect.stringContaining('it merges #62, and the user asked to merge #46'),
        });
      }
    });

    test('a merge request naming a pull request binds to the number GitHub resolves', async () => {
      const granted = yesTo('Merge #131?');
      const url: GhAction = {
        kind: 'merge',
        admin: false,
        auto: false,
        lookup: ['https://github.com/o/r/pull/130/files/131'],
      };
      const r = await judge([url], world('merge', { mergeTarget: pull(130, 'CLEAN') }), granted);
      expect(r).toMatchObject({
        deny: expect.stringContaining('it merges #130, and the user asked to merge #131'),
      });
      const failed = await judge(
        [url],
        world('release', {
          mergeTarget: { asks: 'looking up the pull request it merges failed (x)' },
        }),
        granted,
      );
      expect(failed).toMatchObject({
        deny: expect.stringContaining('GitHub could not be read'),
      });
    });

    describe('in a repository the user named', () => {
      const HOME = { repoUrl: { out: 'https://github.com/oakoss/claude-plugins' } };
      const linesmith = (mergeState = 'CLEAN') =>
        world('release', { ...HOME, mergeTarget: pull(53, mergeState, 'oakoss/linesmith') });

      test('a grant to merge it merges it', async () => {
        const yes = yesTo('Merge oakoss/linesmith#53?');
        expect(await judge([there(53, 'oakoss/linesmith')], linesmith(), yes)).toEqual({ ran: [] });
      });

      test('the refusal names it with its repository, and a grant for it merges it alone', async () => {
        const w = () => world('merge', { ...HOME, mergeTarget: pull(5, 'CLEAN', 'org/.github') });
        const refused = await judge([there(5, 'org/.github')], w(), yesTo('Merge #5?'));
        expect(refused).toMatchObject({
          deny: expect.stringContaining('{"step":"merge","pulls":["org/.github#5"]}'),
        });
        const yes = yesTo('Merge org/.github#5?');
        expect(await judge([there(5, 'org/.github')], w(), yes)).toEqual({ ran: [] });
        const other = world('merge', { ...HOME, mergeTarget: pull(5, 'CLEAN', 'org/other') });
        expect(await judge([there(5, 'org/other')], other, yes)).toHaveProperty('deny');
      });

      test('on another host than github.com, the refusal still names it by repository', async () => {
        const enterprise = world('merge', {
          repoUrl: { out: 'https://ghe.example.com/oakoss/claude-plugins' },
          mergeTarget: { out: 'https://ghe.example.com/org/.github/pull/5 OPEN CLEAN\n' },
        });
        const r = await judge([there(5, 'org/.github')], enterprise, yesTo('Merge #5?'));
        expect(r).toMatchObject({ deny: expect.stringContaining('"pulls":["org/.github#5"]') });
        expect(r).not.toMatchObject({ deny: expect.stringContaining('github.com/org/.github') });
      });

      test('a bare number names only this repository', async () => {
        const w = world('release', { mergeTarget: pull(53, 'CLEAN', 'oakoss/linesmith') });
        const r = await judge([there(53, 'oakoss/linesmith')], w, yesTo('Merge #53?'));
        expect(r).toMatchObject({
          deny: expect.stringContaining('{"step":"merge","pulls":["oakoss/linesmith#53"]}'),
        });
      });

      test.each([
        ['another repository', pull(53, 'CLEAN', 'oakoss/other')],
        ['another owner', pull(53, 'CLEAN', 'evil/linesmith')],
        ['another number', pull(54, 'CLEAN', 'oakoss/linesmith')],
      ])('refuses %s', async (_, target) => {
        const w = world('release', { mergeTarget: target });
        const r = await judge(
          [there(53, 'oakoss/linesmith')],
          w,
          yesTo('Merge oakoss/linesmith#53?'),
        );
        expect(r).toMatchObject({ deny: expect.stringContaining('nothing ran') });
      });

      test('covers this repository named with its owner', async () => {
        const w = world('release', { mergeTarget: pull(1, 'CLEAN') });
        expect(await judge([merge(false)], w, yesTo('Merge o/r#1?'))).toEqual({ ran: [] });
      });

      test('merges one its URL selects', async () => {
        const w = linesmith();
        const action: GhAction = {
          kind: 'merge',
          admin: false,
          auto: false,
          lookup: ['https://github.com/oakoss/linesmith/pull/53'],
        };
        expect(await judge([action], w, yesTo('Merge oakoss/linesmith#53?'))).toEqual({ ran: [] });
      });

      test('refuses one on another host', async () => {
        const w = world('release', {
          mergeTarget: { out: 'https://ghe.example/oakoss/linesmith/pull/53 OPEN CLEAN\n' },
        });
        const r = await judge(
          [there(53, 'oakoss/linesmith')],
          w,
          yesTo('Merge oakoss/linesmith#53?'),
        );
        expect(r).toMatchObject({ deny: expect.stringContaining('on another host') });
      });
    });

    test.each([
      ['unnamed', 'Name it by number.'],
      ['beside', 'Run the merge as its own command.'],
      ['elsewhere', 'write it out as `--repo <owner>/<name>`'],
    ] as const)(
      'refuses a merge now whose pull request the gate cannot tell (%s), naming the fix',
      async (cannot, remedy) => {
        const action: GhAction = { kind: 'merge', admin: false, auto: false, lookup: { cannot } };
        const w = world('release', { mergeTarget: pull(1, 'CLEAN') });
        const r = await judge([action], w, yesTo('Merge #46?'));
        expect(r).toMatchObject({
          deny: expect.stringContaining('cannot tell whether this is it'),
        });
        expect(r).toMatchObject({ deny: expect.stringContaining(remedy) });
      },
    );

    test('an --auto merge without one asks as any merge does, naming its pull request', async () => {
      const r = await judge([merge(true)], world('merge'));
      expect(r).toMatchObject({
        deny: expect.stringContaining('{"step":"merge","pulls":["1"]}'),
      });
    });
  });

  test('--admin is never let through', async () => {
    const r = await judge(
      [{ kind: 'merge', admin: true, auto: false, lookup: ['1'] }],
      world('release'),
    );
    expect(r).toMatchObject({ deny: expect.stringContaining('past branch protection') });
  });
});

test('one write that may not run refuses the whole call', async () => {
  const r = await judge([{ kind: 'pr' }, { kind: 'comment' }], world('open PR'));
  expect(r).toMatchObject({ deny: expect.stringContaining('a pull request') });
  const late = await judge([{ kind: 'pr' }, { kind: 'release', tag: 'v1' }], world('release'));
  expect(late).toMatchObject({ deny: expect.stringContaining('a release') });
});

const stack = (step: 'push' | 'sync' | 'submit' | 'link'): GhAction => ({
  kind: 'stack',
  step,
  where: { remote: null },
});

const link = (
  where: { remote: string | null } | { unread: string },
  ...branches: string[]
): GhAction => ({ kind: 'stack', step: 'link', where, branches });

describe('gh stack', () => {
  test('sync is refused: its rebased trees do not exist when it is judged', async () => {
    for (const g of [grant({ push: 'lease', pr: true }), grant()]) {
      expect(await judge([stack('sync')], world('release'), g)).toMatchObject({
        deny: expect.stringContaining(
          'Run `gh stack rebase`, review the result, then `gh stack push`',
        ),
      });
    }
  });

  test('with the Review gate off, a sync is judged as a leased push', async () => {
    const w = world('push', {}, undefined, undefined, { ok: true });
    w.lookups.reviewOn = false;
    expect(await judge([stack('sync')], w, grant({ push: 'lease' }))).toEqual({ ran: [] });
  });

  test('a stack push of content no reviewer saw is refused, naming it', async () => {
    const w = world('push', {}, undefined, undefined, { ok: true });
    w.lookups.stackUnreviewed = () =>
      Promise.resolve({
        deny: 'it publishes content no reviewer saw (b: never reviewed: x.ts), so nothing ran.',
      });
    expect(await judge([stack('push')], w, grant({ push: 'lease' }))).toMatchObject({
      deny: expect.stringContaining('`gh stack push`: it publishes content no reviewer saw'),
    });
  });

  test('content no reviewer saw is refused before any question, for submit and link', async () => {
    const unseen = {
      deny: 'it publishes content no reviewer saw (b: never reviewed: x.ts), so nothing ran.',
    };
    const w = world('push');
    w.lookups.stackUnreviewed = () => Promise.resolve(unseen);
    w.lookups.branchesUnreviewed = () => Promise.resolve(unseen);
    expect(await judge([stack('submit')], w, grant())).toMatchObject({
      deny: expect.stringContaining('`gh stack submit`: it publishes content no reviewer saw'),
    });
    expect(await judge([link({ remote: null }, 'main')], w, grant())).toMatchObject({
      deny: expect.stringContaining('`gh stack link`: it publishes content no reviewer saw'),
    });
  });

  test("a stack push's size note reaches the agent", async () => {
    const w = world('push', {}, undefined, undefined, { ok: true });
    w.lookups.stackUnreviewed = () => Promise.resolve({ note: 'publishes 31 changed files' });
    expect(await judge([stack('push')], w, grant({ push: 'lease' }))).toMatchObject({
      notes: expect.arrayContaining(['publishes 31 changed files']),
    });
  });

  test('link checks the branches it pushes, measured from the default branch', async () => {
    const w = world('push');
    const asked = grant({ push: 'push', pr: true });
    expect(await judge([link({ remote: null }, 'feat/a')], w, asked)).toEqual({ ran: [] });
    expect(w.calls).toContain('branchesUnreviewed - feat/a main');
    w.lookups.branchesUnreviewed = () =>
      Promise.resolve({
        deny: 'it publishes content no reviewer saw (feat/a: never reviewed: x.ts), so nothing ran.',
      });
    expect(await judge([link({ remote: null }, 'feat/a')], w, asked)).toMatchObject({
      deny: expect.stringContaining('`gh stack link`: it publishes content no reviewer saw'),
    });
  });

  test.each(['push', 'submit'] as const)(
    '%s leases every branch, so a plain push grant or the ladder does not cover it',
    async (step) => {
      for (const g of [grant({ push: 'push', pr: true }), grant()]) {
        const r = await judge([stack(step)], world('release'), g);
        expect(r).toMatchObject({
          deny: expect.stringContaining('with --force-with-lease'),
        });
      }
      expect(await judge([stack(step)], world('push'), grant({ push: 'lease', pr: true }))).toEqual(
        { ran: [] },
      );
    },
  );

  test.each(['push', 'submit'] as const)(
    '%s runs on a push request when its lease can only overwrite what this agent pushed',
    async (step) => {
      const w = world('push', {}, undefined, undefined, { ok: true });
      expect(await judge([stack(step)], w, grant({ push: 'push', pr: true }))).toEqual({ ran: [] });
      expect(w.calls).toContain(`stackLease ${step} -`);
      const free = world('release', {}, undefined, undefined, { ok: true });
      expect(await judge([stack(step)], free, grant({ pr: true }))).toEqual({
        ran: [{ step: 'push', ladder: { stopBefore: 'release', source: 'local' } }],
      });
    },
  );

  test('a push request does not cover a lease that could overwrite another push', async () => {
    const w = world('push', {}, undefined, undefined, {
      asks: '`origin/b` is at 1234567, which the gate never saw this agent push',
    });
    expect(await judge([stack('push')], w, grant({ push: 'push' }))).toMatchObject({
      deny: expect.stringContaining(
        'only while each branch is where this agent last pushed it, and `origin/b` is at 1234567',
      ),
    });
  });

  test('a lease no request can bound names what to run instead of the question', async () => {
    const remedy = 'Check out a layer of the stack, then run it again.';
    const w = world('push', {}, undefined, undefined, {
      asks: '`main` is in more than one stack',
      remedy,
    });
    const r = await judge([stack('push')], w, grant({ push: 'push' }));
    expect(r).toMatchObject({
      deny: expect.stringContaining(`in more than one stack, so nothing ran. ${remedy}`),
    });
    expect(r).toMatchObject({ deny: expect.not.stringContaining('If they want it') });
  });

  test('without a push request the boundary is not read', async () => {
    const w = world('push', {}, undefined, undefined, { ok: true });
    expect(await judge([stack('push')], w, grant())).toMatchObject({
      deny: expect.stringContaining('has not asked for a forced push'),
    });
    expect(w.calls.some((c) => c.startsWith('stackLease'))).toBe(false);
  });

  test('a stack push run elsewhere, or to a named remote, is read where it pushes', async () => {
    const w = world('push', {}, undefined, undefined, { ok: true });
    const elsewhere: GhAction = {
      kind: 'stack',
      step: 'push',
      where: { unread: 'it runs in another directory or repository, which the gate does not read' },
    };
    expect(await judge([elsewhere], w, grant({ push: 'push' }))).toMatchObject({
      deny: expect.stringContaining('another directory or repository'),
    });
    const named: GhAction = { kind: 'stack', step: 'push', where: { remote: 'fork' } };
    expect(await judge([named], w, grant({ push: 'push' }))).toEqual({ ran: [] });
    expect(w.calls).toContain('stackLease push fork');
    expect(w.calls).toContain('stackUnreviewed fork');
  });

  test('submit asks for its pull requests alone only where its push runs on the setting', async () => {
    const both = expect.stringContaining('also pushes every active branch');
    const prOnly = expect.not.stringContaining('also pushes every active branch');
    // No setting lets the push run: one question for both, whatever its lease.
    expect(await judge([stack('submit')], world('push'), grant())).toMatchObject({ deny: both });
    const leased = world('push', {}, undefined, undefined, { ok: true });
    expect(await judge([stack('submit')], leased, grant())).toMatchObject({ deny: both });
    // Even with the lease asked in this message, which the answer will not carry.
    expect(await judge([stack('submit')], world('push'), grant({ push: 'lease' }))).toMatchObject({
      deny: both,
    });
    // The setting lets it run and its lease is bound: the pull requests alone.
    const bound = world('open PR', {}, undefined, undefined, { ok: true });
    expect(await judge([stack('submit')], bound, grant())).toMatchObject({ deny: prOnly });
    // The setting lets it run, but the lease could overwrite another push.
    const unbound = world('open PR', {}, undefined, undefined, { asks: 'a branch moved' });
    expect(await judge([stack('submit')], unbound, grant())).toMatchObject({ deny: both });
    // A link pushes plainly and is never asked a lease.
    expect(await judge([link({ remote: null })], world('push'), grant())).toMatchObject({
      deny: prOnly,
    });
  });

  test('a pull request submit opens unasked is noted as run by the setting', async () => {
    expect(await judge([stack('submit')], world('release'), grant({ push: 'lease' }))).toEqual({
      ran: [{ step: 'pr', ladder: { stopBefore: 'release', source: 'local' } }],
    });
  });

  test('submit and link open pull requests too', async () => {
    for (const step of ['submit', 'link'] as const) {
      const r = await judge([stack(step)], world('open PR'), grant({ push: 'lease' }));
      expect(r).toMatchObject({
        deny: expect.stringContaining('has not asked for a pull request'),
      });
    }
  });

  test('link pushes plainly, as a push the ladder lets through', async () => {
    expect(await judge([stack('link')], world('release'))).toEqual({
      ran: [
        { step: 'pr', ladder: { stopBefore: 'release', source: 'local' } },
        { step: 'push', ladder: { stopBefore: 'release', source: 'local' } },
      ],
    });
    expect(await judge([stack('link')], world('push'), grant({ pr: true }))).toMatchObject({
      deny: expect.any(String),
    });
  });

  test('link pushing the default branch needs the request to name it', async () => {
    const asked = grant({ push: 'push', pr: true });
    const r = await judge([link({ remote: null }, 'main', 'feat/a')], world('push'), asked);
    expect(r).toMatchObject({ deny: expect.stringContaining('`main`, the default branch') });
    expect(r).toMatchObject({
      deny: expect.stringContaining('The gate never does that for the user.'),
    });
    expect(r).not.toMatchObject({ deny: expect.stringContaining('act_on') });
    expect(r).not.toMatchObject({ deny: expect.stringContaining('a yes to a question') });
    const ladder = await judge([link({ remote: null }, 'main')], world('release'));
    expect(ladder).toMatchObject({ deny: expect.stringContaining('the default branch') });
    const named = grant({ push: 'push', pr: true, pushNamed: ['main'] });
    expect(await judge([link({ remote: null }, 'main')], world('push'), named)).toEqual({
      ran: [],
    });
    expect(await judge([link({ remote: null }, 'feat/a')], world('push'), asked)).toEqual({
      ran: [],
    });
  });

  test('link checks the default branch it looks up, not main', async () => {
    const asked = grant({ push: 'push', pr: true });
    const w = world('push', { defaultBranch: { out: 'develop' } });
    expect(await judge([link({ remote: null }, 'develop')], w, asked)).toMatchObject({
      deny: expect.stringContaining('`develop`, the default branch'),
    });
    expect(await judge([link({ remote: null }, 'main')], w, asked)).toEqual({ ran: [] });
  });

  test('link to a named remote does not read its default branch', async () => {
    const w = world('release');
    const r = await judge([link({ remote: 'fork' }, 'feat/a')], w);
    expect(r).toMatchObject({ deny: expect.stringContaining('`fork`, whose default branch') });
    expect(w.calls).not.toContain('defaultBranch -');
    const asked = grant({ push: 'push', pr: true });
    expect(await judge([link({ remote: 'fork' }, 'feat/a')], w, asked)).toMatchObject({
      ran: [],
      notes: [expect.stringContaining('`fork`')],
    });
  });

  test('link the setting lets through asks when the default branch is unreadable', async () => {
    const w = world('release', { defaultBranch: { asks: 'gh failed' } });
    expect(await judge([link({ remote: null }, 'feat/a')], w)).toMatchObject({
      deny: expect.stringContaining('the default branch could not be read (gh failed)'),
    });
  });

  test('link with an unreadable default branch runs with a note, unless it pushes main', async () => {
    const asked = grant({ push: 'push', pr: true });
    const w = world('push', { defaultBranch: { asks: 'gh failed' } });
    const r = await judge([link({ remote: null }, 'feat/a')], w, asked);
    expect(r).toMatchObject({ ran: [], notes: [expect.stringContaining('gh failed')] });
    expect(await judge([link({ remote: null }, 'main')], w, asked)).toMatchObject({
      deny: expect.stringContaining('the default branch'),
    });
  });

  test('link where the gate cannot tell which repository it pushes to asks', async () => {
    const asked = grant({ push: 'push', pr: true });
    const r = await judge(
      [link({ unread: 'it runs beside other commands' }, 'feat/a')],
      world('push'),
      asked,
    );
    expect(r).toMatchObject({ deny: expect.stringContaining('Run it on its own') });
  });
});

const layer = (number: number, merged = false) => ({
  number,
  merged_at: merged ? '2026-10-18T15:02:11Z' : null,
});
const STACK4 = { number: 4, pull_requests: [layer(1, true), layer(2), layer(3)] };
const STACKS: StackLookup = (n) =>
  n === 4
    ? { by: 'stack', out: JSON.stringify(STACK4) }
    : { by: 'pr', out: JSON.stringify([1, 2, 3].includes(n) ? [STACK4] : []) };
// A request naming gh-stack merges: "merge the stack", "merge up to #3".
const stackAsked = (...stack: string[]) => grant({ mergeStack: stack });
const plain = (lookup: string[]): GhAction => ({
  kind: 'merge',
  admin: false,
  auto: false,
  lookup,
});
const m = (target: number | null): GhAction => ({
  kind: 'stack-merge',
  target: target ?? { cannot: 'unnamed' },
});

describe('gh stack merge', () => {
  test('a merge of one layer is judged as that pull request', async () => {
    const w = world('push', {}, undefined, STACKS);
    expect(await judge([m(2)], w, grant({ merge: true }))).toEqual({ ran: [] });
    // An unnamed merge of a layer nothing pointed at asks, as `gh pr merge 2` does.
    const away = world('push', { branch: { out: 'main' } }, undefined, STACKS);
    expect(await judge([m(2)], away, grant({ merge: true }))).toMatchObject({
      deny: expect.stringContaining("#2 is neither this branch's nor the version pull request"),
    });
    // Named, it is looked up and bound by number, as `gh pr merge 2` is.
    expect(await judge([m(2)], w, grant({ merge: true, mergeNamed: ['2'] }))).toEqual({
      ran: [],
    });
    expect(w.calls).toContain('mergeTarget 2');
  });

  test.each(['Merge o/r#2 and o/r#3?', 'Merge up to o/r#3?'])(
    'a yes to %j names layers in this repository',
    async (question) => {
      const w = world('push', {}, undefined, STACKS);
      expect(await judge([m(3)], w, yesTo(question))).toEqual({ ran: [] });
    },
  );

  test.each(['Merge x/y#2 and x/y#3?', 'Merge up to x/y#3?'])(
    "a grant for %j names no layer of this repository's stack",
    async (question) => {
      const w = world('push', {}, undefined, STACKS);
      expect(await judge([m(3)], w, yesTo(question))).toMatchObject({
        deny: expect.stringContaining('nothing ran'),
      });
    },
  );

  test('a merge of several layers needs every one named', async () => {
    const r = await judge([m(3)], world('push', {}, undefined, STACKS), grant({ merge: true }));
    expect(r).toMatchObject({ deny: expect.stringContaining('merges #2, #3 together') });
    expect(
      await judge(
        [m(3)],
        world('push', {}, undefined, STACKS),
        grant({ merge: true, mergeNamed: ['2', '3'] }),
      ),
    ).toEqual({ ran: [] });
    expect(
      await judge(
        [m(4)],
        world('push', {}, undefined, STACKS),
        grant({ merge: true, mergeNamed: ['3'] }),
      ),
    ).toMatchObject({ deny: expect.stringContaining('merges #2, #3 together') });
  });

  test('a setting that merges unasked covers several layers', async () => {
    const r = await judge([m(4)], world('release', {}, undefined, STACKS));
    expect(r).toMatchObject({ ran: [{ step: 'merge' }, { step: 'merge' }] });
  });

  test('a request to merge the stack, or up to a layer, names each layer it merges', async () => {
    // Stack #4 holds #2 and #3, unmerged.
    for (const [action, stack] of [
      [m(4), 'stack'],
      [m(3), 'stack'],
      [m(4), 'stack:4'],
      [m(3), 'upto:3'],
      [m(4), 'upto:3'],
      [m(2), 'upto:2'],
    ] as const) {
      const w = world('push', {}, undefined, STACKS);
      expect(await judge([action], w, stackAsked(stack))).toEqual({ ran: [] });
    }
    for (const [action, stack] of [
      [m(3), 'stack:4'],
      // #3 is a pull request in stack #4, not a stack.
      [m(3), 'stack:3'],
      [m(3), 'upto:2'],
      [m(4), 'upto:2'],
    ] as const) {
      const r = await judge([action], world('push', {}, undefined, STACKS), stackAsked(stack));
      expect(r).toMatchObject({ deny: expect.stringContaining('merges #2, #3 together') });
    }
  });

  test('a stack request covers no other merge, before it or after it', async () => {
    const w = world('push', {}, undefined, STACKS);
    // #2 is one of the stack's layers, so a grant leaking from them would cover it.
    for (const lookup of [['5'], ['2'], []]) {
      for (const actions of [[plain(lookup)], [m(4), plain(lookup)], [plain(lookup), m(4)]]) {
        expect(await judge(actions, w, grant({ mergeStack: ['stack'] }))).toMatchObject({
          deny: expect.any(String),
        });
      }
    }
  });

  test('a layer that is the version pull request is judged as a release', async () => {
    const r = await judge(
      [m(4)],
      world('release', { pullRequest: { out: VERSION_PR } }, undefined, STACKS),
    );
    expect(r).toMatchObject({ deny: expect.stringContaining('release') });
  });

  test.each([
    [m(null), 'the current branch’s stack'],
    [m(9), '#9 is neither a stack nor a pull request in one'],
    [m(1), '#1 has already merged'],
    [{ kind: 'stack-merge', target: { cannot: 'beside' } } as const, 'Run the merge as its own'],
    [{ kind: 'stack-merge', target: { cannot: 'elsewhere' } } as const, '`GH_REPO=`'],
  ])('%j asks: %s', async (action, why) => {
    const w = world('release', {}, undefined, STACKS);
    const r = await judge([action], w, grant({ merge: true }));
    expect(r).toMatchObject({ deny: expect.stringContaining(why) });
  });

  test('a stack GitHub cannot read asks, and a slow one is tried again', async () => {
    const failed = world('release', {}, undefined, () => ({
      asks: 'looking up stack #4 failed (x)',
    }));
    expect(await judge([m(4)], failed, grant({ merge: true }))).toMatchObject({
      deny: expect.stringContaining('failed (x), so nothing ran. Give the user the command'),
    });
    const slow = world('release', {}, undefined, () => ({ asks: 'timed out', slow: true }));
    expect(await judge([m(4)], slow, grant({ merge: true }))).toMatchObject({
      deny: expect.stringContaining(
        "to run themselves. If you hand it over, tell the user it may merge oakum's version pull request, which releases. The command:",
      ),
    });
  });
});

function merged(stop: StopBefore) {
  return { ran: [{ step: 'merge', ladder: { stopBefore: stop, source: 'local' } }] };
}
