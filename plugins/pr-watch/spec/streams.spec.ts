import { describe, expect, test } from 'vitest';

import { flow, job, pull, watched } from '../hooks/fixtures';
import {
  EARLY_LIMIT,
  EARLY_MS,
  endedOf,
  eventOf,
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

describe('endedOf', () => {
  const how = { failure: null, stderr: '', ranMs: 0, isAttached: false, earlyExits: 0 };
  test('no gh, or an account without access, polls every pull request', () => {
    const missing = endedOf({ ...how, failure: 'pr-watch: $.process.spawn: spawn gh ENOENT' });
    expect(missing).toMatchObject({ kind: 'poll', scope: 'account', why: 'gh was not found' });
    const denied = endedOf({
      ...how,
      stderr: 'HTTP 403: Event subscriptions are not enabled for this account',
    });
    expect(denied).toMatchObject({ kind: 'poll', scope: 'account' });
    const older = endedOf({ ...how, stderr: 'unknown command "event" for "gh"\n' });
    expect(older).toMatchObject({ kind: 'poll', scope: 'account' });
  });
  test('a refused subscription polls that pull request', () => {
    const r = endedOf({ ...how, stderr: 'HTTP 422: subscription limit reached' });
    expect(r).toMatchObject({ kind: 'poll', scope: 'pull' });
  });
  test('early exits restart with backoff, then poll', () => {
    const one = endedOf(how);
    expect(one).toEqual({ kind: 'restart', after: 5000, earlyExits: 1 });
    expect(endedOf({ ...how, earlyExits: 1 })).toEqual({
      kind: 'restart',
      after: 30_000,
      earlyExits: 2,
    });
    const last = endedOf({ ...how, earlyExits: EARLY_LIMIT - 1, stderr: 'connection reset\n' });
    expect(last).toMatchObject({ kind: 'poll', scope: 'pull' });
    expect(last.kind === 'poll' && last.why).toContain('connection reset');
  });
  test('a stream that ran a while restarts at once and forgets its early exits', () => {
    const r = endedOf({ ...how, isAttached: true, ranMs: EARLY_MS, earlyExits: 2 });
    expect(r).toEqual({ kind: 'restart', after: 5000, earlyExits: 0 });
  });
});
