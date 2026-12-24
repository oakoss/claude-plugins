import { describe, expect, test } from 'claude-code/testing';

import {
  answered,
  ASK,
  asked,
  bash,
  contextOf,
  countSpawn,
  denied,
  endTurn,
  fakeStore,
  fakeWorld,
  finishLeg,
  legUnderWay,
  pending,
  pushing,
  remoteSide,
  queue,
  ran,
  RECEIPT,
  review,
  say,
  settle,
  skill,
  statusOf,
  step,
  USAGE,
  type World,
} from '../fixtures';

describe('reviews that do not count, and say so', () => {
  test('an aborted leg is named in the refusal', async ($, on) => {
    fakeWorld(on);
    countSpawn();
    const r = await ($ as any).agent.spawn({
      tool_use_id: 'ab',
      subagentType: 'review-cycle:code-reviewer',
      prompt: 'review',
      description: 'review',
      background: true,
    });
    await ($ as any).turn.complete({
      answer: RECEIPT,
      durationMs: 1,
      isAborted: true,
      turnId: 'turn-ab',
      agentId: r.agentId,
      reason: 'aborted',
    });
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.reviews).toBe(0);
    expect((status.droppedReviews as string[]).some((d) => d.includes('did not finish'))).toBe(
      true,
    );
  });
  test('a leg whose reviewed paths git cannot list is dropped, naming why', async ($, on) => {
    const w = fakeWorld(on);
    const agentId = await legUnderWay($);
    w.fail = (a) => a.includes(`diff-tree -r -z --no-renames --name-only ${w.head} `);
    await finishLeg($, agentId, false);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.reviews).toBe(0);
    expect(status.droppedReviews).toEqual([
      expect.stringContaining(`listing what changed since ${w.head} failed: fatal: injected`),
    ]);
  });
  test('a leg running when the session moves to another worktree is dropped', async ($, on) => {
    const w = fakeWorld(on);
    const agentId = await legUnderWay($);
    w.root = '/wt';
    await finishLeg($, agentId, false);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.reviews).toBe(0);
    expect(status.droppedReviews).toEqual([
      expect.stringContaining('the session moved to another worktree while it ran'),
    ]);
  });
  test('a leg finishing while a move is still read is not counted', async ($, on) => {
    const w = fakeWorld(on);
    const agentId = await legUnderWay($);
    let release: (() => void) | undefined;
    const reading = new Promise<void>((done) => {
      release = done;
    });
    let entered: (() => void) | undefined;
    const held = new Promise<void>((done) => {
      entered = done;
    });
    // Only the move's own tree read is held; the leg's finish reads one too.
    let isHeld = false;
    w.hold = (a) => {
      if (isHeld || !a.includes('write-tree')) return null;
      isHeld = true;
      entered?.();
      return reading;
    };
    w.root = '/wt';
    const moving = bash($, 'git commit -m x');
    await held;
    await finishLeg($, agentId, false);
    release?.();
    expect(ran(await moving)).toBe(true);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.reviews).toBe(0);
  });
  test('a leg that finishes when the repository cannot be found says so', async ($, on) => {
    const w = fakeWorld(on);
    const agentId = await legUnderWay($);
    w.root = '/wt';
    w.fail = (a) => a.startsWith('git rev-parse --path-format=absolute --show-toplevel');
    await finishLeg($, agentId, false);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.droppedReviews).toEqual([
      expect.stringContaining('the repository could not be found when it finished'),
    ]);
  });
  test('a reviewer running when the session moves stays out of the worktree it reviews', async ($, on) => {
    const w = fakeWorld(on);
    const leg = await legUnderWay($);
    w.root = '/wt';
    const edit = await ($ as any).tool.call({
      tool: 'Edit',
      file_path: '/repo/a.ts',
      old_string: 'a',
      new_string: 'b',
      agentId: leg,
    });
    expect(denied(edit, 'do not edit the repository under review (/repo)')).toBe(true);
  });
  test('a reviewer stays contained to the worktree it was given across later moves', async ($, on) => {
    const w = fakeWorld(on);
    const leg = await legUnderWay($);
    w.root = '/wt';
    await bash($, 'ls');
    w.root = '/wt2';
    await bash($, 'ls');
    const edit = await ($ as any).tool.call({
      tool: 'Edit',
      file_path: '/repo/a.ts',
      old_string: 'a',
      new_string: 'b',
      agentId: leg,
    });
    expect(denied(edit, 'do not edit the repository under review (/repo)')).toBe(true);
  });
  test("a reviewer's command after a move is watched in the worktree it was given", async ($, on) => {
    const w = fakeWorld(on);
    const leg = await legUnderWay($);
    w.root = '/wt';
    await bash($, 'ls');
    const from = w.calls.length;
    await bash($, 'ls', { agentId: leg });
    const heads = w.calls
      .slice(from)
      .filter((c) => c.argv.join(' ') === 'git rev-parse --verify -q HEAD')
      .map((c) => (c.init as { cwd?: string } | undefined)?.cwd);
    expect(heads).toEqual(['/repo', '/repo']);
  });
  test('shell aliases that could not be read are reported once', async ($, on) => {
    fakeWorld(on);
    const first = (await bash($, 'ls')) as { context?: string[] };
    const second = (await bash($, 'ls')) as { context?: string[] };
    expect((first.context ?? []).some((c) => c.includes('could not read the user'))).toBe(true);
    expect(second.context ?? []).toEqual([]);
  });
});

function nudge(value: boolean) {
  return { pluginConfigs: { 'review-cycle': { options: { nudge: value } } } };
}

function reminders(w: World): string[] {
  return (w.contexts ?? []).filter((c) => c.startsWith('review-cycle: your last turn left'));
}

async function nudges($: any, w: World): Promise<string[]> {
  const before = reminders(w).length;
  await say($, 'thanks');
  return reminders(w).slice(before);
}

async function startLeg($: any) {
  await $.agent.spawn({
    tool_use_id: 'running',
    subagentType: 'review-cycle:code-reviewer',
    prompt: 'review',
    description: 'review',
    background: true,
  });
}

describe('the review nudge', () => {
  test('a turn that left unreviewed changes is told to review, once', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    w.work = { 'a.ts': 'three' };
    await endTurn($);
    expect(w.prompts).toEqual(['fix it']);
    await say($, 'thanks');
    expect(reminders(w)).toHaveLength(1);
    expect(reminders(w)[0]).toContain('/review-cycle:review');
    // The reminder is the agent's alone: nothing shows on the user's screen.
    expect(w.statuses ?? []).toEqual([]);
  });
  test('moving into a worktree with other changes is not a turn that left them', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'move over');
    w.root = '/wt';
    w.work = { 'b.ts': 'theirs' };
    await endTurn($);
    expect(await nudges($, w)).toEqual([]);
  });
  test('edits made after moving into a worktree are still the turn’s', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'move over and fix it');
    w.root = '/wt';
    w.work = { 'b.ts': 'theirs' };
    await bash($, 'ls');
    w.work = { 'b.ts': 'theirs', 'a.ts': 'mine' };
    await endTurn($);
    expect(await nudges($, w)).toHaveLength(1);
  });
  test('the reminder is built when the prompt is sent', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    await review($);
    await say($, 'thanks');
    expect(reminders(w)).toEqual([]);
  });
  test('a turn that puts a file back as the branch started it is not nudged', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    await review($);
    await say($, 'undo it');
    w.work = { ...w.commits[w.head] };
    await endTurn($);
    expect(await nudges($, w)).toEqual([]);
  });
  test('the nudge turned off before the next prompt sends no reminder', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    w.settings = { local: nudge(false) };
    await say($, 'thanks');
    expect(reminders(w)).toEqual([]);
  });
  test('a slash command leaves the reminder for the next message', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    await $.prompt.submit({
      text: '/config',
      origin: { kind: 'composer' },
      wait: false,
      command: { name: 'config', args: '' },
    });
    expect(reminders(w)).toEqual([]);
    await endTurn($);
    await say($, 'thanks');
    expect(reminders(w)).toHaveLength(1);
  });
  test('typing the review skill clears the reminder', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    await $.prompt.submit({
      text: '/review-cycle:review',
      origin: { kind: 'composer' },
      wait: false,
      command: { name: 'review-cycle:review', args: '' },
    });
    await say($, 'thanks');
    expect(reminders(w)).toEqual([]);
  });
  test('a refused prompt leaves the reminder for the next one', async ($, on) => {
    const w = fakeWorld(on, { dropText: 'refuse me' });
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    await say($, 'refuse me');
    expect(reminders(w)).toEqual([]);
    await say($, 'thanks');
    expect(reminders(w)).toHaveLength(1);
  });
  test('the reminder keeps context other hooks attached', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    await $.prompt.submit({
      text: 'thanks',
      origin: { kind: 'composer' },
      wait: false,
      context: ['other'],
    });
    expect(w.contexts).toContain('other');
    expect(reminders(w)).toHaveLength(1);
  });
  test('a reminder git cannot build says so', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    w.fail = (a) => a.includes('diff-tree');
    await say($, 'thanks');
    expect(w.contexts).toEqual([expect.stringContaining('could not check whether your last turn')]);
  });
  test('a slash command does not move the reminder past changes made after it', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    await $.prompt.submit({
      text: '/foo',
      origin: { kind: 'composer' },
      wait: false,
      command: { name: 'foo', args: '' },
    });
    w.work = { 'a.ts': 'two', 'b.ts': 'x' };
    await endTurn($);
    await say($, 'thanks');
    expect(reminders(w)).toEqual([expect.stringContaining('a.ts')]);
    expect(reminders(w)[0]).toContain('b.ts');
  });
  test('a prompt queued into a running turn does not nudge again', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    await queue($, 'also this');
    w.work = { 'a.ts': 'three' };
    await endTurn($);
    expect(await nudges($, w)).toHaveLength(1);
  });
  test('a nudge turned off sends nothing even when the tree cannot be read', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    w.settings = { local: nudge(false) };
    w.fail = (a) => a === 'git add -A';
    await say($, 'thanks');
    expect(w.contexts ?? []).toEqual([]);
  });
  test('a refused review command leaves the reminder owed', async ($, on) => {
    const w = fakeWorld(on, { dropText: '/review-cycle:review' });
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    await $.prompt.submit({
      text: '/review-cycle:review',
      origin: { kind: 'composer' },
      wait: false,
      command: { name: 'review-cycle:review', args: '' },
    });
    await say($, 'thanks');
    expect(reminders(w)).toHaveLength(1);
  });
  test('a turn git cannot check still owes a reminder', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    w.fail = (a) => a.includes('diff-tree');
    await endTurn($);
    w.fail = () => false;
    await say($, 'thanks');
    expect(reminders(w)).toHaveLength(1);
  });
  test('a turn whose tree git cannot read still owes a reminder', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    w.fail = (a) => a === 'git add -A';
    await endTurn($);
    w.fail = () => false;
    expect(await nudges($, w)).toEqual([expect.stringContaining('a.ts')]);
  });
  test('a coverage git cannot diff from the review base says so', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    // The review base is HEAD; the turn's own diff starts from its tree.
    w.fail = (a) => a.includes(`diff-tree -r -z --no-renames --name-only ${w.head} `);
    await say($, 'thanks');
    expect(w.contexts).toEqual([
      expect.stringContaining(`listing what changed since ${w.head} failed: fatal: injected`),
    ]);
  });
  test('a turn git still cannot check at the next prompt says so', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    w.fail = (a) => a.includes('diff-tree');
    await endTurn($);
    await say($, 'thanks');
    expect(w.contexts).toEqual([expect.stringContaining('could not check whether your last turn')]);
  });
  test('reviewed changes owe nothing even when the next prompt cannot check', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await review($);
    await endTurn($);
    w.fail = (a) => a.includes('diff-tree');
    await say($, 'thanks');
    expect(w.contexts ?? []).toEqual([]);
  });
  test('a nudge off when the turn ends owes nothing once it is back on', async ($, on) => {
    const w = fakeWorld(on, { settings: { local: nudge(false) } });
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    w.settings = { local: nudge(true) };
    expect(await nudges($, w)).toEqual([]);
  });
  test('a message is nudged once, even after the nudge is turned off and on', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    const change = {
      key: 'review-cycle.nudge',
      provider: { plugin: 'review-cycle', tier: 'user' as const },
      origin: { kind: 'composer' as const },
    };
    await $.config.set({ ...change, value: false, previous: true });
    await $.config.set({ ...change, value: true, previous: false });
    w.work = { 'a.ts': 'three' };
    await endTurn($);
    expect(await nudges($, w)).toEqual([]);
  });
  test('a prompt queued while the nudge is decided is nudged once', async ($, on) => {
    let armed = false;
    const w = fakeWorld(on, {
      settingsRead: async () => {
        if (!armed) return;
        armed = false;
        await queue($, 'also this');
      },
    });
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    armed = true;
    await endTurn($);
    expect(armed).toBe(false);
    const change = {
      key: 'review-cycle.nudge',
      provider: { plugin: 'review-cycle', tier: 'user' as const },
      origin: { kind: 'composer' as const },
    };
    await $.config.set({ ...change, value: false, previous: true });
    await $.config.set({ ...change, value: true, previous: false });
    w.work = { 'a.ts': 'three' };
    await endTurn($);
    expect(await nudges($, w)).toEqual([]);
  });
  test('a prompt sent while the nudge is being decided still carries it', async ($, on) => {
    let sent = false;
    const w = fakeWorld(on, {
      settingsRead: () => {
        if (sent) return;
        sent = true;
        void say($, 'next');
      },
    });
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    await say($, 'thanks');
    // The two prompts overlap, so either may carry it, or both.
    expect(reminders(w).length).toBeGreaterThan(0);
  });
  test('a prompt that overtakes the nudge leaves the reminder to the next one', async ($, on) => {
    let overtaken = false;
    const w = fakeWorld(on, {
      settingsRead: async () => {
        if (overtaken) return;
        overtaken = true;
        await say($, 'next');
      },
    });
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    await say($, 'thanks');
    expect(reminders(w)).toEqual([expect.stringContaining('a.ts')]);
  });
  test('a review that overtakes the nudge owes no reminder', async ($, on) => {
    let overtaken = false;
    const w = fakeWorld(on, {
      settingsRead: async () => {
        if (overtaken) return;
        overtaken = true;
        await $.prompt.submit({
          text: '/review-cycle:review',
          origin: { kind: 'composer' },
          wait: false,
          command: { name: 'review-cycle:review', args: '' },
        });
      },
    });
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    expect(await nudges($, w)).toEqual([]);
  });
  test('a prompt that overtakes and consumes the older reminder arms no second one', async ($, on) => {
    let armed = false;
    let overtaken = false;
    const w = fakeWorld(on, {
      dropText: 'refuse me',
      settingsRead: async () => {
        if (!armed || overtaken) return;
        overtaken = true;
        await say($, 'next');
      },
    });
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    await say($, 'refuse me');
    armed = true;
    w.work = { 'a.ts': 'two', 'b.ts': 'x' };
    await endTurn($);
    await say($, 'thanks');
    expect(reminders(w)).toHaveLength(1);
  });
  test('the reminder measures from where an older owed one began', async ($, on) => {
    const w = fakeWorld(on, { dropText: 'refuse me' });
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    await say($, 'refuse me');
    w.work = { 'a.ts': 'two', 'b.ts': 'x' };
    await endTurn($);
    const sent = await nudges($, w);
    expect(sent).toEqual([expect.stringContaining('a.ts')]);
    expect(sent[0]).toContain('b.ts');
  });
  test('a new session forgets the reminder the last one owed', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    await $.session.start({ cwd: '/repo', surface: null, isInteractive: false });
    await say($, 'thanks');
    expect(w.contexts ?? []).toEqual([]);
  });
  test('turning the nudge off where the local file keeps it on keeps the reminder', async ($, on) => {
    const w = fakeWorld(on, { settings: { local: nudge(true) } });
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    await $.config.set({
      key: 'review-cycle.nudge',
      value: false,
      previous: true,
      provider: { plugin: 'review-cycle', tier: 'user' as const },
      origin: { kind: 'composer' },
    });
    await say($, 'thanks');
    expect(reminders(w)).toHaveLength(1);
  });
  test('turning the nudge off and on again does not bring the old reminder back', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    const change = {
      key: 'review-cycle.nudge',
      provider: { plugin: 'review-cycle', tier: 'user' as const },
      origin: { kind: 'composer' as const },
    };
    await $.config.set({ ...change, value: false, previous: true });
    await $.config.set({ ...change, value: true, previous: false });
    await say($, 'thanks');
    expect(w.contexts ?? []).toEqual([]);
  });
  test('a prompt queued into a running turn carries no reminder', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    await queue($, 'also this');
    expect(reminders(w)).toEqual([]);
    await say($, 'thanks');
    expect(reminders(w)).toHaveLength(1);
  });
  test('a review started before the next prompt clears the reminder', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    await skill($, 'review-cycle:review');
    await say($, 'thanks');
    expect(reminders(w)).toEqual([]);
  });
  test('a turn that ends by asking the user something is not nudged', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($, 'answer', 'Fixed. Commit the changes to `fix/x`?');
    expect(await nudges($, w)).toEqual([]);
    w.work = { 'a.ts': 'three' };
    await endTurn($);
    expect(await nudges($, w)).toHaveLength(1);
  });
  test("a project's settings turn the nudge off; the local file decides", async ($, on) => {
    const w = fakeWorld(on, { settings: { project: nudge(false) } });
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    expect(await nudges($, w)).toEqual([]);
    w.settings = { project: nudge(false), local: nudge(true) };
    w.work = { 'a.ts': 'three' };
    await endTurn($);
    expect(await nudges($, w)).toHaveLength(1);
  });
  test('a settings file that cannot be read sets nothing', async ($, on) => {
    const w = fakeWorld(on, { settings: { project: 'throw' } });
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    expect(await nudges($, w)).toHaveLength(1);
  });
  test('one unreadable file leaves the other one in force', async ($, on) => {
    const w = fakeWorld(on, { settings: { project: 'throw', local: nudge(false) } });
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    expect(await nudges($, w)).toEqual([]);
    w.settings = { project: nudge(false), local: 'throw' };
    w.work = { 'a.ts': 'three' };
    await endTurn($);
    expect(await nudges($, w)).toEqual([]);
  });
  test('a nudge value that is not a boolean sets nothing', async ($, on) => {
    const w = fakeWorld(on, {
      settings: { project: { pluginConfigs: { 'review-cycle': { options: { nudge: 'false' } } } } },
    });
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    expect(await nudges($, w)).toHaveLength(1);
  });
  test('a turn with nothing to nudge reads no settings', async ($, on) => {
    let reads = 0;
    fakeWorld(on, {
      settingsRead: () => {
        reads++;
      },
    });
    await say($, 'fix it');
    const before = reads;
    await endTurn($);
    expect(reads).toBe(before);
  });
  test('only the user changes the nudge setting', async ($, on) => {
    fakeWorld(on);
    const change = {
      key: 'review-cycle.nudge',
      value: false,
      previous: true,
      provider: { plugin: 'review-cycle', tier: 'user' as const },
    };
    const byPlugin = await $.config.set({ ...change, origin: { kind: 'plugin', name: 'other' } });
    expect(byPlugin).toEqual({ deny: expect.stringContaining('only by the user') });
  });
  test('a turn that changed nothing is not nudged, whatever was unreviewed before', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'what is next?');
    await endTurn($);
    expect(await nudges($, w)).toEqual([]);
  });
  test('reviewed changes are not nudged', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await review($);
    await endTurn($);
    expect(await nudges($, w)).toEqual([]);
  });
  test('an edit after a finished review is nudged', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await review($);
    w.work = { 'a.ts': 'three' };
    await endTurn($);
    expect(await nudges($, w)).toHaveLength(1);
  });
  test('no nudge while a reviewer is still running', async ($, on) => {
    const w = fakeWorld(on, { agents: [{ id: 'leg-running', status: 'running' }] });
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await startLeg($);
    await endTurn($);
    expect(await nudges($, w)).toEqual([]);
  });
  test('a review-pr leg still running does not hold the nudge off', async ($, on) => {
    const w = fakeWorld(on, { agents: [{ id: 'leg-running', status: 'running' }] });
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await $.tool.call({ tool: 'Skill', skill: 'review-cycle:review-pr' });
    await startLeg($);
    await endTurn($);
    expect(await nudges($, w)).toHaveLength(1);
  });
  test('a reviewer that ended without saying so does not hold the nudge off', async ($, on) => {
    const w = fakeWorld(on, { agents: [{ id: 'leg-running', status: 'killed' }] });
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await startLeg($);
    await endTurn($);
    expect(await nudges($, w)).toHaveLength(1);
  });
  test('a review the agent or user already started is not nudged', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await $.tool.call({ tool: 'Skill', skill: 'review-cycle:review' });
    await endTurn($);
    expect(await nudges($, w)).toEqual([]);
  });
  test("a subagent's review does not stand in for the main loop's", async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await skill($, 'review-cycle:review', 'sub');
    await endTurn($);
    expect(await nudges($, w)).toHaveLength(1);
  });
  test('a prompt queued mid-turn keeps the turn’s starting tree', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await $.prompt.submit({
      text: 'also x',
      origin: { kind: 'composer' },
      wait: false,
      turnId: 'main',
    });
    await endTurn($);
    expect(await nudges($, w)).toHaveLength(1);
  });
  test('a reviewer whose start could not be recorded still holds the nudge off', async ($, on) => {
    let spawning = false;
    const w = fakeWorld(on, {
      agents: [{ id: 'leg-running', status: 'running' }],
      fail: (a) => spawning && a.includes('write-tree'),
    });
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    spawning = true;
    await startLeg($);
    spawning = false;
    await endTurn($);
    expect(await nudges($, w)).toEqual([]);
  });
  test('the reminder names only what the turn changed', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'add b');
    w.work = { 'a.ts': 'one', 'b.ts': 'new' };
    await endTurn($);
    await say($, 'thanks');
    expect(reminders(w)).toHaveLength(1);
    expect(reminders(w)[0]).toContain('b.ts');
    expect(reminders(w)[0]).not.toContain('a.ts');
  });
  test('unreviewed work from before the message is not nudged', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'update the tracker');
    w.work = { 'a.ts': 'one', '.beads/issues.jsonl': 'x' };
    await endTurn($);
    expect(await nudges($, w)).toEqual([]);
  });
  test('each user message is judged from its own starting tree', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    await say($, 'what is next?');
    expect(reminders(w)).toHaveLength(1);
    await endTurn($);
    expect(await nudges($, w)).toEqual([]);
  });
  test('an interrupted turn is not nudged', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($, 'aborted');
    expect(await nudges($, w)).toEqual([]);
  });
  test('the next user message allows another nudge', async ($, on) => {
    const w = fakeWorld(on);
    await say($, 'fix it');
    w.work = { 'a.ts': 'two' };
    await endTurn($);
    await say($, 'and the other one');
    w.work = { 'a.ts': 'three' };
    await endTurn($);
    expect(await nudges($, w)).toHaveLength(1);
    expect(reminders(w)).toHaveLength(2);
  });
});

describe('the review-pr window', () => {
  test('a prompt queued into the running turn keeps it open', async ($, on) => {
    fakeWorld(on);
    await $.tool.call({ tool: 'Skill', skill: 'review-cycle:review-pr' });
    await ($ as any).prompt.submit({
      text: 'also check x',
      origin: { kind: 'composer' },
      wait: false,
      turnId: 't',
    });
    await review($);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.uncovered).toEqual([{ path: 'a.ts', state: 'never-reviewed' }]);
  });
  test("a subagent's review-pr does not open it", async ($, on) => {
    fakeWorld(on);
    await ($ as any).tool.call({ tool: 'Skill', skill: 'review-cycle:review-pr', agentId: 'sub' });
    await review($);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.uncovered).toEqual([]);
  });
  test('/review-cycle:review closes it', async ($, on) => {
    fakeWorld(on);
    await $.tool.call({ tool: 'Skill', skill: 'review-cycle:review-pr' });
    await $.tool.call({ tool: 'Skill', skill: 'review-cycle:review' });
    await review($);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.uncovered).toEqual([]);
  });
});

describe("a leg's spend", () => {
  test("sums each of a leg's steps, and no one else's", async ($, on) => {
    fakeWorld(on);
    on('turn.step', answered(USAGE));
    const id = await legUnderWay($);
    await step($, id);
    await step($, id);
    await step($);
    await step($, 'not-a-leg');
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status', rollup: true }));
    expect(status.legSpend).toEqual([
      {
        agentId: id,
        type: 'review-cycle:code-reviewer',
        steps: 2,
        input: 4,
        cacheWrite: 10_000,
        cacheRead: 80_000,
        output: 600,
      },
    ]);
  });

  test("a leg still running at a /clear is reviewed, but not in the next review's cost", async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on);
    const min = 60_000;
    let session = 'one';
    on('session.id', () => ({ value: session }));
    w.now = 0;
    const old = await legUnderWay($);
    session = 'two';
    w.now = 20 * min;
    const id = await legUnderWay($);
    w.now = 22 * min;
    await finishLeg($, id, false);
    await finishLeg($, old, false);
    const r = (await $.tool.call({ tool: 'mcp__review-cycle__summary', text: KEPT } as any)) as {
      result: string;
    };
    expect(r.result).toContain('Cost: 2 min with a reviewer running, 1 run, 0 output tokens');
  });

  test('a leg sent back for another round keeps what it spent, and the summary its running time', async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on);
    on('turn.step', answered(USAGE));
    const min = 60_000;
    // The engine answers a resumed leg's spawn with the id it had.
    const send = async (): Promise<string> => {
      const r = await ($ as any).agent.spawn({
        tool_use_id: 'same',
        subagentType: 'review-cycle:code-reviewer',
        prompt: 'review',
        description: 'review',
        background: true,
      });
      return r.agentId;
    };
    w.now = 0;
    const id = await send();
    await step($, id);
    w.now = 2 * min;
    await finishLeg($, id, false);
    w.now = 60 * min;
    expect(await send()).toBe(id);
    await step($, id);
    w.now = 63 * min;
    await finishLeg($, id, false);
    const r = (await $.tool.call({ tool: 'mcp__review-cycle__summary', text: KEPT } as any)) as {
      result: string;
    };
    expect(r.result).toContain('Cost: 5 min with a reviewer running, 2 runs, 600 output tokens');
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status', rollup: true }));
    expect(status.cycles.recent.at(-1).cost).toMatchObject({ minutes: 5, legs: 2, steps: 2 });
    expect(status.cycles.byTier.light).toMatchObject({ cycles: 1, minutes: 5 });
  });

  test('each answer closes a run, an aborted one and a second one included', async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on);
    w.now = 0;
    const [answers, aborts] = [await legUnderWay($), await legUnderWay($)];
    const end = (agentId: string, isAborted = false) =>
      ($ as any).turn.complete({
        answer: RECEIPT,
        durationMs: 1,
        isAborted,
        turnId: `turn-${agentId}`,
        agentId,
        reason: isAborted ? 'aborted' : 'answer',
      });
    w.now = 60_000;
    await end(answers);
    w.now = 300_000;
    await end(aborts, true);
    w.now = 420_000;
    await end(answers);
    const r = (await $.tool.call({ tool: 'mcp__review-cycle__summary', text: KEPT } as any)) as {
      result: string;
    };
    expect(r.result).toContain('Cost: 7 min with a reviewer running, 3 runs, 0 output tokens');
  });

  test('a leg stopped and sent back before it was settled leaves its first run untimed', async ($, on) => {
    fakeStore(on);
    fakeWorld(on);
    const send = () =>
      ($ as any).agent.spawn({
        tool_use_id: 'stopped',
        subagentType: 'review-cycle:code-reviewer',
        prompt: 'review',
        description: 'review',
        background: true,
      });
    await send();
    const { agentId } = await send();
    await finishLeg($, agentId, false);
    const r = (await $.tool.call({ tool: 'mcp__review-cycle__summary', text: KEPT } as any)) as {
      result: string;
    };
    expect(r.result).toContain(
      'Cost: at least 0 min with a reviewer running, 1 run, 1 ended unseen',
    );
  });

  test('a summary names a leg still running and one that ended unseen, and keeps the cycle as partial', async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on);
    on('turn.step', answered(USAGE));
    w.now = 0;
    const done = await legUnderWay($);
    const running = await legUnderWay($);
    const killed = await legUnderWay($);
    for (const id of [done, running, killed]) await step($, id);
    w.agents = [
      { id: running, status: 'running' },
      { id: killed, status: 'killed' },
    ];
    w.now = 120_000;
    await finishLeg($, done, false);
    const r = (await $.tool.call({ tool: 'mcp__review-cycle__summary', text: KEPT } as any)) as {
      result: string;
    };
    expect(r.result).toContain(
      'Cost: at least 2 min with a reviewer running, 1 run, 1 ended unseen, 1 still running, 900 output tokens',
    );
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status', rollup: true }));
    expect(status.cycles.cost).toMatchObject({ cycles: 1, partial: 1, minutes: 2 });
  });

  test('a step whose counts are off the API shape counts nothing', async ($, on) => {
    fakeWorld(on);
    on('turn.step', answered({ ...USAGE, input_tokens: -5, output_tokens: 1.5 }));
    const id = await legUnderWay($);
    await step($, id);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status', rollup: true }));
    expect(status.legSpend).toEqual([]);
  });

  test('a step with no usage counts nothing, and the response passes through', async ($, on) => {
    fakeWorld(on);
    on('turn.step', answered(null));
    const id = await legUnderWay($);
    const answer = await step($, id);
    expect(answer.stopReason).toBe('end_turn');
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status', rollup: true }));
    expect(status.legSpend).toEqual([]);
  });
});

describe('the leg time budget', () => {
  test('a leg past its budget is named to the session in one line, and is capped, not dropped', async ($, on) => {
    const w = fakeWorld(on);
    const id = await legUnderWay($);
    expect(w.timers?.map((t) => t.ms)).toEqual([30 * 60_000]);
    w.timers?.[0]?.fire();
    await settle();
    const asked = (w.prompts ?? []).filter((p) => p.includes('past its 30-minute budget'));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toBe(
      `review-cycle: reviewer leg review-cycle:code-reviewer (agent ${id}) has run past its 30-minute budget.`,
    );
    await finishLeg($, id, true);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.cappedReviews).toEqual([
      `review-cycle:code-reviewer (agent ${id}): still running after 30 minutes`,
    ]);
    expect(status.droppedReviews).toEqual([]);
  });
  test('a review-pr leg, which counts toward nothing, still gets a budget', async ($, on) => {
    const w = fakeWorld(on);
    await $.tool.call({ tool: 'Skill', skill: 'review-cycle:review-pr' });
    await legUnderWay($);
    expect(w.timers?.map((t) => t.ms)).toEqual([30 * 60_000]);
  });
  test('a leg that finished in time is not capped when its timer fires', async ($, on) => {
    const w = fakeWorld(on);
    const id = await legUnderWay($);
    await finishLeg($, id, false);
    w.timers?.[0]?.fire();
    await settle();
    expect((w.prompts ?? []).filter((p) => p.includes('budget'))).toEqual([]);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.cappedReviews).toEqual([]);
  });
  test('a refused request to stop the leg is recorded', async ($, on) => {
    const w = fakeWorld(on, { submitFails: true });
    const id = await legUnderWay($);
    w.timers?.[0]?.fire();
    await settle();
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.cappedReviews).toContain(
      `review-cycle:code-reviewer (agent ${id}): the request to stop it was refused (refused)`,
    );
  });
  test("a new cycle's scratch call clears the last cycle's capped legs even when it fails", async ($, on) => {
    const w = fakeWorld(on, { fail: (a) => a.startsWith('mktemp -d') });
    await ($ as any).session.start({ source: 'startup' });
    await legUnderWay($);
    w.timers?.[0]?.fire();
    await settle();
    await $.tool.call({ tool: 'mcp__review-cycle__scratch' });
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.cappedReviews).toEqual([]);
  });
  test("a new cycle's scratch directory clears the last cycle's capped legs", async ($, on) => {
    const w = fakeWorld(on, {
      git: (a) => (a.startsWith('mktemp -d') ? { stdout: '/tmp/review-cycle.abc123\n' } : null),
    });
    await ($ as any).session.start({ source: 'startup' });
    await legUnderWay($);
    w.timers?.[0]?.fire();
    await settle();
    await $.tool.call({ tool: 'mcp__review-cycle__scratch' });
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(status.cappedReviews).toEqual([]);
  });
});

const notes = (r: unknown) => contextOf(r).filter((c) => c.includes('were not counted'));

// git's answers when every round's fixes change a.ts by three lines in, one out.
const churned = (a: string) => {
  if (/^git diff-tree -r -z --name-only \S+ \S+$/.test(a)) return { stdout: 'a.ts\u0000' };
  if (a.startsWith('git diff --shortstat')) {
    return { stdout: ' 1 file changed, 3 insertions(+), 1 deletion(-)\n' };
  }
  return null;
};

// A summary with every field the rollup reads, kept on its first pass.
const KEPT = [
  'Review cycle complete.',
  '',
  'Tier: light',
  'Iterations: 2 (converged)',
  'Findings fixed inline: 0',
  'Findings deferred: 0',
].join('\n');

// The Agent call a leg's spawn ran inside, which the note rides.
const agentCall = ($: any, extra: Record<string, unknown> = {}) =>
  $.tool.call({
    tool: 'Agent',
    description: 'review',
    prompt: 'review',
    subagent_type: 'review-cycle:code-reviewer',
    ...extra,
  });

async function round($: any, w: World, content: string): Promise<string[]> {
  w.work = { 'a.ts': content };
  await review($);
  return notes(await agentCall($));
}

const countFindings = ($: any) =>
  $.tool.call({ tool: 'mcp__review-cycle__status', findings: [], since: 'e'.repeat(40) });

describe('the own-work note', () => {
  test('round 3 after uncounted fixes is noted once, naming the first tree', async ($, on) => {
    const w = fakeWorld(on);
    expect(await round($, w, 'one')).toEqual([]);
    const first = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }))
      .lastReviewedTree as string;
    expect(await round($, w, 'two')).toEqual([]);
    const third = await round($, w, 'three');
    expect(third).toHaveLength(1);
    expect(third[0]).toContain("round 3, and round 2's findings were not counted");
    expect(third[0]).toContain("as soon as a round's legs report and before fixing anything");
    expect(third[0]).toContain('(`[]` when it had none)');
    expect(third[0]).toContain('`confirmation: true` for a confirmation pass');
    expect(third[0]).toContain(first);
  });
  test('a findings count during the previous round leaves round 3 unnoted', async ($, on) => {
    const w = fakeWorld(on);
    await round($, w, 'one');
    await round($, w, 'two');
    await countFindings($);
    expect(await round($, w, 'three')).toEqual([]);
  });
  test('a count of an earlier round does not stand for the latest', async ($, on) => {
    const w = fakeWorld(on);
    await round($, w, 'one');
    await round($, w, 'two');
    await countFindings($);
    await round($, w, 'three');
    expect(await round($, w, 'four')).toHaveLength(1);
  });
  test('a second leg on the same tree adds no second note', async ($, on) => {
    const w = fakeWorld(on);
    await round($, w, 'one');
    await round($, w, 'two');
    expect(await round($, w, 'three')).toHaveLength(1);
    await legUnderWay($);
    expect(notes(await agentCall($))).toEqual([]);
  });
  test('legs on an unchanged tree are one round', async ($, on) => {
    const w = fakeWorld(on);
    for (let i = 0; i < 4; i++) expect(await round($, w, 'one')).toEqual([]);
  });
  test('a commit between rounds does not start a new cycle', async ($, on) => {
    const w = fakeWorld(on);
    await round($, w, 'one');
    await round($, w, 'two');
    const next = 'd'.repeat(40);
    w.commits[next] = { 'a.ts': 'two' };
    w.head = next;
    expect(await round($, w, 'three')).toHaveLength(1);
  });
  test('a sweep starts a new cycle', async ($, on) => {
    const w = fakeWorld(on);
    await round($, w, 'one');
    await round($, w, 'two');
    await $.tool.call({ tool: 'mcp__review-cycle__sweep' });
    expect(await round($, w, 'three')).toEqual([]);
  });
  test('a note still undelivered when the cycle ends goes with it', async ($, on) => {
    const w = fakeWorld(on);
    await round($, w, 'one');
    await round($, w, 'two');
    w.work = { 'a.ts': 'three' };
    await review($);
    await $.tool.call({ tool: 'mcp__review-cycle__sweep' });
    expect(await round($, w, 'four')).toEqual([]);
  });
  test('a note still undelivered when a push ends the cycle goes with it', async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, pushing({}));
    await round($, w, 'one');
    await round($, w, 'two');
    w.work = { 'a.ts': 'three' };
    await review($);
    // The fake Agent calls ran `pushing`'s shell too, moving origin already.
    w.refs = { 'refs/remotes/origin/fix/x': 'c'.repeat(40) };
    w.reflogs = {};
    await asked($, ASK.push);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
    expect(await round($, w, 'four')).toEqual([]);
  });
  test("a summary kept after the push still counts the finished legs' spend", async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, pushing({}));
    on('turn.step', answered(USAGE));
    const id = await legUnderWay($);
    await step($, id);
    await finishLeg($, id, false);
    w.refs = { 'refs/remotes/origin/fix/x': 'c'.repeat(40) };
    w.reflogs = {};
    await asked($, ASK.push);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
    await $.tool.call({ tool: 'mcp__review-cycle__summary', text: KEPT } as any);
    const status = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status', rollup: true }));
    expect(status.cycles.recent.at(-1).cost).toMatchObject({ steps: 1 });
  });
  test('a summary the store refuses does not end the cycle', async ($, on) => {
    fakeStore(on, { refuse: 'disk full' });
    const w = fakeWorld(on);
    await round($, w, 'one');
    await round($, w, 'two');
    const r = (await $.tool.call({ tool: 'mcp__review-cycle__summary', text: KEPT } as any)) as {
      result: string;
    };
    expect(r.result).toContain('may not have kept this cycle');
    expect(r.result).not.toContain('removing older cycles');
    expect(await round($, w, 'three')).toHaveLength(1);
  });
  test('a summary whose prune and write both fail names both errors', async ($, on) => {
    fakeStore(on, { refuse: 'disk full', keysFail: 'keys refused' });
    const w = fakeWorld(on);
    await round($, w, 'one');
    await round($, w, 'two');
    const r = (await $.tool.call({ tool: 'mcp__review-cycle__summary', text: KEPT } as any)) as {
      result: string;
    };
    expect(r.result).toMatch(/may not have kept this cycle .*disk full.*keys refused/);
    expect(r.result.split('keys refused')).toHaveLength(2);
  });
  test('a summary whose prune fails and whose write never answers names both', async ($, on) => {
    const w = fakeWorld(on);
    on('store.get', () => ({ value: undefined }));
    on('store.keys', () => ({ deny: 'keys refused' }));
    // Fired from inside the write, after the prune has failed.
    on('store.set', async () => {
      await settle();
      for (const t of w.timers ?? []) t.fire();
      return pending();
    });
    await round($, w, 'one');
    const r = (await $.tool.call({ tool: 'mcp__review-cycle__summary', text: KEPT } as any)) as {
      result: string;
    };
    expect(r.result).toMatch(/may not have kept this cycle .*did not answer within.*keys refused/);
  });
  test('a summary kept without pruning says so, and ends the cycle', async ($, on) => {
    const store = fakeStore(on, { keysFail: 'keys refused' });
    const w = fakeWorld(on);
    await round($, w, 'one');
    await round($, w, 'two');
    const r = (await $.tool.call({ tool: 'mcp__review-cycle__summary', text: KEPT } as any)) as {
      result: string;
    };
    expect(r.result).toContain('kept this cycle but could not remove older ones');
    expect(r.result).toContain('keys refused');
    expect(r.result).not.toMatch(/did not keep|may not have kept/);
    expect([...store.keys()].filter((k) => k.startsWith('cycles:'))).toHaveLength(1);
    expect(await round($, w, 'three')).toEqual([]);
  });
  test('a kept summary starts a new cycle', async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on);
    await round($, w, 'one');
    await round($, w, 'two');
    const r = (await $.tool.call({ tool: 'mcp__review-cycle__summary', text: KEPT } as any)) as {
      result: string;
    };
    expect(r.result).not.toMatch(/did not keep|may not have kept/);
    expect(await round($, w, 'three')).toEqual([]);
  });
  test('the summary writes Churn and Growth from the rounds, over the agent', async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, { git: churned });
    await round($, w, 'one');
    await round($, w, 'two');
    await round($, w, 'three');
    const text = `${KEPT}\nChurn: none\nGrowth: +999 -0`;
    const r = (await $.tool.call({ tool: 'mcp__review-cycle__summary', text } as any)) as {
      result: string;
    };
    expect(r.result).toContain('Churn: a.ts (3 of 3 fixing rounds)');
    expect(r.result).toContain('Growth: +3 -1');
    expect(r.result).toContain('and the Churn and Growth lines from the trees');
  });
  test('a round under a new session id, as after /clear, starts the churn afresh', async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, { git: churned });
    let session = 's1';
    on('session.id', () => ({ value: session }));
    await round($, w, 'one');
    await round($, w, 'two');
    expect(statusOf(await countFindings($)).churn).toMatchObject({ rounds: 2 });
    session = 's2';
    await round($, w, 'three');
    expect(statusOf(await countFindings($)).churn).toMatchObject({ rounds: 1 });
  });
  test("the status tool counts a cycle's rounds, and a sweep does not reset them", async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on, { git: churned });
    await round($, w, 'one');
    await round($, w, 'two');
    expect(statusOf(await countFindings($)).churn).toMatchObject({ rounds: 2 });
    await $.tool.call({ tool: 'mcp__review-cycle__sweep' });
    await round($, w, 'three');
    expect(statusOf(await countFindings($)).churn).toMatchObject({ rounds: 3 });
    await $.tool.call({ tool: 'mcp__review-cycle__summary', text: KEPT } as any);
    await round($, w, 'four');
    expect(statusOf(await countFindings($)).churn).toMatchObject({ rounds: 1 });
  });
  test('a reviewer resumed by SendMessage starts a round too', async ($, on) => {
    const w = fakeWorld(on);
    await round($, w, 'one');
    await round($, w, 'two');
    w.work = { 'a.ts': 'three' };
    await ($ as any).agent.spawn({
      tool_use_id: 'resumed',
      subagentType: 'review-cycle:code-reviewer',
      prompt: 'review again',
      description: 'review',
      background: true,
      resume: { agentId: 'leg-t1' },
    });
    const r = await $.tool.call({ tool: 'SendMessage', to: 'leg-t1', message: 'review again' });
    expect(notes(r)).toHaveLength(1);
  });
  test('a push the gate records starts a new cycle', async ($, on) => {
    fakeStore(on);
    const side = remoteSide();
    const w = fakeWorld(
      on,
      pushing({
        git: (a) =>
          a === 'git symbolic-ref --quiet --short HEAD' ? { stdout: 'fix/x\n' } : side(a),
      }),
    );
    await round($, w, 'one');
    await round($, w, 'two');
    // The fake Agent call ran `pushing`'s shell too, moving origin already.
    w.refs = { 'refs/remotes/origin/fix/x': 'c'.repeat(40) };
    w.reflogs = {};
    await asked($, ASK.push);
    expect(ran(await bash($, 'git push origin fix/x'))).toBe(true);
    const s = statusOf(await $.tool.call({ tool: 'mcp__review-cycle__status' }));
    expect(s.roundsSinceCommit).toBe(0);
    expect(await round($, w, 'three')).toEqual([]);
  });
  test("a subagent's Agent call leaves the note for the main loop's", async ($, on) => {
    const w = fakeWorld(on);
    await round($, w, 'one');
    await round($, w, 'two');
    w.work = { 'a.ts': 'three' };
    await review($);
    expect(notes(await agentCall($, { agentId: 'helper' }))).toEqual([]);
    expect(notes(await agentCall($))).toHaveLength(1);
  });
  test('legs review-pr spawns start no round', async ($, on) => {
    const w = fakeWorld(on);
    await $.tool.call({ tool: 'Skill', skill: 'review-cycle:review-pr' });
    for (const content of ['one', 'two', 'three']) expect(await round($, w, content)).toEqual([]);
  });
  test(
    'with the Review gate off there is no note',
    { options: { enabled: false, publish: 'on' } },
    async ($, on) => {
      const w = fakeWorld(on);
      for (const content of ['one', 'two', 'three']) {
        expect(await round($, w, content)).toEqual([]);
      }
    },
  );
});
