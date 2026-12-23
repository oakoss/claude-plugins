import { describe, expect, test } from 'claude-code/testing';

import {
  bash,
  contextOf,
  denied,
  endTurn,
  fakeStore,
  fakeWorld,
  github,
  keptRecord,
  notify,
  pushing,
  queue,
  ran,
  reloadInto,
  remoteSide,
  say,
  settle,
  startSession,
  statusOf,
  stops,
} from '../fixtures';

async function actOn($: any, input: Record<string, unknown>, extra = {}): Promise<string> {
  const r = await $.tool.call({ tool: 'mcp__review-cycle__act_on', ...input, ...extra });
  return (r as { result: string }).result;
}

async function misread($: any, input: Record<string, unknown> = {}): Promise<string> {
  const r = await $.tool.call({ tool: 'mcp__review-cycle__consent_misread', ...input });
  return (r as { result: string }).result;
}

const READY = 'pr-watch: o/r#446 is ready to merge and nothing is still running on it.';
const MERGE_446 = { step: 'merge', pulls: ['446'], quote: 'merge 446' };
const merging = () => ({ settings: { local: stops('merge') }, git: github('fix/x') });
const mergeRan = async ($: any) => ran(await bash($, 'gh pr merge 446'));
// GitHub answering for another repository's #446.
const elsewhere = (a: string) =>
  a.startsWith('gh pr view 446 --repo other/x')
    ? { stdout: 'https://github.com/other/x/pull/446 OPEN BLOCKED\n' }
    : null;
// The remote cannot be asked for its default branch.
const noRemoteHead = (a: string) =>
  a.startsWith('git ls-remote') ? { exitCode: 128, stderr: 'fatal: no remote\n' } : null;
// GitHub resolving a review of fix/x to #446.
const at446 = (a: string) =>
  a.startsWith('gh pr view fix/x') && a.includes('mergeStateStatus')
    ? { stdout: 'https://github.com/o/r/pull/446 OPEN BLOCKED\n' }
    : null;
// GitHub resolving the merge of fix/x to #377.
const at377 = (a: string) =>
  a.startsWith('gh pr view fix/x') && a.includes('mergeStateStatus')
    ? { stdout: 'https://github.com/o/r/pull/377 OPEN BLOCKED\n' }
    : null;
// The remote names fix/x its default branch, and no remote HEAD is kept here.
const headIsFix = (a: string) =>
  a.startsWith('git ls-remote --symref origin HEAD')
    ? { stdout: 'ref: refs/heads/fix/x\tHEAD\n' }
    : null;

describe('act_on', () => {
  test('a quote of the latest message grants its step, and says so on screen', async ($, on) => {
    const w = fakeWorld(on, merging());
    fakeStore(on);
    await say($, 'CI is green, merge 446');
    const r = await actOn($, MERGE_446);
    expect(r).toMatch(/^review-cycle: merge #446 granted by "merge 446"/);
    expect(w.grantLogs).toContain(r);
    expect(await mergeRan($)).toBe(true);
  });
  test('a refusal of a step the latest message asks for has act_on called now', async ($, on) => {
    fakeWorld(on, merging());
    await say($, 'merge 446');
    const r = await bash($, 'gh pr merge 446');
    expect(
      denied(
        r,
        'when the user\'s latest message already asks to merge #446, and no stop word in it (wait, not yet, hold, don\'t) is about this step, call mcp__review-cycle__act_on now with the words of theirs that ask for it as quote and {"step":"merge","pulls":["446"]}',
      ),
    ).toBe(true);
    expect(await actOn($, MERGE_446)).toContain('granted');
    expect(await mergeRan($)).toBe(true);
  });
  test('a comment grant is spent once its comment posts, and says it is a comment', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('push') }, git: github('fix/x') });
    await say($, 'comment on 447');
    const r = await actOn($, { step: 'comment', pulls: ['447'], quote: 'comment on 447' });
    expect(r).toMatch(/^review-cycle: comment on #447 granted by "comment on 447"/);
    expect(ran(await bash($, 'gh pr comment 447 --body "@pullfrog review"'))).toBe(true);
    const again = await bash($, 'gh pr comment 447 --body more');
    expect(denied(again, 'the user has not asked for a comment on GitHub')).toBe(true);
  });
  test('a question about a step grants nothing; a request put as one does', async ($, on) => {
    fakeWorld(on, merging());
    for (const question of [
      'ok, should we merge 446?',
      'could you read the logs\nshould we merge 446?',
    ]) {
      await say($, question);
      expect(await actOn($, MERGE_446)).toContain('that is a question, not a request');
      expect(await mergeRan($)).toBe(false);
    }
    await say($, 'Should we merge 446? Actually yes, merge 446.');
    expect(await actOn($, MERGE_446)).toContain('granted');
    expect(await mergeRan($)).toBe(true);
    await say($, 'can you merge 446?');
    expect(await actOn($, MERGE_446)).toContain('granted');
    expect(await mergeRan($)).toBe(true);
  });
  test('a refused merge in another repository hands over its pull request with it', async ($, on) => {
    fakeWorld(on, merging());
    await say($, 'fix the parser');
    const other = await bash($, 'gh pr merge 446 -R other/x');
    expect(denied(other, '{"step":"merge","pulls":["other/x#446"]}')).toBe(true);
    const here = await bash($, 'gh pr merge 446');
    expect(denied(here, '{"step":"merge","pulls":["446"]}')).toBe(true);
  });
  test("a push grant admits an update of its pull request's branch", async ($, on) => {
    fakeWorld(on, { settings: { local: stops('push') }, git: github('fix/x') });
    await say($, 'push fix/x');
    const quote = 'push fix/x';
    expect(await actOn($, { step: 'push', branch: 'fix/x', quote })).toContain('granted');
    expect(ran(await bash($, 'gh pr update-branch 7 -R o/r'))).toBe(true);
  });
  test('a merge of several merges each once', async ($, on) => {
    fakeWorld(on, merging());
    await say($, 'merge 377 and 378');
    await actOn($, { step: 'merge', pulls: ['377', '378'], quote: 'merge 377 and 378' });
    expect(ran(await bash($, 'gh pr merge 377'))).toBe(true);
    expect(ran(await bash($, 'gh pr merge 378'))).toBe(true);
    expect(ran(await bash($, 'gh pr merge 377'))).toBe(false);
  });
  test('an approval granted for one pull request neither covers nor is spent by another', async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    await say($, 'approve 446');
    await actOn($, { step: 'approve', pulls: ['446'], quote: 'approve 446' });
    expect(ran(await bash($, 'gh pr review 447 --approve'))).toBe(false);
    const viaMcp = {
      tool: 'mcp__github__pull_request_review_write',
      owner: 'o',
      repo: 'r',
      pullNumber: 447,
      event: 'APPROVE',
    };
    expect(ran(await $.tool.call(viaMcp as never))).toBe(false);
    expect(ran(await bash($, 'gh pr review 446 --approve'))).toBe(true);
  });
  test('an approval the setting let through spends no grant for another pull request', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('release') }, git: github('fix/x') });
    await say($, 'approve 446');
    await actOn($, { step: 'approve', pulls: ['446'], quote: 'approve 446' });
    expect(ran(await bash($, 'gh pr review 447 --approve'))).toBe(true);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.consent.standing).toEqual([expect.objectContaining({ step: 'approve' })]);
  });
  test('a merge named by its branch spends the pull request GitHub resolves it to', async ($, on) => {
    fakeWorld(on, { ...merging(), git: (a) => at377(a) ?? github('fix/x')(a) });
    await say($, 'merge 377 and 378');
    await actOn($, { step: 'merge', pulls: ['377', '378'], quote: 'merge 377 and 378' });
    expect(ran(await bash($, 'gh pr merge fix/x'))).toBe(true);
    expect(ran(await bash($, 'gh pr merge 377'))).toBe(false);
    expect(ran(await bash($, 'gh pr merge 378'))).toBe(true);
  });
  test('an approval named with this repository covers its pull request however it is named', async ($, on) => {
    fakeWorld(on, { git: github('fix/x') });
    const approve = { step: 'approve', pulls: ['o/r#446'], quote: 'approve o/r#446' };
    await say($, 'approve o/r#446');
    await actOn($, approve);
    expect(ran(await bash($, 'gh pr review 446 --approve --repo other/x'))).toBe(false);
    expect(ran(await bash($, 'gh pr review 446 --approve'))).toBe(true);
    await endTurn($);
    await say($, 'approve o/r#446 again');
    await actOn($, approve);
    expect(ran(await bash($, 'gh pr review 446 --approve --repo o/r'))).toBe(true);
    await endTurn($);
    await say($, 'and approve o/r#446 once more');
    await actOn($, approve);
    const rest = 'gh api repos/o/r/pulls/446/reviews -f event=APPROVE';
    expect(ran(await bash($, rest))).toBe(true);
  });
  test('an approval named by its branch is the pull request it resolves to', async ($, on) => {
    fakeWorld(on, { git: (a) => at446(a) ?? github('fix/x')(a) });
    await say($, 'approve 446');
    await actOn($, { step: 'approve', pulls: ['446'], quote: 'approve 446' });
    expect(ran(await bash($, 'gh pr review --approve'))).toBe(false);
    expect(ran(await bash($, 'gh pr review fix/x --approve'))).toBe(true);
    expect(ran(await bash($, 'gh pr review fix/x --approve'))).toBe(false);
  });
  test('"no need to" in the quote grants nothing, and holds what stands', async ($, on) => {
    fakeWorld(on, merging());
    await say($, 'no need to merge 446 anymore');
    expect(await actOn($, { ...MERGE_446, quote: 'no need to merge 446' })).toContain(
      'the quote holds',
    );
    await endTurn($);
    await say($, 'merge 446');
    await actOn($, MERGE_446);
    await endTurn($);
    await say($, 'actually no need to merge 446');
    expect(await mergeRan($)).toBe(false);
  });
  test('a negation just before the quote grants nothing', async ($, on) => {
    fakeWorld(on, merging());
    await say($, "don't merge 446");
    expect(await actOn($, MERGE_446)).toContain('comes just before the step');
    expect(await mergeRan($)).toBe(false);
  });
  test('a stop word outside the quote does not refuse it', async ($, on) => {
    fakeWorld(on, merging());
    await say($, 'lets merge 446 while we wait');
    expect(await actOn($, MERGE_446)).toContain('granted');
    expect(await mergeRan($)).toBe(true);
  });
  test('a quote naming another pull request does not take the question’s', async ($, on) => {
    fakeWorld(on, merging());
    await endTurn($, 'answer', 'CI is green.\n\nMerge #446?');
    await say($, 'merge 447');
    expect(await actOn($, { ...MERGE_446, quote: 'merge 447' })).toContain('nothing granted');
    expect(await mergeRan($)).toBe(false);
  });
  test('words about another pull request do not merge this one', async ($, on) => {
    fakeWorld(on, merging());
    for (const text of ['check 446 first', 'merge 447 and approve 446']) {
      await endTurn($, 'answer', 'CI is green.\n\nMerge #447?');
      await say($, text);
      expect(await actOn($, { ...MERGE_446, quote: text })).toContain('nothing granted');
      expect(await mergeRan($)).toBe(false);
    }
  });
  test('"merge it" merges the one pull request the last reply named', async ($, on) => {
    fakeWorld(on, merging());
    await endTurn($, 'answer', 'Opened https://github.com/o/r/pull/446.\n\nCI is running.');
    const text = "lets merge it once it's green";
    await say($, text);
    expect(await actOn($, { ...MERGE_446, pulls: ['447'], quote: text })).toContain(
      'nothing granted',
    );
    expect(await actOn($, { ...MERGE_446, quote: text })).toContain('merge #446 granted');
    expect(await mergeRan($)).toBe(true);
  });
  test('a newer message while it checks grants nothing', async ($, on) => {
    let newer: Promise<unknown> = Promise.resolve();
    let sent = false;
    fakeWorld(on, {
      ...merging(),
      git: (a) => {
        if (a.includes('refs/remotes/origin/HEAD') && !sent) {
          sent = true;
          newer = say($, 'actually, let me look first');
        }
        return github('fix/x')(a);
      },
    });
    await say($, 'merge 446');
    expect(await actOn($, MERGE_446)).toContain('a newer message from the user arrived');
    await newer;
    expect(await mergeRan($)).toBe(false);
  });
  test("another repository's pull request is not named by its number alone", async ($, on) => {
    fakeWorld(on, { ...merging(), git: (a) => elsewhere(a) ?? github('fix/x')(a) });
    await say($, 'merge 446');
    const other = { step: 'merge', pulls: ['other/x#446'], quote: 'merge 446' };
    expect(await actOn($, other)).toContain('nothing granted');
    await actOn($, MERGE_446);
    expect(ran(await bash($, 'gh pr merge 446 --repo other/x'))).toBe(false);
  });
  test("another repository's pull request is named by its number after a question about it", async ($, on) => {
    fakeWorld(on, { ...merging(), git: (a) => elsewhere(a) ?? github('fix/x')(a) });
    await endTurn($, 'answer', 'Merge other/x#446?');
    await say($, 'merge 446');
    const other = { step: 'merge', pulls: ['other/x#446'], quote: 'merge 446' };
    expect(await actOn($, other)).toContain('granted by "merge 446"');
  });
  test("this repository's pull request is named by its number after a question giving its URL", async ($, on) => {
    fakeWorld(on, merging());
    await endTurn($, 'answer', 'Merge [#446](https://github.com/o/r/pull/446)?');
    await say($, 'merge 446');
    expect(await actOn($, MERGE_446)).toContain('granted by "merge 446"');
    expect(await mergeRan($)).toBe(true);
  });
  test("a new question during a notice's turn replaces the previous merge target", async ($, on) => {
    fakeWorld(on, merging());
    await endTurn($, 'answer', 'Merge o/r#447?');
    await notify($, READY);
    await endTurn($, 'answer', 'Merge o/r#446?');
    await say($, 'yes');
    expect(await actOn($, { ...MERGE_446, pulls: ['447'], quote: 'yes' })).toContain(
      'nothing granted',
    );
    expect(await actOn($, { ...MERGE_446, quote: 'yes' })).toContain('granted by "yes"');
  });

  test("the user's earlier request merges once in a notice's turn", async ($, on) => {
    fakeWorld(on, merging());
    await say($, 'merge 446 when CI is green');
    await endTurn($, 'answer', 'CI is still running.');
    await notify($, READY);
    expect(await actOn($, { ...MERGE_446, pulls: ['447'] })).toContain('nothing granted');
    expect(await actOn($, MERGE_446)).toContain('granted by "merge 446"');
    expect(await mergeRan($)).toBe(true);
    await notify($, READY);
    expect(await actOn($, MERGE_446)).toContain('nothing granted');
    expect(await mergeRan($)).toBe(false);
  });

  test("a grant recorded when the user asked merges in a notice's turn", async ($, on) => {
    fakeWorld(on, merging());
    await say($, 'merge 446 when CI is green');
    expect(await actOn($, MERGE_446)).toContain('granted by "merge 446"');
    await endTurn($, 'answer', 'I will merge it once CI is green.');
    await say($, 'also look at the docs');
    await endTurn($, 'answer', 'The docs are fine.');
    await notify($, READY);
    expect(await mergeRan($)).toBe(true);
  });

  test('a stop before the notice leaves its turn nothing to merge on', async ($, on) => {
    fakeWorld(on, merging());
    await say($, 'merge 446 when CI is green');
    await actOn($, MERGE_446);
    await say($, 'stop, do not merge 446');
    await notify($, READY);
    expect(await actOn($, MERGE_446)).toContain('nothing granted');
    expect(await mergeRan($)).toBe(false);
  });

  test('a yes to one question does not merge the pull request a notice names', async ($, on) => {
    fakeWorld(on, merging());
    await endTurn($, 'answer', 'Merge o/r#447?');
    await say($, 'yes');
    await notify($, READY);
    expect(await actOn($, { ...MERGE_446, quote: 'yes' })).toContain('nothing granted');
    expect(await mergeRan($)).toBe(false);
  });

  for (const answer of [
    'Checks passed for o/r#446. [Logs](https://example.org/b?id=1)',
    'Merge o/r#446? CI is green.',
    'Checks passed.\nMerge o/r#446?\nSay so and I will.',
    'Say yes and I will merge o/r#446.',
    'Did the rerun fix it? Yes. o/r#446 is ready to merge.',
    'Merge o/r#446? o/r#445 is still waiting for review.',
    'Did the rerun fix it? Yes, all green.',
    'PR 446 checks passed.',
  ]) {
    test(`an answer to a notice that does not end on a question leaves a bare yes nothing to answer: ${JSON.stringify(answer)}`, async ($, on) => {
      fakeWorld(on, merging());
      await endTurn($, 'answer', 'Merge o/r#447?');
      await notify($, READY);
      await endTurn($, 'answer', answer);
      await say($, 'yes');
      for (const pull of ['445', '446', '447'])
        expect(await actOn($, { ...MERGE_446, pulls: [pull], quote: 'yes' })).toContain(
          'nothing granted',
        );
      expect(await mergeRan($)).toBe(false);
    });
  }

  test('a bare yes to a status line that names a pull request grants nothing', async ($, on) => {
    fakeWorld(on, merging());
    await endTurn($, 'answer', 'Did the rerun fix it? Yes. o/r#446 is green and ready to merge.');
    await say($, 'yes');
    expect(await actOn($, { ...MERGE_446, quote: 'yes' })).toContain('nothing granted');
    expect(await mergeRan($)).toBe(false);
  });

  test("a numbered reply after a notice's turn keeps the repository it named", async ($, on) => {
    fakeWorld(on, merging());
    await endTurn($, 'answer', 'Merge o/r#447?');
    await notify($, READY);
    await endTurn($, 'answer', 'Merge other/x#446? CI is green.');
    await say($, 'merge 446');
    expect(await actOn($, MERGE_446)).toContain('nothing granted');
    expect(await mergeRan($)).toBe(false);
  });

  test('after a status notice a bare yes answers nothing, and naming the pull request grants it', async ($, on) => {
    fakeWorld(on, merging());
    await endTurn($, 'answer', 'Merge o/r#447?');
    await notify($, READY);
    await endTurn($, 'answer', 'Status updated.');
    await say($, 'yes');
    expect(await actOn($, { ...MERGE_446, pulls: ['447'], quote: 'yes' })).toContain(
      'nothing granted',
    );
    await say($, 'merge 447');
    expect(await actOn($, { ...MERGE_446, pulls: ['447'], quote: 'merge 447' })).toContain(
      'granted by "merge 447"',
    );
  });

  test("a bare yes answers the main agent's question, not a subagent's", async ($, on) => {
    fakeWorld(on, merging());
    await endTurn($, 'answer', 'Merge o/r#446?');
    await $.turn.complete({
      answer: 'Merge o/r#447?',
      durationMs: 1,
      isAborted: false,
      turnId: 'sub',
      reason: 'answer',
      agentId: 'sub',
    });
    await say($, 'yes');
    expect(await actOn($, { ...MERGE_446, pulls: ['447'], quote: 'yes' })).toContain(
      'nothing granted',
    );
    expect(await actOn($, { ...MERGE_446, quote: 'yes' })).toContain('granted by "yes"');
  });

  test("a plugin's own words cannot grant a merge", async ($, on) => {
    fakeWorld(on, merging());
    for (const name of ['pr-watch', 'another-plugin']) {
      await endTurn($, 'answer', 'Merge o/r#446?');
      await notify($, 'yes, merge 446', name);
      expect(await actOn($, MERGE_446)).toContain('nothing granted');
      expect(await actOn($, { ...MERGE_446, quote: 'yes' })).toContain('nothing granted');
    }
    expect(await mergeRan($)).toBe(false);
  });

  test("a bare yes grants this repository's pull request by number after a question giving its full name", async ($, on) => {
    fakeWorld(on, merging());
    await endTurn($, 'answer', 'Merge o/r#446?');
    await say($, 'yes');
    expect(await actOn($, { ...MERGE_446, quote: 'yes' })).toContain('granted by "yes"');
    expect(await mergeRan($)).toBe(true);
  });
  test('the same quote and step grants once, and not again once it ran', async ($, on) => {
    fakeWorld(on, merging());
    await say($, 'merge 446');
    await actOn($, MERGE_446);
    expect(await actOn($, MERGE_446)).toContain('already granted');
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.consent.standing).toHaveLength(1);
    expect(await mergeRan($)).toBe(true);
    expect(await actOn($, MERGE_446)).toContain('takes a new message');
    expect(await mergeRan($)).toBe(false);
  });
  test('one message grants each pull request action it asks for', async ($, on) => {
    fakeWorld(on, merging());
    await say($, 'open a pull request and mark the pull request ready');
    const quote = 'open a pull request and mark the pull request ready';
    expect(await actOn($, { step: 'pr', quote })).toContain('granted by');
    expect(await actOn($, { step: 'pr', does: ['ready'], quote })).toContain('granted by');
    expect(await actOn($, { step: 'pr', does: ['ready', 'open'], quote })).toContain(
      'already granted',
    );
  });
  test('a pull request grant overlapping one already made names the rest to grant', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('open PR') }, git: github('fix/x') });
    const quote = 'open a pull request and mark the pull request ready';
    await say($, quote);
    const open = /\(([\w.]+)\)/.exec(await actOn($, { step: 'pr', quote }))?.[1];
    expect(await actOn($, { step: 'pr', does: ['open', 'ready'], quote })).toContain(
      `already granted: open as ${open}; nothing added. Grant the rest on its own (does: ["ready"])`,
    );
    const ready = /\(([\w.]+)\)/.exec(await actOn($, { step: 'pr', does: ['ready'], quote }))?.[1];
    expect(await actOn($, { step: 'pr', does: ['open', 'ready'], quote })).toContain(
      `already granted: open as ${open} and ready as ${ready}; nothing added.`,
    );
  });
  test('a push and pull request asked for together open one pull request, not two', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('commit') }, git: github('fix/x') });
    const quote = 'push fix/x and open a pull request';
    await say($, quote);
    await actOn($, { step: 'push-pr', branch: 'fix/x', quote });
    expect(await actOn($, { step: 'pr', quote })).toContain('nothing added');
    expect(ran(await bash($, 'gh pr create --fill'))).toBe(true);
    expect(await actOn($, { step: 'pr', quote })).toContain('takes a new message');
    expect(ran(await bash($, 'gh pr create --fill'))).toBe(false);
  });
  test('nor when the pull request is asked for first, and each branch still gets its own', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('commit') }, git: github('fix/x') });
    const quote = 'push fix/x and open a pull request';
    await say($, quote);
    await actOn($, { step: 'pr', quote });
    expect(ran(await bash($, 'gh pr create --fill'))).toBe(true);
    expect(await actOn($, { step: 'push-pr', branch: 'fix/x', quote })).toContain('use step push');
    expect(ran(await bash($, 'gh pr create --fill'))).toBe(false);
    const both = 'push fix/x and fix/y and open pull requests';
    await say($, both);
    for (const branch of ['fix/x', 'fix/y'])
      expect(await actOn($, { step: 'push-pr', branch, quote: both })).toContain('granted by');
  });
  for (const [title, git] of [
    ['', () => null],
    [' though no default branch is read', noRemoteHead],
  ] as const)
    test(`a push goes only to the remote the user named${title}`, async ($, on) => {
      const settings = { local: stops('commit') };
      fakeWorld(on, {
        settings,
        git: (a) =>
          a === 'git remote' ? { stdout: 'origin\nupstream\n' } : (git(a) ?? github('fix/x')(a)),
      });
      const quote = 'push fix/x to upstream';
      await say($, quote);
      const push = { step: 'push', branch: 'fix/x', quote };
      expect(await actOn($, push)).toContain('they named the remote upstream');
      expect(await actOn($, { ...push, remote: 'upstream' })).toContain('granted by');
    });
  test('remotes git cannot list refuse the push, saying so', async ($, on) => {
    fakeWorld(on, {
      settings: { local: stops('commit') },
      git: (a) => (a === 'git remote' ? { exitCode: 128 } : github('fix/x')(a)),
    });
    await say($, 'push fix/x');
    const push = { step: 'push', branch: 'fix/x', quote: 'push fix/x' };
    expect(await actOn($, push)).toContain('remotes could not be read');
  });
  test('one grant to open a pull request and mark it ready runs each once, in one command or two', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('open PR') }, git: github('fix/x') });
    const quote = 'open a pull request and mark the pull request ready';
    await say($, quote);
    await actOn($, { step: 'pr', does: ['open', 'ready'], quote });
    expect(ran(await bash($, 'gh pr create --fill'))).toBe(true);
    expect(ran(await bash($, 'gh pr create --fill'))).toBe(false);
    expect(await actOn($, { step: 'pr', quote })).toContain('takes a new message');
    expect(ran(await bash($, 'gh pr ready 5'))).toBe(true);
    expect(ran(await bash($, 'gh pr ready 5'))).toBe(false);
    await say($, quote);
    await actOn($, { step: 'pr', does: ['open', 'ready'], quote });
    expect(ran(await bash($, 'gh pr create --fill && gh pr ready 5'))).toBe(true);
    expect(ran(await bash($, 'gh pr create --fill'))).toBe(false);
  });
  test('pull request actions granted apart each run once', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('open PR') }, git: github('fix/x') });
    const quote = 'open a pull request and mark the pull request ready';
    await say($, quote);
    await actOn($, { step: 'pr', quote });
    await actOn($, { step: 'pr', does: ['ready'], quote });
    expect(ran(await bash($, 'gh pr create --fill'))).toBe(true);
    expect(ran(await bash($, 'gh pr create --fill'))).toBe(false);
    expect(ran(await bash($, 'gh pr ready 5'))).toBe(true);
    expect(ran(await bash($, 'gh pr ready 5'))).toBe(false);
  });
  test('a call naming an action that ran names its grant, though another still stands', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('open PR') }, git: github('fix/x') });
    const quote = 'open a pull request and mark the pull request ready';
    await say($, quote);
    await actOn($, { step: 'pr', quote });
    const ready = /\(([\w.]+)\)/.exec(await actOn($, { step: 'pr', does: ['ready'], quote }))?.[1];
    expect(ran(await bash($, 'gh pr ready 5'))).toBe(true);
    expect(await actOn($, { step: 'pr', does: ['open', 'ready'], quote })).toContain(
      `${ready} was granted on this message and has run`,
    );
  });
  test('a wider pull request grant does not renew an action that ran', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('open PR') }, git: github('fix/x') });
    const quote = 'open a pull request and mark the pull request ready';
    await say($, quote);
    await actOn($, { step: 'pr', quote });
    expect(ran(await bash($, 'gh pr create --fill'))).toBe(true);
    expect(await actOn($, { step: 'pr', does: ['open', 'ready'], quote })).toContain(
      'takes a new message',
    );
  });
  test('a step the setting let through still spends the grant for it', async ($, on) => {
    fakeWorld(on, { settings: { local: stops('release') }, git: github('fix/x') });
    await say($, 'merge 446');
    await actOn($, MERGE_446);
    expect(await mergeRan($)).toBe(true);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.consent.standing).toEqual([]);
  });
  test('the grant stands across later messages until its step runs', async ($, on) => {
    fakeWorld(on, merging());
    await say($, 'merge 446 once CI is green');
    await actOn($, MERGE_446);
    await endTurn($);
    await say($, 'how is CI doing?');
    expect(await mergeRan($)).toBe(true);
    expect(denied(await bash($, 'gh pr merge 446'), 'merge')).toBe(true);
  });
  test("a GitHub tool's merge spends it too", async ($, on) => {
    fakeWorld(on, merging());
    await say($, 'merge 446');
    await actOn($, MERGE_446);
    const merge = {
      tool: 'mcp__github__merge_pull_request',
      owner: 'o',
      repo: 'r',
      pullNumber: 446,
    };
    expect(ran(await $.tool.call(merge as never))).toBe(true);
    expect(ran(await $.tool.call(merge as never))).toBe(false);
  });
  test('a step that failed leaves its grant standing', async ($, on) => {
    const w = fakeWorld(on, { ...merging(), bashFails: true });
    await say($, 'merge 446');
    await actOn($, MERGE_446);
    expect(await bash($, 'gh pr merge 446')).toMatchObject({ isError: true });
    w.bashFails = false;
    expect(await mergeRan($)).toBe(true);
  });
  test('a merge granted for one pull request does not merge another', async ($, on) => {
    fakeWorld(on, merging());
    await say($, 'merge 446');
    await actOn($, MERGE_446);
    expect(ran(await bash($, 'gh pr merge 447'))).toBe(false);
    expect(await mergeRan($)).toBe(true);
  });
  test('a quote not in the latest message grants nothing', async ($, on) => {
    fakeWorld(on, merging());
    await say($, 'merge 446');
    await endTurn($);
    await say($, 'and fix the docs');
    expect(await actOn($, MERGE_446)).toContain('nothing granted');
    expect(await mergeRan($)).toBe(false);
  });
  test('a quote from a paste grants nothing', async ($, on) => {
    fakeWorld(on, merging());
    await say(
      $,
      'see this:\n<pasted_content id="0a1b">\nmerge 446\n</pasted_content id="0a1b">\nthoughts?',
    );
    expect(await actOn($, MERGE_446)).toContain('not in');
    expect(await mergeRan($)).toBe(false);
  });
  test('a subagent cannot grant', async ($, on) => {
    fakeWorld(on, merging());
    await say($, 'merge 446');
    expect(await actOn($, MERGE_446, { agentId: 'sub-1' })).toContain('subagents');
    expect(await mergeRan($)).toBe(false);
  });
  test('a release must be named, not only a merge', async ($, on) => {
    fakeWorld(on, merging());
    await say($, 'merge 130');
    const r = await actOn($, { step: 'release', pulls: ['130'], quote: 'merge 130' });
    expect(r).toContain('cannot be undone');
  });
});

describe('a granted push', () => {
  test('"push it" grants the push of the branch checked out, once', async ($, on) => {
    fakeWorld(on, pushing({ git: (a) => remoteSide()(a) ?? github('fix/x')(a) }));
    await say($, 'looks good, push it');
    expect(await actOn($, { step: 'push', branch: 'fix/x', quote: 'push it' })).toContain(
      'granted',
    );
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
    expect(denied(await bash($, 'git push origin fix/x'), 'has not asked for a push')).toBe(true);
  });
  test('"push it" on a default branch grants nothing', async ($, on) => {
    fakeWorld(on, pushing({ git: (a) => remoteSide()(a) ?? github('main')(a) }));
    await say($, 'push it');
    expect(await actOn($, { step: 'push', branch: 'main', quote: 'push it' })).toContain(
      'nothing granted',
    );
  });
  const once: [string, Record<string, unknown>, string, string, string, string][] = [
    [
      'a tag push',
      { step: 'push-tag', version: 'v1.2.0' },
      'push v1.2.0',
      'git push origin v1.2.0',
      'origin v1.2.0',
      '*\trefs/tags/v1.2.0:refs/tags/v1.2.0\t[new tag]',
    ],
    [
      'a bare force of a tag',
      { step: 'force-push-tag', version: 'v1.2.0' },
      'force push v1.2.0 without a lease',
      'git push --force origin v1.2.0',
      '--force origin v1.2.0',
      '+\trefs/tags/v1.2.0:refs/tags/v1.2.0\tabc...def (forced update)',
    ],
    [
      'a branch delete',
      { step: 'delete', branch: 'old' },
      'delete old',
      'git push origin :old',
      'origin :old',
      '-\t:refs/heads/old\t[deleted]',
    ],
  ];
  for (const [what, input, quote, command, words, line] of once) {
    test(`${what} is spent once it ran`, async ($, on) => {
      // No remote-tracking ref moves, as with a real tag push or delete.
      fakeWorld(on, { git: remoteSide({ [words]: [line] }) });
      await say($, quote);
      expect(await actOn($, { ...input, quote })).toContain('granted');
      expect(ran(await bash($, command))).toBe(true);
      expect(ran(await bash($, command))).toBe(false);
    });
  }
  test('a push grant does not delete the branch it names', async ($, on) => {
    const gone = remoteSide({ 'origin :old': ['-\t:refs/heads/old\t[deleted]'] });
    fakeWorld(on, { git: gone });
    await say($, 'push old');
    expect(await actOn($, { step: 'push', branch: 'old', quote: 'push old' })).toContain('granted');
    expect(ran(await bash($, 'git push origin :old'))).toBe(false);
  });
  test('"push it" with no default branch known grants nothing', async ($, on) => {
    fakeWorld(on, pushing({ git: (a) => noRemoteHead(a) ?? github('fix/x')(a) }));
    await say($, 'push it');
    expect(await actOn($, { step: 'push', branch: 'fix/x', quote: 'push it' })).toContain(
      'nothing granted',
    );
  });
  test('"push it" takes the default branch from the remote when no remote HEAD is kept', async ($, on) => {
    fakeWorld(on, pushing({ git: (a) => headIsFix(a) ?? github('fix/x')(a) }));
    await say($, 'push it');
    expect(await actOn($, { step: 'push', branch: 'fix/x', quote: 'push it' })).toContain(
      'nothing granted',
    );
  });
  test('a push is spent when it ran, though no tracking ref moved', async ($, on) => {
    fakeWorld(on, { git: remoteSide() });
    await say($, 'push fix/x');
    await actOn($, { step: 'push', branch: 'fix/x', quote: 'push fix/x' });
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(false);
  });
  test('a hard step that reported an error is spent anyway', async ($, on) => {
    const forced = '+\trefs/tags/v1.2.0:refs/tags/v1.2.0\tabc...def (forced update)';
    const w = fakeWorld(on, {
      git: remoteSide({ '--force origin v1.2.0': [forced] }),
      bashFails: true,
    });
    const quote = 'force push v1.2.0 without a lease';
    await say($, quote);
    await actOn($, { step: 'force-push-tag', version: 'v1.2.0', quote });
    expect(await bash($, 'git push --force origin v1.2.0')).toMatchObject({ isError: true });
    w.bashFails = false;
    expect(ran(await bash($, 'git push --force origin v1.2.0'))).toBe(false);
  });
  test('covers only the branch it names', async ($, on) => {
    const other = ['*\tHEAD:refs/heads/fix/y\t[new branch]'];
    fakeWorld(on, pushing({ git: remoteSide({ 'origin HEAD:fix/y': other }) }));
    await say($, 'push fix/x');
    await actOn($, { step: 'push', branch: 'fix/x', quote: 'push fix/x' });
    expect(ran(await bash($, 'git push origin HEAD:fix/y'))).toBe(false);
  });
});

describe('taking a grant back', () => {
  test('a stop word holds the standing grants; a new grant releases only those it covers', async ($, on) => {
    const w = fakeWorld(on, { git: github('fix/x') });
    await say($, 'merge 446');
    await actOn($, MERGE_446);
    await endTurn($);
    await say($, "wait, don't merge yet. approve 447 though");
    expect(
      w.contexts?.some((c) => c.includes('"wait"') && c.includes('merge on "merge 446"')),
    ).toBe(true);
    expect(await mergeRan($)).toBe(false);
    await actOn($, { step: 'approve', pulls: ['447'], quote: 'approve 447' });
    expect(ran(await bash($, 'gh pr review 447 --approve'))).toBe(true);
    expect(await mergeRan($)).toBe(false);
    await endTurn($);
    await say($, 'ok, merge 446 now');
    await actOn($, MERGE_446);
    expect(await mergeRan($)).toBe(true);
  });
  test('"no rush" holds nothing, and "no problem" before a quote grants', async ($, on) => {
    fakeWorld(on, merging());
    await say($, 'merge 446');
    await actOn($, MERGE_446);
    await endTurn($);
    await say($, 'ship it, no rush');
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.consent.standing).toEqual([expect.objectContaining({ held: false })]);
    expect(await mergeRan($)).toBe(true);
    await endTurn($);
    await say($, 'no problem, merge 447');
    const r = await actOn($, { step: 'merge', pulls: ['447'], quote: 'merge 447' });
    expect(r).toContain('granted by');
  });
  test('a composer reply during a running turn can answer the merge question', async ($, on) => {
    fakeWorld(on, merging());
    await endTurn($, 'answer', 'Merge o/r#446?');
    await queue($, 'yes, merge it');
    expect(await actOn($, { ...MERGE_446, quote: 'yes, merge it' })).toContain('granted by');
  });

  test('a Remote Control reply during a running turn can answer the merge question', async ($, on) => {
    fakeWorld(on, merging());
    await endTurn($, 'answer', 'Merge o/r#446?');
    await $.prompt.submit({ text: 'yes', origin: { kind: 'bridge' }, wait: false, turnId: 't' });
    expect(await actOn($, { ...MERGE_446, quote: 'yes' })).toContain('granted by "yes"');
  });

  test('injected messages leave the merge question for a direct reply', async ($, on) => {
    fakeWorld(on, merging());
    await endTurn($, 'answer', 'Merge o/r#446?');
    for (const quote of ['yes', 'merge 446']) {
      await $.prompt.submit({ text: quote, origin: { kind: 'sdk' }, wait: false, turnId: 't' });
      expect(await actOn($, { ...MERGE_446, quote })).toContain('nothing granted');
      expect(await mergeRan($)).toBe(false);
    }
    await say($, 'yes');
    expect(await actOn($, { ...MERGE_446, quote: 'yes' })).toContain('granted by "yes"');
    expect(await mergeRan($)).toBe(true);
  });

  test('a stop word queued into the running turn holds them too', async ($, on) => {
    fakeWorld(on, merging());
    await say($, 'merge 446');
    await actOn($, MERGE_446);
    await queue($, 'hold on');
    expect(await mergeRan($)).toBe(false);
  });
  test('cancel takes back every standing grant', async ($, on) => {
    fakeWorld(on, merging());
    await say($, 'merge 446');
    await actOn($, MERGE_446);
    await endTurn($);
    await say($, "actually don't");
    expect(await actOn($, { cancel: true, quote: "don't" })).toContain('took back');
    await say($, 'thanks');
    expect(await mergeRan($)).toBe(false);
  });
  test("cancel takes back during a notice's turn", async ($, on) => {
    fakeWorld(on, merging());
    await say($, 'merge 446');
    await actOn($, MERGE_446);
    await endTurn($);
    await say($, "actually don't");
    await notify($, READY);
    expect(await actOn($, { cancel: true, quote: "don't" })).toContain('took back');
  });
  test('cancel needs a quote of the latest message', async ($, on) => {
    fakeWorld(on, merging());
    await say($, 'merge 446');
    await actOn($, MERGE_446);
    expect(await actOn($, { cancel: true, quote: 'stop' })).toContain('nothing taken back');
    expect(await mergeRan($)).toBe(true);
  });
  test("a session's end drops them", async ($, on) => {
    fakeWorld(on, merging());
    on('session.end', () => ({ sessionId: 's' }));
    await say($, 'merge 446');
    await actOn($, MERGE_446);
    await $.session.end({ reason: 'clear', sessionId: 's', resume: { id: 's' } } as never);
    expect(await mergeRan($)).toBe(false);
  });
});

describe('the consent record', () => {
  test('a misread after its step ran is hard, said on screen, and counted', async ($, on) => {
    fakeWorld(on, merging());
    fakeStore(on);
    const toasts: string[] = [];
    on('ui.toast', (_$: unknown, e: { text: string }) => {
      toasts.push(e.text);
      return { value: undefined };
    });
    await say($, 'merge 446');
    await actOn($, MERGE_446);
    expect(await mergeRan($)).toBe(true);
    await settle();
    const r = await misread($);
    expect(r).toContain('ran on a misread');
    expect(toasts.some((t) => t.includes('merge from "merge 446"'))).toBe(true);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.consent.tally).toMatchObject({ grants: 1, misreads: 1, hard: 1 });
  });
  test('a misread before its step ran takes the grant back', async ($, on) => {
    fakeWorld(on, merging());
    fakeStore(on);
    await say($, 'merge 446');
    await actOn($, MERGE_446);
    await settle();
    expect(await misread($)).toContain('No run of merge is recorded');
    expect(await mergeRan($)).toBe(false);
  });
  test('a misread of a step that ran unrecorded says to check, not that nothing ran', async ($, on) => {
    fakeWorld(on, merging());
    const opts: { refuse?: string } = {};
    fakeStore(on, opts);
    await say($, 'merge 446');
    await actOn($, MERGE_446);
    await settle();
    opts.refuse = 'disk full';
    expect(await mergeRan($)).toBe(true);
    await settle();
    const r = await misread($);
    expect(r).toContain('check whether it took effect');
    expect(r).toContain('The misread was not recorded');
  });
  test('a misread takes the grant back even when the record cannot be read', async ($, on) => {
    fakeWorld(on, merging());
    const opts: { readFails?: string } = {};
    fakeStore(on, opts);
    await say($, 'merge 446');
    await actOn($, MERGE_446);
    await settle();
    opts.readFails = 'disk gone';
    const r = await misread($);
    expect(r).toContain('is taken back, but');
    expect(r).toContain('disk gone');
    expect(await mergeRan($)).toBe(false);
  });
  test('a misread saves the take-back again after a save that failed', async ($, on) => {
    fakeWorld(on, merging());
    let refusing = false;
    const saved: unknown[] = [];
    on('state.set', (_$: unknown, e: { key: string; value: unknown }, next: any) => {
      if (e.key !== 'publish') return next(e);
      if (refusing) return { deny: 'disk full' };
      saved.push(e.value);
      return next(e);
    });
    await say($, 'merge 446');
    await actOn($, MERGE_446);
    await settle();
    type Kept = { value: { grants: { id: string }[] } };
    const id = (saved.at(-1) as Kept).value.grants[0]?.id;
    refusing = true;
    await misread($);
    await settle();
    refusing = false;
    await misread($, { id });
    await settle();
    expect((saved.at(-1) as Kept).value.grants).toEqual([]);
  });
  test('the status tool lists the standing grants', async ($, on) => {
    fakeWorld(on, merging());
    await say($, 'merge 446');
    await actOn($, MERGE_446);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.consent.standing).toEqual([
      expect.objectContaining({ step: 'merge', quote: 'merge 446', targets: ['446'], held: false }),
    ]);
  });
  test('a grant it could not record stands, and says so', async ($, on) => {
    fakeWorld(on, merging());
    await say($, 'merge 446');
    expect(await actOn($, MERGE_446)).toContain('It stands, but was not recorded');
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.consent.error).toContain('store.set');
    expect(await mergeRan($)).toBe(true);
  });
});

describe('act_on failing', () => {
  test('a call that throws grants nothing, and says why', async ($, on) => {
    const w = fakeWorld(on, merging());
    await say($, 'merge 446');
    w.clockFails = true;
    expect(await actOn($, MERGE_446)).toMatch(/^review-cycle: nothing granted \(.*clock broke/);
    expect(await mergeRan($)).toBe(false);
  });
  test('tools it could not register are named in the status', async ($, on) => {
    fakeWorld(on, { ...merging(), registerFails: 'act_on' });
    await startSession($);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.consent.unavailable).toContain('act_on is unavailable');
  });
  test('its description says what a quote may not hold and how grants are spent and held', async ($, on) => {
    const w = fakeWorld(on, merging());
    await startSession($);
    const description = w.descriptions?.act_on ?? '';
    expect(description).toContain('a stop word elsewhere in the message is yours to read');
    expect(description).toContain('a "no" not followed by problem, worries, rush or doubt)');
    expect(description).toContain(
      'releases only the held ones of its step whose targets and pull request actions it names',
    );
    expect(description).toContain(
      'a merge takes one or more pull requests, each spent once it merges',
    );
  });
});

describe('saving', () => {
  test('while grants cannot be saved, each judged command says so', async ($, on) => {
    fakeWorld(on, merging());
    const toasts: string[] = [];
    on('ui.toast', (_$: unknown, e: { text: string }) => {
      toasts.push(e.text);
      return { value: undefined };
    });
    on('state.set', (_$: unknown, e: { key: string }, next: any) =>
      e.key === 'publish' ? { deny: 'disk full' } : next(e),
    );
    await say($, 'merge 446 and 447');
    await actOn($, { step: 'merge', pulls: ['446', '447'], quote: 'merge 446 and 447' });
    await settle();
    const r = await bash($, 'gh pr merge 446');
    expect(contextOf(r).some((c) => c.includes('could not save its standing grants'))).toBe(true);
    expect(toasts.some((t) => t.includes('a standing grant whose step already ran'))).toBe(true);
  });
});

describe('a reload', () => {
  const standing = {
    id: 'old.1',
    record: '1-old.1',
    step: 'merge',
    grant: {
      push: 'none',
      pushNamed: [],
      pr: false,
      prDoes: [],
      merge: true,
      mergeNamed: ['446'],
      mergeStack: [],
      approve: false,
      release: false,
      releaseNamed: [],
      comment: false,
    },
    refs: [],
    targets: ['446'],
    quote: 'merge 446',
    at: 1,
    message: 1,
    held: false,
  };
  test('takes back the standing grants', async ($, on) => {
    fakeWorld(on, merging());
    reloadInto(on, keptRecord({ grants: [standing] }));
    await say($, 'how is it going?');
    expect(await mergeRan($)).toBe(true);
  });
  test('takes back a hold on them', async ($, on) => {
    fakeWorld(on, merging());
    reloadInto(on, keptRecord({ grants: [{ ...standing, held: true }] }));
    await say($, 'how is it going?');
    expect(await mergeRan($)).toBe(false);
  });
});
