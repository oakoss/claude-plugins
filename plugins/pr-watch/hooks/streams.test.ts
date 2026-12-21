import { describe, expect, mock } from 'claude-code/testing';

import {
  type Gh,
  OPEN_VIEW,
  pollClock,
  prJson,
  reads,
  start,
  T0,
  test,
  tool,
  URL,
  world,
} from './world';

declare function setTimeout(run: () => void, ms: number): unknown;

// Pieces reach pr-watch's loop in real time, after the tick that started it.
const flush = () =>
  new Promise<void>((r) => {
    setTimeout(r, 30);
  });

const CHECK = `com.github.pull_request.check_suite.status.changed.v1\thttps://api.github.com/repos/o/r/check-suites/1\tsuccess\n`;
const LISTENING = { stream: 'stderr', text: 'Listening for events.\n' } as const;

// A gate the test opens to let the stream print its next piece.
function gates(n: number) {
  const opens: (() => void)[] = [];
  const waits = Array.from(
    { length: n },
    () =>
      new Promise<void>((r) => {
        opens.push(r);
      }),
  );
  return { waits, open: (i: number) => opens[i]?.() };
}

// Watches #128, ready to merge, so it is read every minute unless woken.
async function watching($: any, on: any, events: Gh['events']) {
  const clock = pollClock(on, 0);
  const gh: Gh = { pr: prJson(), view: OPEN_VIEW, events };
  const seen = world(on, gh);
  await start($);
  await tool($, 'watch', { pull: '128' });
  return { clock, seen, gh };
}

const tickAndFlush = async (
  clock: { advance: (ms: number, step?: 1000 | 5000) => Promise<void> },
  ms = 1000,
  step?: 1000 | 5000,
) => {
  await clock.advance(ms, step);
  await flush();
};

describe('event streams', () => {
  test('an attach and each new event read the line at the next tick, a repeat does not', async ($, on) => {
    const g = gates(3);
    const { clock, seen } = await watching($, on, async function* (_argv, stopped) {
      yield LISTENING;
      await g.waits[0];
      yield { stream: 'stdout', text: CHECK };
      await g.waits[1];
      yield { stream: 'stdout', text: CHECK };
      await stopped;
      return { value: { code: null, signal: 'SIGTERM' } };
    });
    const first = reads(seen.runs);
    await tickAndFlush(clock);
    expect(seen.spawns).toHaveLength(1);
    expect(seen.spawns[0]).toContain(`gh event listen --follow --resource ${URL}`);
    // The attach asks for one catch-up read.
    await tickAndFlush(clock);
    expect(reads(seen.runs)).toBe(first + 1);
    expect(await tool($, 'watches')).toContain('(events live)');
    g.open(0);
    await flush();
    await tickAndFlush(clock);
    expect(reads(seen.runs)).toBe(first + 2);
    g.open(1);
    await flush();
    await tickAndFlush(clock);
    expect(reads(seen.runs)).toBe(first + 2);
    await tool($, 'unwatch', { pull: '128' });
    await tickAndFlush(clock);
    expect(seen.stops).toEqual([0]);
  });

  test('a pull request that closes stops its stream', async ($, on) => {
    const { clock, seen, gh } = await watching($, on, async function* (_argv, stopped) {
      yield LISTENING;
      await stopped;
      return { value: { code: null, signal: 'SIGTERM' } };
    });
    await tickAndFlush(clock);
    expect(seen.spawns).toHaveLength(1);
    gh.pr = prJson({ state: 'CLOSED' });
    await tickAndFlush(clock);
    await tickAndFlush(clock);
    expect(seen.stops).toEqual([0]);
    expect(seen.spawns).toHaveLength(1);
  });

  test('ticks that overlap start one listener', async ($, on) => {
    // One gate holds both ticks' store writes, and lets them go together.
    const held = gates(1);
    const clock = mock.clock(on, { now: T0 });
    const gh: Gh = {
      pr: prJson(),
      view: OPEN_VIEW,
      events: async function* (_argv, stopped) {
        yield LISTENING;
        await stopped;
        return { value: { code: null, signal: 'SIGTERM' } };
      },
      storeHold: () => held.waits[0] ?? Promise.resolve(),
    };
    const seen = world(on, gh);
    await start($);
    await tool($, 'watch', { pull: '128' });
    await clock.advance(1000);
    await clock.advance(1000);
    held.open(0);
    await flush();
    await tickAndFlush(clock);
    await tool($, 'unwatch', { pull: '128' });
    await tickAndFlush(clock);
    expect({ spawns: seen.spawns.length, stops: seen.stops.length }).toEqual({
      spawns: 1,
      stops: 1,
    });
  });

  test('an attach line split across pieces still asks for one read', async ($, on) => {
    const { clock, seen } = await watching($, on, async function* (_argv, stopped) {
      yield { stream: 'stderr', text: 'Listening for ' };
      yield { stream: 'stderr', text: 'events.\n' };
      await stopped;
      return { value: { code: null, signal: 'SIGTERM' } };
    });
    const first = reads(seen.runs);
    await tickAndFlush(clock);
    await tickAndFlush(clock);
    expect(reads(seen.runs)).toBe(first + 1);
    expect(await tool($, 'watches')).toContain('(events live)');
  });

  test('a stream that keeps ending restarts with backoff, then that line polls', async ($, on) => {
    const { clock, seen } = await watching($, on, async function* () {
      yield { stream: 'stderr', text: 'connection reset\n' };
      return { value: { code: 1, signal: null } };
    });
    await tickAndFlush(clock);
    expect(seen.spawns).toHaveLength(1);
    expect(await tool($, 'watches')).toContain('(events restarting)');
    await tickAndFlush(clock, 5000);
    expect(seen.spawns).toHaveLength(2);
    await tickAndFlush(clock, 30_000);
    expect(seen.spawns).toHaveLength(3);
    await tickAndFlush(clock, 60_000);
    expect(seen.spawns).toHaveLength(3);
    expect(await tool($, 'watches')).toContain(
      '(polling: the event stream kept ending (exit 1: connection reset))',
    );
    // The third exit starts the half-hour wait, one minute of which has elapsed.
    await tickAndFlush(clock, 29 * 60_000 - 1000);
    expect(seen.spawns).toHaveLength(3);
    await tickAndFlush(clock);
    expect(seen.spawns).toHaveLength(4);
    await tickAndFlush(clock, 60_000);
    expect(seen.spawns.length).toBeGreaterThan(3);
  });

  test('an account without Event Streams polls every line, said once', async ($, on) => {
    const { clock, seen } = await watching($, on, async function* () {
      yield {
        stream: 'stderr',
        text: 'Event subscriptions are not enabled for this account\n',
      };
      return { value: { code: 1, signal: null } };
    });
    await tickAndFlush(clock);
    const before = reads(seen.runs);
    await tickAndFlush(clock, 10 * 60_000, 1000);
    expect(reads(seen.runs) - before).toBe(10);
    expect(seen.spawns).toHaveLength(1);
    const listed = await tool($, 'watches');
    expect(listed).not.toContain('(polling');
    expect(listed).toContain(
      'pr-watch polls GitHub: Event Streams is not enabled for this account.',
    );
  });
});
