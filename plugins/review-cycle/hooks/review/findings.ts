// What a finished review found, as the JSONL `tm import --findings` reads.
// Pure. tm refuses a file whole for one field its state does not take or one
// value it does not, so a finding it would refuse is left out and counted.

import { fieldOf, findingOf, linesUnder, reviewersOf } from './cycles';
import { pathOf, type NewEntry } from './ledger/ledger';

type Settled =
  | { state: 'open' | 'fixed'; reason?: never }
  | { state: 'accepted' | 'rebutted'; reason: string };

export type Found = Readonly<
  {
    text: string;
    path: string;
    lines: { first: number; last: number } | null;
    reviewers: readonly string[];
  } & Settled
>;

// `path:line — issue (source, side, iteration N)`, as the review skill's
// Phase 9 writes a finding; the path in backticks or not, the line optional.
const BULLET = /^\s*-\s+`?([^\s`:]+)(?::(\d+)(?:-(\d+))?)?`?\s+[—–-]\s+(.+?)\s*\([^()]*\)\s*$/;

function bulletOf(line: string, settled: Settled): Found | null {
  const m = BULLET.exec(line);
  const [, path, from, to, text] = m ?? [];
  if (path === undefined || text === undefined) return null;
  const first = Number(from ?? 0);
  return {
    text,
    path,
    lines: first === 0 ? null : { first, last: Math.max(first, Number(to ?? first)) },
    reviewers: findingOf(line)?.legs ?? [],
    ...settled,
  };
}

// Measured on tm 0.7.0; its lines are 32-bit.
const TM_PATH = 256;
const TM_TEXT = 4000;
const TM_LINE = 2 ** 32 - 1;

// Rust, unlike JavaScript, counts U+0085 as a space, and its JSON takes no
// lone surrogate.
const isText = (s: string) => s.length <= TM_TEXT && !/\p{Cs}/u.test(s) && /[^\s\u0085]/.test(s);

// The finding as tm takes it, or null when it would refuse it.
function takenByTm(f: Found): Found | null {
  const path = pathOf(f.path.replace(/\/+$/, ''));
  if (typeof path !== 'string' || path.length > TM_PATH || path.includes('\\')) return null;
  if (![path, f.text, ...(f.reason === undefined ? [] : [f.reason])].every((t) => isText(t)))
    return null;
  const lines = f.lines !== null && f.lines.last <= TM_LINE ? f.lines : null;
  return { ...f, path, lines, reviewers: f.reviewers.filter((r) => r !== 'other') };
}

// A finding held at the ceiling waits for the user, so it is still open; any
// other deferral is right and left alone, which tm calls accepted. tm's own
// `deferred` needs an Issue that carries the finding.
function deferralOf(next: string | undefined): Settled {
  const reason = /^\s+reason:\s*(\S.*)$/.exec(next ?? '')?.[1]?.trim();
  if (reason === undefined || /^held at the ceiling/i.test(reason)) return { state: 'open' };
  return { state: 'accepted', reason };
}

function entryOf(e: NewEntry): Found {
  const settled: Settled =
    e.kind === 'question'
      ? { state: 'open' }
      : { state: e.kind === 'rebutted' ? 'rebutted' : 'accepted', reason: e.reason };
  return {
    text: e.finding,
    path: e.path,
    lines: e.line === null ? null : { first: e.line, last: e.line },
    reviewers: reviewersOf(e.source),
    ...settled,
  };
}

const keyOf = (path: string, text: string) => `${path}\0${text.replaceAll(/\s+/g, ' ')}`;

// The findings of a summary block and of what its cycle recorded in the
// ledger. `unread` counts what was left out: a bullet not written as Phase 9
// has it, and a finding tm would refuse.
export function findingsOf(
  text: string,
  recorded: readonly NewEntry[],
): { found: Found[]; unread: number } {
  const fixed = linesUnder(text, 'Findings fixed inline');
  const deferred = linesUnder(text, 'Findings deferred');
  const bullets = [
    ...fixed.map((line) => [line, { state: 'fixed' }] as const),
    ...deferred.map((line, i) => [line, deferralOf(deferred[i + 1])] as const),
  ].filter(([line]) => /^\s*-\s+(?!none\b|\.\.\.)/i.test(line));
  // A finding recorded again replaces its entry, as it does in the ledger. The
  // summary has the deferred ones, worded apart, so tm would hold each twice.
  const entries = new Map(recorded.map((e) => [keyOf(e.path, e.finding), e]));
  const told = [
    ...bullets.map(([line, settled]) => bulletOf(line, settled)),
    ...[...entries.values()].filter((e) => e.kind !== 'deferred').map((e) => entryOf(e)),
  ].map((f) => f && takenByTm(f));
  // tm takes the same text at the same path for one finding, whose later line
  // would change what the first one said.
  const found = new Map<string, Found>();
  for (const f of told) {
    if (f === null) continue;
    const key = keyOf(f.path, f.text);
    if (!found.has(key)) found.set(key, f);
  }
  return { found: [...found.values()], unread: told.filter((f) => f === null).length };
}

// The Issue the summary's `Issue:` line names, or null.
export function issueOf(text: string): string | null {
  return /^([A-Z][A-Z0-9]*-\d+)\b/.exec(fieldOf(text, 'Issue') ?? '')?.[1] ?? null;
}

export type Review = Readonly<{
  id: string;
  at: string;
  commit: string | null;
  issue: string | null;
}>;

export function recordOf(review: Review, found: readonly Found[]): string {
  const { id, at, commit, issue } = review;
  const head = { _type: 'review', id, at, ...(commit && { commit }), ...(issue && { issue }) };
  const lines = found.map((f) => ({
    _type: 'finding',
    text: f.text,
    places: [{ path: f.path, ...(f.lines && { lines: f.lines }) }],
    ...(f.reviewers.length > 0 && { reviewers: f.reviewers }),
    state: f.state,
    ...(f.reason !== undefined && { reason: f.reason }),
  }));
  return [head, ...lines].map((l) => `${JSON.stringify(l)}\n`).join('');
}
