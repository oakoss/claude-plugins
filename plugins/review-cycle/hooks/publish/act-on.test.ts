import { describe, expect, test } from 'claude-code/testing';

import {
  bash,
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
  settle,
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

const MERGE_446 = { step: 'merge', pulls: ['446'], quote: 'merge 446' };
const merging = () => ({ settings: { local: stops('merge') }, git: github('fix/x') });
const mergeRan = async ($: any) => ran(await bash($, 'gh pr merge 446'));

describe('act_on', () => {
  test('a quote of the latest message grants its step, and says so on screen', async ($, on) => {
    const w = fakeWorld(on, merging());
    await say($, 'CI is green, merge 446');
    const r = await actOn($, MERGE_446);
    expect(r).toMatch(/^review-cycle: merge #446 granted by "merge 446"/);
    expect(w.logs).toContain(r);
    expect(await mergeRan($)).toBe(true);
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
    expect(denied(await bash($, 'git push origin fix/x'), "doesn't ask for a push")).toBe(true);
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
  test('covers only the branch it names', async ($, on) => {
    const other = ['*\tHEAD:refs/heads/fix/y\t[new branch]'];
    fakeWorld(on, pushing({ git: remoteSide({ 'origin HEAD:fix/y': other }) }));
    await say($, 'push fix/x');
    await actOn($, { step: 'push', branch: 'fix/x', quote: 'push fix/x' });
    expect(ran(await bash($, 'git push origin HEAD:fix/y'))).toBe(false);
  });
});

describe('taking a grant back', () => {
  test('a stop word holds the standing grants until act_on quotes it', async ($, on) => {
    const w = fakeWorld(on, merging());
    await say($, 'merge 446');
    await actOn($, MERGE_446);
    await endTurn($);
    await say($, 'wait, CI flaked');
    expect(
      w.contexts?.some((c) => c.includes('"wait"') && c.includes('merge on "merge 446"')),
    ).toBe(true);
    expect(await mergeRan($)).toBe(false);
    await say($, 'ok go ahead and merge 447 too');
    expect(await mergeRan($)).toBe(false);
    await actOn($, { step: 'merge', pulls: ['447'], quote: 'merge 447' });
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
    expect(await misread($)).toContain('nothing it granted ran');
    expect(await mergeRan($)).toBe(false);
  });
  test('the status tool lists the standing grants', async ($, on) => {
    fakeWorld(on, merging());
    await say($, 'merge 446');
    await actOn($, MERGE_446);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.consent.standing).toEqual([
      expect.objectContaining({ step: 'merge', quote: 'merge 446' }),
    ]);
    expect(status.consent.suspended).toBe(false);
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
      merge: true,
      mergeNamed: ['446'],
      mergeStack: [],
      approve: false,
      release: false,
      releaseNamed: [],
      comment: false,
    },
    refs: [],
    quote: 'merge 446',
    at: 1,
  };
  test('takes back the standing grants', async ($, on) => {
    fakeWorld(on, merging());
    reloadInto(on, keptRecord({ grants: [standing] }));
    await say($, 'how is it going?');
    expect(await mergeRan($)).toBe(true);
  });
  test('takes back a hold on them', async ($, on) => {
    fakeWorld(on, merging());
    reloadInto(on, keptRecord({ grants: [standing], suspended: true }));
    await say($, 'how is it going?');
    expect(await mergeRan($)).toBe(false);
  });
});
