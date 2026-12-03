import { describe, expect, test } from 'vitest';

import { flow, job, pull, watched } from '../hooks/fixtures';
import {
  EARLY_LIMIT,
  EARLY_MS,
  endedOf,
  eventOf,
  isAttachLine,
  isRepeat,
  isStreamable,
  linesOf,
  listenArgs,
  REPEAT_MS,
} from '../hooks/streams';

const URL = 'https://github.com/o/r/pull/7';
const CHECK = `com.github.pull_request.check_suite.status.changed.v1\thttps://api.github.com/repos/o/r/check-suites/1\tsuccess`;
const HEAD = `com.github.pull_request.head.changed.v1\thttps://api.github.com/repos/o/r/pulls/7\t`;

describe('listenArgs', () => {
  test('follows one pull request for the five event types, one tab-separated line each', () => {
    const argv = listenArgs(URL);
    expect(argv.slice(0, 6)).toEqual(['gh', 'event', 'listen', '--follow', '--resource', URL]);
    expect(argv[argv.indexOf('--event') + 1]?.split(',')).toHaveLength(5);
    expect(argv.at(-1)).toBe('[.type,.data.api_url,.data.conclusion]|@tsv');
  });
});

describe('isStreamable', () => {
  const open = watched(pull([flow(1, 'CI', [job('CI', null)])], { number: 7 }), { number: 7 });
  test('an open pull request on github.com', () => {
    expect(isStreamable(open)).toBe(true);
  });
  test('not one merged, on another host, or a push not yet a pull request', () => {
    expect(isStreamable({ ...open, pull: { ...open.pull!, state: 'MERGED' } })).toBe(false);
    expect(isStreamable({ ...open, host: 'ghe.example.com' })).toBe(false);
    expect(isStreamable({ ...open, number: 0, pull: undefined })).toBe(false);
  });
});

describe('linesOf and eventOf', () => {
  test('a line split across pieces is read once it is whole', () => {
    const first = linesOf('', CHECK.slice(0, 20));
    expect(first.lines).toEqual([]);
    const second = linesOf(first.rest, `${CHECK.slice(20)}\n${HEAD}\n`);
    expect(second.lines).toEqual([CHECK, HEAD]);
    expect(second.rest).toBe('');
  });
  test('an event names its type, what changed and any conclusion', () => {
    expect(eventOf(CHECK)).toEqual({
      type: 'com.github.pull_request.check_suite.status.changed.v1',
      apiUrl: 'https://api.github.com/repos/o/r/check-suites/1',
      conclusion: 'success',
    });
    expect(eventOf(HEAD)?.conclusion).toBeNull();
    expect(eventOf('{"not":"tsv"}')).toBeNull();
  });
});

describe('isRepeat', () => {
  test('the same event inside the window is a repeat; after it, or another, is not', () => {
    const seen = new Map<string, number>();
    const e = eventOf(CHECK)!;
    expect(isRepeat(seen, e, 0)).toBe(false);
    expect(isRepeat(seen, e, 1000)).toBe(true);
    expect(isRepeat(seen, eventOf(HEAD)!, 1000)).toBe(false);
    expect(isRepeat(seen, e, REPEAT_MS)).toBe(false);
  });
});

describe('isAttachLine', () => {
  test('each line gh prints as it attaches, and nothing else', () => {
    expect(isAttachLine('Listening for events.')).toBe(true);
    expect(isAttachLine('Listening for events on a new subscription.')).toBe(true);
    expect(isAttachLine('Reconnecting after Listening for events.')).toBe(false);
    expect(isAttachLine('connection reset')).toBe(false);
  });
});

describe('endedOf', () => {
  const how = {
    failure: null,
    lines: [] as string[],
    exit: null,
    ranMs: 0,
    isAttached: false,
    earlyExits: 0,
  };
  const restarts = { kind: 'restart', after: 5000, earlyExits: 1 };
  test('no gh, or an account without access, polls every pull request', () => {
    const missing = endedOf({ ...how, failure: 'pr-watch: $.process.spawn: spawn gh ENOENT' });
    expect(missing).toMatchObject({ kind: 'poll', scope: 'account', why: 'gh was not found' });
    // gh 2.106.0's own strings, as its binary holds them.
    for (const line of [
      'Event subscriptions are not enabled for this account',
      'event subscriptions are in preview and not enabled for this account',
      'event subscriptions are only available on github.com',
    ]) {
      expect(endedOf({ ...how, lines: [line] })).toMatchObject({ kind: 'poll', scope: 'account' });
    }
    for (const quote of ['"', "'"]) {
      const line = `unknown command ${quote}event${quote} for ${quote}gh${quote}`;
      expect(endedOf({ ...how, lines: [line] })).toMatchObject({ kind: 'poll', scope: 'account' });
    }
  });
  test('a refused subscription polls that pull request', () => {
    const r = endedOf({ ...how, lines: ['HTTP 422: Validation Failed (subscription limit)'] });
    expect(r).toMatchObject({ kind: 'poll', scope: 'pull' });
  });
  test('words that only look like a cause restart rather than poll', () => {
    for (const line of [
      'error fetching https://api.github.com/repos/o/r/pull/422',
      'open /home/u/.config/gh/hosts.yml: ENOENT',
      'feature not enabled yet; retrying',
    ]) {
      expect(endedOf({ ...how, lines: [line] })).toEqual(restarts);
    }
  });
  test('early exits restart with backoff, then poll, naming how gh ended', () => {
    expect(endedOf(how)).toEqual(restarts);
    expect(endedOf({ ...how, earlyExits: 1 })).toEqual({
      kind: 'restart',
      after: 30_000,
      earlyExits: 2,
    });
    const last = endedOf({
      ...how,
      earlyExits: EARLY_LIMIT - 1,
      lines: ['connection reset'],
      exit: { code: 1, signal: null },
    });
    expect(last).toMatchObject({
      kind: 'poll',
      scope: 'pull',
      why: 'the event stream kept ending (exit 1: connection reset)',
    });
  });
  test('a stream that ran a while restarts at once and forgets its early exits', () => {
    const r = endedOf({ ...how, isAttached: true, ranMs: EARLY_MS, earlyExits: 2 });
    expect(r).toEqual({ kind: 'restart', after: 5000, earlyExits: 0 });
  });
});
