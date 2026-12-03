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

// gh prints a line starting so on stderr each time the stream attaches
// (`Listening for events.`, `… on a new subscription.`). Nothing before an
// attach is replayed, so each one asks for a read.
export const isAttachLine = (line: string): boolean =>
  line.trimStart().startsWith('Listening for events');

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

const poll = (why: string, scope: 'account' | 'pull', after: number): Ended => ({
  kind: 'poll',
  why,
  scope,
  after,
});

// What follows a listener that ended on its own. `failure`: why the spawn
// itself was refused, before gh ran; `lines`: the last stderr lines of this
// attempt alone, so an earlier warning decides nothing; `exit`: how gh ended.
export function endedOf(how: {
  failure: string | null;
  lines: readonly string[];
  exit: { code: number | null; signal: string | null } | null;
  ranMs: number;
  isAttached: boolean;
  earlyExits: number;
}): Ended {
  if (how.failure !== null && /\bENOENT\b/.test(how.failure)) {
    return poll('gh was not found', 'account', ACCOUNT_RETRY_MS);
  }
  const said = how.lines.join('\n');
  if (/unknown command ["']event["'] for ["']gh["']/.test(said)) {
    return poll('this gh has no `gh event` command', 'account', ACCOUNT_RETRY_MS);
  }
  // gh 2.106.0's own wording; it names no HTTP status.
  if (/\bsubscriptions are (?:in preview and )?not enabled for this account\b/i.test(said)) {
    return poll('Event Streams is not enabled for this account', 'account', ACCOUNT_RETRY_MS);
  }
  if (/\bsubscriptions are only available on github\.com\b/i.test(said)) {
    return poll('Event Streams works on github.com only', 'account', ACCOUNT_RETRY_MS);
  }
  if (/^(?:gh: )?HTTP 422\b/m.test(said)) {
    return poll('GitHub refused the subscription (HTTP 422)', 'pull', PULL_RETRY_MS);
  }
  const isEarly = !how.isAttached || how.ranMs < EARLY_MS;
  const earlyExits = isEarly ? how.earlyExits + 1 : 0;
  if (earlyExits >= EARLY_LIMIT) {
    const ended = how.exit === null ? null : exitText(how.exit);
    const last = how.lines.at(-1) ?? how.failure ?? '';
    const parts = [ended, last.slice(0, 120)].filter((p) => p !== null && p !== '');
    const why = `the event stream kept ending${parts.length > 0 ? ` (${parts.join(': ')})` : ''}`;
    return poll(why, 'pull', PULL_RETRY_MS);
  }
  const after = earlyExits >= 2 ? RESTART_MS[1] : RESTART_MS[0];
  return { kind: 'restart', after: after ?? 5000, earlyExits };
}

const exitText = (exit: { code: number | null; signal: string | null }): string =>
  typeof exit.signal === 'string' ? `killed by ${exit.signal}` : `exit ${exit.code ?? '?'}`;
