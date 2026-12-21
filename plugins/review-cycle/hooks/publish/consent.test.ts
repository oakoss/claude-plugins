import { describe, expect, test } from 'claude-code/testing';

import {
  ASK,
  asked,
  bash,
  contextOf,
  denied,
  endTurn,
  fakeStore,
  fakeWorld,
  github,
  keptRecord,
  pushing,
  queue,
  ran,
  reloadInto,
  remoteSide,
  say,
  statusOf,
  stops,
  type World,
} from '../fixtures';

const tagLine = (v: string) => `*\trefs/tags/${v}:refs/tags/${v}\t[new tag]`;

describe('consent through the session', () => {
  test('stop before merge allows the topic push and PR but waits for the user to merge', async ($, on) => {
    const remote = remoteSide();
    const pr = github('fix/x');
    fakeWorld(on, pushing({ settings: { local: stops('merge') }, git: (a) => remote(a) ?? pr(a) }));
    expect(await pushRan($)).toBe(true);
    expect(ran(await bash($, 'gh pr create --fill'))).toBe(true);
    expect(denied(await bash($, 'gh pr merge 5 --squash'), 'merge')).toBe(true);
    await grant($, { step: 'merge', pulls: ['5'] }, 'merge #5');
    expect(ran(await bash($, 'gh pr merge 5 --squash'))).toBe(true);
  });
  test('a push the user asked for, granted with act_on, runs without a dialog', async ($, on) => {
    const w = fakeWorld(on);
    await asked($, ASK.push);
    expect(ran(await bash($, 'git push'))).toBe(true);
    expect(w.asked).toBeUndefined();
  });
});

describe('the question dialog', () => {
  test(
    "another plugin's dialog grants nothing",
    {
      plugins: [
        {
          name: 'other',
          register(on) {
            on('prompt.submit', async ($, e, next) => {
              await $.ui.ask('Which phrase should the docs quote?', ['Push changes', 'Other']);
              return next(e);
            });
          },
        },
      ],
    },
    async ($, on) => {
      fakeWorld(on, { dialog: { 'Which phrase should the docs quote?': 'Push changes' } });
      await say($, 'raise the dialog');
      expect(denied(await bash($, 'git push'), 'has not asked for a push')).toBe(true);
    },
  );
  test("the agent's own dialog grants nothing", async ($, on) => {
    const w = fakeWorld(on, {
      dialog: (q) => (q.question === 'Push the branch?' ? 'Push' : undefined),
    });
    await ($ as any).tool.call({
      tool: 'AskUserQuestion',
      questions: [{ question: 'Push the branch?', options: [{ label: 'Push' }] }],
    });
    expect(denied(await bash($, 'git push'), 'has not asked for a push')).toBe(true);
    expect(w.asked).toHaveLength(1);
  });
});

const pushRan = async ($: any) => ran(await bash($, 'git push origin fix/x'));

// The typed slash command, as prompt.submit carries it.
async function doEpic($: any, args = 'cpl-czgp', kind = 'composer', turnId?: string) {
  await $.prompt.submit({
    text: `/pr-kit:do-epic ${args}`,
    origin: { kind },
    wait: false,
    command: { name: 'pr-kit:do-epic', args },
    ...(turnId === undefined ? {} : { turnId }),
  });
}

describe('an epic mandate', () => {
  test('the typed /pr-kit:do-epic lets pushes and pull requests run, never a merge', async ($, on) => {
    fakeWorld(on, pushing({ git: remoteSide({}) }));
    await doEpic($);
    expect(await pushRan($)).toBe(true);
    expect(ran(await bash($, 'gh pr create --fill'))).toBe(true);
    expect(denied(await bash($, 'gh pr merge 5 --squash'), 'merge')).toBe(true);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.stopBefore).toMatchObject({ stopBefore: 'merge', source: 'mandate' });
    expect(status.stopBefore.mandate).toEqual({ epic: 'cpl-czgp' });
  });
  test("the session's end ends it", async ($, on) => {
    fakeWorld(on, pushing({ git: remoteSide({}) }));
    on('session.end', () => ({ sessionId: 's' }));
    await doEpic($);
    await $.session.end({ reason: 'clear', sessionId: 's', resume: { id: 's' } });
    await say($, 'start on the parser');
    expect(await pushRan($)).toBe(false);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.stopBefore.mandate).toBeNull();
  });
  test("the session's end right after a reload ends it", async ($, on) => {
    fakeWorld(on, pushing({ git: remoteSide({}) }));
    on('session.end', () => ({ sessionId: 's' }));
    reloadInto(
      on,
      keptRecord({ mandate: { epic: 'cpl-czgp' }, lastAnswer: 'Want me to push it?' }),
    );
    await $.session.end({ reason: 'clear', sessionId: 's', resume: { id: 's' } });
    await say($, 'yes');
    expect(await pushRan($)).toBe(false);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.stopBefore.mandate).toBeNull();
  });
  test('the same words typed as prose start nothing', async ($, on) => {
    fakeWorld(on, pushing({ git: remoteSide({}) }));
    for (const text of ['do epic cpl-czgp', '/pr-kit:do-epic cpl-czgp']) {
      await say($, text);
      expect(await pushRan($)).toBe(false);
    }
  });
  test('a message queued into the running turn leaves it running', async ($, on) => {
    fakeWorld(on, pushing({ git: remoteSide({}) }));
    await doEpic($);
    await queue($, "hold off, don't push yet");
    expect(await pushRan($)).toBe(true);
  });
  test('the next message that starts a turn ends it', async ($, on) => {
    fakeWorld(on, pushing({ git: remoteSide({}) }));
    await doEpic($);
    await say($, 'how is the parser coming along?');
    expect(await pushRan($)).toBe(false);
  });
  test('an id that is not an epic id starts none, and the agent is told', async ($, on) => {
    const w = fakeWorld(on, pushing({ git: remoteSide({}) }));
    await doEpic($, 'the parser');
    expect(await pushRan($)).toBe(false);
    expect((w.contexts ?? []).join('\n')).toContain('"the parser", which is not an epic id');
    w.contexts = [];
    await doEpic($);
    expect(w.contexts.join('\n')).not.toContain('not an epic id');
  });
  test(
    "the Agent SDK starts one, and the turn's line says why a step ran",
    { options: { unaskedNotice: true } },
    async ($, on) => {
      fakeStore(on);
      const w = fakeWorld(on, pushing({ git: remoteSide({}) }));
      await doEpic($, 'cpl-czgp as drafts', 'sdk');
      const r = await bash($, 'git push origin fix/x');
      expect(ran(r)).toBe(true);
      expect(contextOf(r).join('\n')).not.toContain('without asking');
      await endTurn($);
      expect((w.logs ?? []).join('\n')).toContain('raised by the user\'s typed "/pr-kit:do-epic"');
    },
  );
  test('a step it lets run is journaled with the mandate as its source', async ($, on) => {
    fakeStore(on);
    fakeWorld(on, pushing({ git: remoteSide({}) }));
    await doEpic($);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status', rollup: true }));
    expect(status.unasked).toEqual([
      expect.objectContaining({ step: 'push', setting: 'merge', source: 'mandate' }),
    ]);
  });
  test('a prompt no person typed neither starts nor ends it', async ($, on) => {
    fakeWorld(on, pushing({ git: remoteSide({}) }));
    await doEpic($, 'cpl-czgp', 'task-notification');
    expect(await pushRan($)).toBe(false);
    await doEpic($);
    await say($, 'hold off on pushing', 'task-notification');
    expect(await pushRan($)).toBe(true);
  });
  test('a push to the default branch still asks', async ($, on) => {
    const main = { 'origin main': [' \trefs/heads/main:refs/heads/main\tb65222b..9f4a349'] };
    fakeWorld(on, pushing({ git: remoteSide(main) }));
    await doEpic($);
    const r = await bash($, 'git push origin main');
    expect(denied(r, 'it pushes to `main`, the default branch. To push there')).toBe(true);
  });
  test('a setting that stops later stands', async ($, on) => {
    fakeWorld(on, pushing({ settings: { local: stops('release') }, git: remoteSide({}) }));
    await doEpic($);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.stopBefore).toMatchObject({ stopBefore: 'release', source: 'local' });
  });
});

// The user asks for a step in `quote`, and act_on grants it.
async function grant($: any, input: Record<string, unknown>, quote: string): Promise<void> {
  await say($, quote);
  const r = (await $.tool.call({ tool: 'mcp__review-cycle__act_on', ...input, quote })) as {
    result: string;
  };
  expect(r.result).toContain('granted by');
}

describe('the steps act_on grants', () => {
  test('a merge of one pull request merges it alone', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('merge') }, git: github('fix/x') });
    await grant($, { step: 'merge', pulls: ['3'] }, 'merge #3');
    expect(ran(await bash($, 'gh pr merge 4'))).toBe(false);
    expect(ran(await bash($, 'gh pr merge 3'))).toBe(true);
  });
  test('a release of a pull request lets the version pull request merge', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('release') }, git: github('oakum/version-packages') });
    await grant($, { step: 'release', pulls: ['130'] }, 'release #130');
    expect(ran(await bash($, 'gh pr merge 130'))).toBe(true);
  });
  test('a push and pull request lets both run', async ($, on) => {
    fakeWorld(on, pushing({}));
    await grant($, { step: 'push-pr', branch: 'fix/x' }, 'push fix/x and open a pull request');
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
    expect(ran(await bash($, 'gh pr create --fill'))).toBe(true);
  });
  test('a refused merge hands over its step, and a grant of it merges', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('merge') }, git: github('fix/x') });
    await say($, 'fix the parser');
    const r = await bash($, 'gh pr merge 3');
    expect(denied(r, 'end your reply on the question "Merge #3?"')).toBe(true);
    expect(denied(r, 'call mcp__review-cycle__act_on')).toBe(true);
    await grant($, { step: 'merge', pulls: ['3'] }, 'merge #3');
    expect(ran(await bash($, 'gh pr merge 3'))).toBe(true);
  });
  test('a merge and release merges the version pull request', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('merge') }, git: github('oakum/version-packages') });
    await grant($, { step: 'merge-release', pulls: ['130'] }, 'merge and release #130');
    expect(ran(await bash($, 'gh pr merge 130'))).toBe(true);
  });
  test('a release of a version releases it', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('release') }, git: github('fix/x') });
    await grant($, { step: 'release', version: 'v0.25.0' }, 'release v0.25.0');
    expect(ran(await bash($, 'gh release create v0.25.0'))).toBe(true);
  });
  // A release by hand, as on 2026-11-14: three tags at one commit, each pushed
  // and then released. git sends all three with a push of one (push.followTags).
  const VERSIONS = ['pr-kit@0.6.1', 'pr-watch@0.9.0', 'review-cycle@0.39.0'];
  const byHand = (): Partial<World> => {
    const pushes = remoteSide({
      'origin pr-kit@0.6.1': VERSIONS.map((v) => tagLine(v)),
      '--no-follow-tags origin pr-kit@0.6.1': [tagLine('pr-kit@0.6.1')],
    });
    const gh = github('main');
    return pushing({ settings: { local: stops('merge') }, git: (a) => pushes(a) ?? gh(a) });
  };
  const ALL = 'release pr-kit@0.6.1, pr-watch@0.9.0 and review-cycle@0.39.0';

  test('one grant naming the versions pushes each tag and creates each release', async ($, on) => {
    fakeWorld(on, byHand());
    await say($, 'ok, lets create them by hand');
    expect(denied(await bash($, 'git push origin pr-kit@0.6.1'), 'so nothing ran')).toBe(true);
    await grant($, { step: 'release', versions: VERSIONS }, ALL);
    expect(ran(await bash($, 'git push origin pr-kit@0.6.1'))).toBe(true);
    for (const v of VERSIONS) {
      expect(ran(await bash($, `gh release create ${v} --verify-tag`)), v).toBe(true);
    }
  });

  test('a grant of one version pushes that tag alone, and releases', async ($, on) => {
    fakeWorld(on, byHand());
    await grant($, { step: 'release', version: 'pr-kit@0.6.1' }, 'release pr-kit@0.6.1');
    const all = await bash($, 'git push origin pr-kit@0.6.1');
    expect(denied(all, 'run it as one command for each')).toBe(true);
    expect(ran(await bash($, 'git push --no-follow-tags origin pr-kit@0.6.1'))).toBe(true);
    expect(ran(await bash($, 'gh release create pr-kit@0.6.1'))).toBe(true);
  });

  test('a release naming versions refuses a release of any other, or of one the gate cannot name', async ($, on) => {
    fakeWorld(on, byHand());
    await grant($, { step: 'release', version: 'pr-kit@0.6.1' }, 'release pr-kit@0.6.1');
    const other = await bash($, 'gh release create pr-watch@0.9.0 --verify-tag');
    expect(
      denied(other, 'the user asked to release `pr-kit@0.6.1`, and this releases `pr-watch@0.9.0`'),
    ).toBe(true);
    expect(denied(other, '{"step":"release","versions":["pr-watch@0.9.0"]}')).toBe(true);
    expect(denied(await bash($, 'gh release create "$TAG"'), 'cannot name')).toBe(true);
    expect(
      denied(await bash($, 'gh api repos/{owner}/{repo}/releases -f tag_name=v9'), '`v9`'),
    ).toBe(true);
    // A publish names no version, and oakum's releases every pending one.
    expect(denied(await bash($, 'npm publish'), 'cannot name')).toBe(true);
    expect(denied(await bash($, 'pnpm exec oakum release'), 'cannot name')).toBe(true);
    // Any write to the release it names is that release, which spends the grant.
    expect(ran(await bash($, 'gh release edit pr-kit@0.6.1 --notes x'))).toBe(true);
    expect(ran(await bash($, 'gh release edit pr-kit@0.6.1 --notes y'))).toBe(false);
  });

  test('a release naming versions does not merge the version pull request', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('release') }, git: github('oakum/version-packages') });
    await grant($, { step: 'release', version: 'v0.25.0' }, 'release v0.25.0');
    const r = await bash($, 'gh pr merge 130');
    expect(denied(r, 'the user asked to release `v0.25.0`, and merging #130')).toBe(true);
    const byUrl = await bash($, 'gh pr merge https://github.com/o/r/pull/130');
    expect(denied(byUrl, 'the user asked to release `v0.25.0`, and merging #130')).toBe(true);
    const bare = await bash($, 'gh pr merge');
    expect(denied(bare, 'merging the version pull request releases')).toBe(true);
    await grant($, { step: 'release', pulls: ['130'] }, 'release #130');
    expect(ran(await bash($, 'gh pr merge 130'))).toBe(true);
  });

  test('a release that names no version covers one of any name, once', async ($, on) => {
    fakeWorld(on, byHand());
    await grant($, { step: 'release', pulls: ['343'] }, 'release #343');
    expect(ran(await bash($, 'gh release create pr-watch@0.9.0'))).toBe(true);
    expect(ran(await bash($, 'gh release create "$TAG"'))).toBe(false);
    await grant($, { step: 'release', pulls: ['344'] }, 'release #344');
    expect(ran(await bash($, 'gh release create "$TAG"'))).toBe(true);
  });

  test('a tag push nobody asked for hands over the tag push, and a grant of it runs it', async ($, on) => {
    fakeWorld(on, byHand());
    await say($, 'fix the parser');
    const command = 'git push --no-follow-tags origin pr-kit@0.6.1';
    const refused = await bash($, command);
    expect(denied(refused, '{"step":"push-tag","version":"pr-kit@0.6.1"}')).toBe(true);
    expect(denied(refused, 'in place of the example')).toBe(false);
    await grant($, { step: 'push-tag', version: 'pr-kit@0.6.1' }, 'push the pr-kit@0.6.1 tag');
    expect(ran(await bash($, command))).toBe(true);
    // The tag alone: its release is still to ask.
    expect(denied(await bash($, 'gh release create pr-kit@0.6.1'), 'so nothing ran')).toBe(true);
  });

  test('a push to the default branch nobody asked for hands over the step naming it', async ($, on) => {
    const git = remoteSide({
      'origin main': [' \trefs/heads/main:refs/heads/main\tb65222b..9f4a349'],
    });
    fakeWorld(on, pushing({ settings: { local: stops('merge') }, git }));
    await say($, 'fix the parser');
    const refused = await bash($, 'git push origin main');
    expect(denied(refused, '{"step":"push","branch":"main"}')).toBe(true);
    expect(denied(refused, 'in place of the example')).toBe(false);
    await asked($, 'Push to `main`?');
    expect(ran(await bash($, 'git push origin main'))).toBe(true);
  });

  test('a release of versions deletes no tag it named', async ($, on) => {
    const pushes = remoteSide({
      'origin --delete pr-kit@0.6.1': ['-\t:refs/tags/pr-kit@0.6.1\t[deleted]'],
    });
    const gh = github('main');
    fakeWorld(on, pushing({ settings: { local: stops('merge') }, git: (a) => pushes(a) ?? gh(a) }));
    await grant($, { step: 'release', versions: VERSIONS }, ALL);
    const tag = await bash($, 'git push origin --delete pr-kit@0.6.1');
    expect(denied(tag, 'it deletes the tag `pr-kit@0.6.1`')).toBe(true);
    const cleanup = await bash($, 'gh release delete pr-kit@0.6.1 --cleanup-tag --yes');
    expect(ran(cleanup)).toBe(false);
    expect(ran(await bash($, 'gh release delete pr-kit@0.6.1 --yes'))).toBe(true);
  });

  test('a bare force-push lets that push run', async ($, on) => {
    fakeWorld(on, pushing({}));
    const quote = 'force-push fix/x without a lease';
    await grant($, { step: 'force-push-bare', branch: 'fix/x' }, quote);
    expect(ran(await bash($, 'git push --force origin fix/x'))).toBe(true);
  });
  test('a stack push lets the stack push run', async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    await grant($, { step: 'stack-push' }, 'force-push the stack with a lease');
    expect(ran(await bash($, 'gh stack push'))).toBe(true);
  });
  test('a delete deletes that branch', async ($, on) => {
    fakeWorld(on, pushing({}));
    await grant($, { step: 'delete', branch: 'fix/x' }, 'delete fix/x from origin');
    expect(ran(await bash($, 'git push origin --delete fix/x'))).toBe(true);
  });
  test('a refused gh thread reply points at the reply tool', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('never stop') }, git: github('fix/x') });
    await say($, 'I updated the configs. You should be able to handle this on your own');
    // The command an agent ran in oakterm (#118) under push, reply and resolve.
    const r = await bash(
      $,
      "gh api graphql -f query='mutation($t:ID!,$b:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$t,body:$b}){comment{url}}}' -f t=PRRT_1 -f b=done",
    );
    expect(denied(r, 'mcp__review-cycle__reply tool instead')).toBe(true);
    expect(denied(r, 'mcp__review-cycle__act_on')).toBe(false);
  });
  test('a refused comment hands over its step, and a grant for its pull request posts', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('open PR') }, git: github('fix/x') });
    await say($, 'fix the parser');
    const r = await bash($, 'gh pr comment 109 --body done');
    expect(denied(r, '"step":"comment"')).toBe(true);
    await grant($, { step: 'comment', pulls: ['110'] }, 'comment on #110');
    expect(ran(await bash($, 'gh pr comment 109 --body done'))).toBe(false);
    await grant($, { step: 'comment', pulls: ['109'] }, 'comment on #109');
    expect(ran(await bash($, 'gh pr comment 109 --body done'))).toBe(true);
  });
  test('a step it cannot read says why', async ($, on) => {
    fakeWorld(on);
    await say($, 'merge #3');
    const r = (await $.tool.call({
      tool: 'mcp__review-cycle__act_on',
      step: 'merge',
      pulls: ['#3'],
      quote: 'merge #3',
    })) as { result: string };
    expect(r.result).toContain('nothing granted: pulls must be');
  });
});
