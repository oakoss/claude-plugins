// GitHub Event Streams: a `gh event listen` per open pull request wakes its
// read sooner. Polling stays the source of truth. Pure.
import type { Watch } from '../types';

export const EVENT_TYPES = [
  'com.github.pull_request.check_suite.status.changed.v1',
  'com.github.pull_request.head.changed.v1',
  'com.github.pull_request.merge_conflict.v1',
  'com.github.pull_request.review.submitted.v1',
  'com.github.pull_request.state.changed.v1',
];

// gh prints this on stderr each time the stream attaches. Nothing before an
// attach is replayed, so each one asks for a read.
export const LISTENING = 'Listening for events.';

export function listenArgs(url: string): string[] {
  return [
    'gh',
    'event',
    'listen',
    '--follow',
    '--resource',
    url,
    '--event',
    EVENT_TYPES.join(','),
    '--jq',
    '[.type,.data.api_url,.data.conclusion]|@tsv',
  ];
}

// gh documents Event Streams on github.com alone; a merged or closed pull
// request has nothing left to stream.
export const isStreamable = (w: Watch): boolean =>
  w.host === 'github.com' && w.number > 0 && w.pull?.state === 'OPEN';

// The whole lines in what came so far; a piece may end mid-line.
export function linesOf(rest: string, text: string): { lines: string[]; rest: string } {
  const all = (rest + text).split('\n');
  const tail = all.pop() ?? '';
  return { lines: all.filter((l) => l.trim() !== ''), rest: tail };
}

export type StreamEvent = { type: string; apiUrl: string; conclusion: string | null };

export function eventOf(line: string): StreamEvent | null {
  const [type = '', apiUrl = '', conclusion = ''] = line.split('\t');
  if (!type.startsWith('com.github.') || apiUrl === '') return null;
  return { type, apiUrl, conclusion: conclusion === '' ? null : conclusion };
}

// GitHub may deliver an event twice. A push names the pull request again, so
// only the same event inside this window is a repeat.
export const REPEAT_MS = 30_000;

export function isRepeat(seen: Map<string, number>, e: StreamEvent, now: number): boolean {
  for (const [k, at] of seen) if (now - at >= REPEAT_MS) seen.delete(k);
  const key = [e.type, e.apiUrl, e.conclusion ?? ''].join('\t');
  if (seen.has(key)) return true;
  seen.set(key, now);
  return false;
}

// A listener that ends this soon after it started, or before it attached,
// counts as failing to start.
export const EARLY_MS = 60_000;
export const EARLY_LIMIT = 3;
const RESTART_MS = [5000, 30_000];
// How long a pull request, or the account, polls before trying again.
export const PULL_RETRY_MS = 30 * 60_000;
export const ACCOUNT_RETRY_MS = 60 * 60_000;

export type Ended =
  | { kind: 'restart'; after: number; earlyExits: number }
  | { kind: 'poll'; why: string; scope: 'account' | 'pull'; after: number };

// What follows a listener that ended on its own: `failure` is why it could not
// start, `stderr` what gh said.
export function endedOf(how: {
  failure: string | null;
  stderr: string;
  ranMs: number;
  isAttached: boolean;
  earlyExits: number;
}): Ended {
  const said = `${how.failure ?? ''}\n${how.stderr}`;
  if (said.includes('ENOENT')) {
    return { kind: 'poll', why: 'gh was not found', scope: 'account', after: ACCOUNT_RETRY_MS };
  }
  if (said.includes('unknown command "event"')) {
    const why = 'this gh has no `gh event` command';
    return { kind: 'poll', why, scope: 'account', after: ACCOUNT_RETRY_MS };
  }
  if (/not enabled/i.test(said)) {
    const why = 'Event Streams is not enabled for this account';
    return { kind: 'poll', why, scope: 'account', after: ACCOUNT_RETRY_MS };
  }
  if (/\b422\b/.test(said)) {
    const why = 'GitHub refused the subscription (HTTP 422)';
    return { kind: 'poll', why, scope: 'pull', after: PULL_RETRY_MS };
  }
  const isEarly = !how.isAttached || how.ranMs < EARLY_MS;
  const earlyExits = isEarly ? how.earlyExits + 1 : 0;
  if (earlyExits >= EARLY_LIMIT) {
    const line = how.stderr.trim().split('\n').at(-1) ?? '';
    const why = `the event stream kept ending${line === '' ? '' : ` (${line.slice(0, 120)})`}`;
    return { kind: 'poll', why, scope: 'pull', after: PULL_RETRY_MS };
  }
  const after = earlyExits >= 2 ? RESTART_MS[1] : RESTART_MS[0];
  return { kind: 'restart', after: after ?? 5000, earlyExits };
}
