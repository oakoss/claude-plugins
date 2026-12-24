// The findings ledger: what earlier review cycles in a repository settled
// without fixing, carried into the next cycle's briefs so reviewers do not
// re-litigate it. Pure.
//
// A fixed finding is never an entry: the code changed, so raising it again
// means it came back. An entry leaves the ledger when a cycle resolves it, when
// its file is gone, or when newer entries push it past the cap. One settled
// longer ago than EXPIRY_DAYS reads as stale, so a cycle judges it again.

export const KINDS = ['deferred', 'rebutted', 'left-alone', 'question'] as const;
export type Kind = (typeof KINDS)[number];

export type Entry = {
  id: string;
  path: string;
  line: number | null;
  kind: Kind;
  finding: string;
  reason: string;
  source: string;
  // The path's blob in the working tree the latest cycle to carry it reviewed,
  // so a reader can tell whether the file changed since.
  blob: string;
  // When a cycle last settled it; carrying it forward does not move this.
  date: string;
  // The general rule the finding is an instance of, in words cycles reuse.
  class?: string;
};

export type NewEntry = Omit<Entry, 'id' | 'blob' | 'date'>;

// One repository's ledger as read. `unreadable` counts what this version could
// not write back unchanged, such as entries a newer version wrote; the next
// record drops them and says how many.
export type Stored = { entries: Entry[]; unreadable: number; updated: number };

// The store holds MAX_REPOS ledgers in 4 MiB of JSON. A byte budget, not an
// entry count: entries run near 470 bytes but can reach about 10 KB.
export const MAX_LEDGER_BYTES = 384 * 1024;
export const MAX_TEXT = 400;
export const MAX_PATH = 1024;
export const MAX_REPOS = 10;
export const EXPIRY_DAYS = 90;
export const PREFIX = 'ledger:';
export const MAX_CLASS = 60;
// A class settled on this many dates has recurred, and is proposed as a
// project rule once: on the record that brings it there.
export const RECUR_DATES = 2;

const ENTRY_KEYS = [
  'id',
  'path',
  'line',
  'kind',
  'finding',
  'reason',
  'source',
  'blob',
  'date',
  'class',
] as const;
const BLOB = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// The store refuses a key over 256 characters.
export const MAX_KEY = 256;

// FNV-1a from `basis`, as 8 hex digits.
function fnv(text: string, basis: number): string {
  let h = basis;
  for (const ch of text) {
    h ^= ch.codePointAt(0) ?? 0;
    h = Math.imul(h, 0x01_00_01_93) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

// A path too long for the store is keyed by its hash. `common` is absolute, so
// a hashed key (`#`) never equals a path's own.
export function keyOf(common: string): string {
  const key = `${PREFIX}${common}`;
  if (key.length <= MAX_KEY) return key;
  return `${PREFIX}${hashOf(common)}`;
}

export function hashOf(common: string): string {
  return `#${fnv(common, 0x81_1c_9d_c5)}${fnv(common, 0x05_0c_5d_1f)}`;
}

// The same finding at the same path gets the same id in every cycle.
export function entryId(path: string, finding: string): string {
  return fnv(`${path}\0${finding}`, 0x81_1c_9d_c5);
}

// Never cuts a surrogate pair in half.
function clip(s: string): string {
  const t = s.trim().replaceAll(/\s+/g, ' ');
  if (t.length <= MAX_TEXT) return t;
  const head = t.slice(0, MAX_TEXT - 1);
  return `${/[\uD800-\uDBFF]$/.test(head) ? head.slice(0, -1) : head}…`;
}

function isKind(k: unknown): k is Kind {
  return typeof k === 'string' && (KINDS as readonly string[]).includes(k);
}

function text(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v : null;
}

function normalPath(p: string): string {
  return p.trim().replace(/^(\.\/)+/, '');
}

// A path as git's changed-path list spells it, or why it is not one: Phase 3
// selects entries by that list, so any other spelling is never read back.
export function pathOf(v: unknown): string | { error: string } {
  if (typeof v !== 'string') return { error: 'path is required' };
  if (/\p{Cc}/u.test(v)) return { error: 'path holds a control character' };
  const p = normalPath(v);
  if (p === '') return { error: 'path is empty' };
  if (p.length > MAX_PATH) return { error: `path is over ${MAX_PATH} characters` };
  // Normalizing again must change nothing, or the stored path reads back as
  // another one.
  if (normalPath(p) !== p) return { error: `path starts or ends with whitespace: ${p}` };
  const segments = p.split(/[/\\]/);
  if (/^[A-Za-z]:/.test(p) || segments.some((s) => s === '' || s === '.' || s === '..')) {
    return { error: `path must be repository-relative, as git spells it: ${p}` };
  }
  return p;
}

// Invisible characters that make two classes that print alike differ. Joiners
// (U+200C, U+200D) and emoji tags stay: words and emoji need them.
const INVISIBLE = /[\u{AD}\u{200B}\u{2060}\u{FEFF}\u{202A}-\u{202E}\u{2066}-\u{2069}]/gu;

const normalClass = (s: string) =>
  s
    .replaceAll(INVISIBLE, '')
    .normalize('NFKC')
    .toLowerCase()
    .normalize('NFKC')
    .trim()
    .replaceAll(/\s+/g, ' ');

const codePoint = (ch: string) =>
  `U+${(ch.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`;

// Classes compare exactly. storedOf reads one back only if normalizing it
// again changes nothing, so an unstable form is refused here.
function classOf(v: unknown): string | { error: string } {
  if (typeof v !== 'string') return { error: 'class must be a string' };
  const control = /\p{Cc}/u.exec(v.replaceAll(/\s/g, ' '))?.[0];
  if (control) return { error: `class holds the control character ${codePoint(control)}` };
  const c = normalClass(v);
  if (normalClass(c) !== c) {
    return { error: `class does not normalize to a stable form: ${JSON.stringify(c)}` };
  }
  if (c === '') return { error: 'class is empty' };
  if (c.length > MAX_CLASS) return { error: `class is over ${MAX_CLASS} characters` };
  return c;
}

// One finding as the record tool takes it, or its first fault.
function newEntryOf(raw: unknown): NewEntry | { error: string } {
  const e = (raw ?? {}) as Record<string, unknown>;
  if (e.kind === 'fixed') {
    return {
      error:
        'a fixed finding is not recorded; pass the id of the entry it settled in `resolve` instead',
    };
  }
  if (!isKind(e.kind)) return { error: `kind must be one of ${KINDS.join(', ')}` };
  const path = pathOf(e.path);
  if (typeof path !== 'string') return path;
  const finding = text(e.finding);
  const reason = text(e.reason);
  const source = text(e.source);
  if (!finding || !reason || !source) {
    return { error: 'finding, reason and source are all required' };
  }
  const line = e.line ?? null;
  if (line !== null && !(Number.isSafeInteger(line) && (line as number) > 0)) {
    return { error: 'line must be a positive integer' };
  }
  const cls = e.class === undefined ? undefined : classOf(e.class);
  if (typeof cls === 'object') return cls;
  return {
    path,
    line: line as number | null,
    kind: e.kind,
    finding: clip(finding),
    reason: clip(reason),
    source: clip(source),
    ...(cls !== undefined && { class: cls }),
  };
}

// A stored entry, or null unless this version would write it back exactly as
// stored: every key known, every value one the record tool produces.
function storedEntryOf(raw: unknown): Entry | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (Object.keys(r).some((k) => !(ENTRY_KEYS as readonly string[]).includes(k))) return null;
  const n = newEntryOf(r);
  if ('error' in n) return null;
  const { blob, date } = r;
  if (typeof blob !== 'string' || !BLOB.test(blob)) return null;
  if (typeof date !== 'string' || !DATE.test(date)) return null;
  const e: Entry = { id: entryId(n.path, n.finding), ...n, blob, date };
  return ENTRY_KEYS.every((k) => e[k] === r[k]) ? e : null;
}

// The `updated` stamp of any stored value, ledger or not, so pruning orders a
// ledger this version cannot read by when it was written.
export function updatedOf(value: unknown): number {
  const u = (value as { updated?: unknown } | null | undefined)?.updated;
  return typeof u === 'number' ? u : 0;
}

// Whatever the store holds under one repository's key.
export function storedOf(value?: unknown): Stored {
  if (value === undefined) return { entries: [], unreadable: 0, updated: 0 };
  const updated = updatedOf(value);
  const v = (value ?? {}) as { entries?: unknown; updated?: unknown };
  const known = new Set(['entries', 'updated']);
  if (
    typeof value !== 'object' ||
    value === null ||
    !Array.isArray(v.entries) ||
    typeof v.updated !== 'number' ||
    Object.keys(value).some((k) => !known.has(k))
  ) {
    // Every entry is lost with the ledger around it, so each one counts.
    const lost = Array.isArray(v.entries) ? v.entries.length : 0;
    return { entries: [], unreadable: Math.max(1, lost), updated };
  }
  const entries: Entry[] = [];
  const ids = new Set<string>();
  let unreadable = 0;
  for (const raw of v.entries) {
    const e = storedEntryOf(raw);
    if (e && !ids.has(e.id)) {
      ids.add(e.id);
      entries.push(e);
    } else {
      unreadable++;
    }
  }
  return { entries, unreadable, updated };
}

// `keep` carries entries a cycle settled again unchanged: each is stamped with
// its file as that cycle reviewed it, and its date stays. `move` does the same
// for one whose code moved to another file, under that file's path.
export type Move = { id: string; path: string; line: number | null };
export type Recording = { add: NewEntry[]; resolve: string[]; keep: string[]; move: Move[] };

const isId = (r: unknown): r is string => typeof r === 'string' && /^[0-9a-f]{8}$/.test(r);

// Exactly the label Phase 6 gives a deferral, however quoted; any other wording
// is another reason. Only a record refuses: stored ones must stay readable.
const BELOW_BAR = /^[^\p{L}]*below[- ]the[- ]bar(?!\p{L})/iu;

export function isBelowBar(e: Pick<NewEntry, 'kind' | 'reason'>): boolean {
  return e.kind === 'deferred' && BELOW_BAR.test(e.reason);
}

function ids(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((r) => isId(r));
}

function moveOf(raw: unknown): Move | { error: string } {
  const m = (raw ?? {}) as Record<string, unknown>;
  if (!isId(m.id)) return { error: 'id must be an entry id' };
  const path = pathOf(m.path);
  if (typeof path !== 'string') return path;
  const line = m.line ?? null;
  if (line !== null && !(Number.isSafeInteger(line) && (line as number) > 0)) {
    return { error: 'line must be a positive integer' };
  }
  return { id: m.id, path, line: line as number | null };
}

// The record tool's input, whole or not at all: a batch half-written is
// harder to read back than one refused with its first fault named.
export function parseRecord(input: unknown): Recording | { error: string } {
  const i = (input ?? {}) as {
    entries?: unknown;
    resolve?: unknown;
    keep?: unknown;
    move?: unknown;
  };
  const rawEntries = i.entries ?? [];
  const rawResolve = i.resolve ?? [];
  const rawKeep = i.keep ?? [];
  const rawMove = i.move ?? [];
  if (!Array.isArray(rawEntries)) return { error: '`entries` must be an array' };
  if (!ids(rawResolve)) return { error: '`resolve` must be an array of entry ids' };
  if (!ids(rawKeep)) return { error: '`keep` must be an array of entry ids' };
  if (!Array.isArray(rawMove)) return { error: '`move` must be an array' };
  const add: NewEntry[] = [];
  for (const [n, raw] of rawEntries.entries()) {
    const e = newEntryOf(raw);
    if ('error' in e) return { error: `entries[${n}]: ${e.error}` };
    add.push(e);
  }
  const below = add.flatMap((e, n) => (isBelowBar(e) ? [n] : []));
  if (below.length > 0) {
    return {
      error: `entries[${below.join(', ')}]: a finding below the bar is not recorded; list it under the summary's Findings deferred, side below, which counts it by leg, leave it out here, and pass a carried entry's id in \`resolve\``,
    };
  }
  const move: Move[] = [];
  for (const [n, raw] of rawMove.entries()) {
    const m = moveOf(raw);
    if ('error' in m) return { error: `move[${n}]: ${m.error}` };
    move.push(m);
  }
  if (add.length + rawResolve.length + rawKeep.length + move.length === 0) {
    return { error: 'nothing to record: pass `entries`, `keep`, `move` or `resolve`' };
  }
  return { add, resolve: rawResolve, keep: rawKeep, move };
}

export type Merged = {
  entries: Entry[];
  added: number;
  updated: number;
  resolved: number;
  kept: number;
  moved: number;
  // Kept entries whose file is gone from the working tree, and so dropped.
  gone: number;
  // Ids in `resolve`, `keep` or `move` that named no entry.
  unknown: string[];
  evicted: number;
};

// Resolves, moves, keeps, then adds, so a batch that resolves an entry and
// records the same finding again keeps the new one. A moved entry replaces one
// with its finding at the new path, counted as updated. A touched entry goes to the newest end, so
// eviction takes what no cycle has touched longest. `blobs` must hold every
// added and moved path; a kept entry whose path it lacks is gone.
export function merge(
  existing: Entry[],
  rec: Recording,
  blobs: ReadonlyMap<string, string>,
  date: string,
): Merged {
  const byId = new Map(existing.map((e) => [e.id, e]));
  const unknown: string[] = [];
  let resolved = 0;
  for (const id of rec.resolve) {
    if (byId.delete(id)) resolved++;
    else unknown.push(id);
  }
  let updated = 0;
  // Sources are read before any move lands, so one move's destination is
  // never taken for another's source.
  const sources = rec.move.map((m) => byId.get(m.id));
  const taken = new Set<string>();
  const landing: Entry[] = [];
  for (const [i, m] of rec.move.entries()) {
    const e = sources[i];
    if (!e || taken.has(m.id)) {
      unknown.push(m.id);
      continue;
    }
    const blob = blobs.get(m.path);
    if (blob === undefined) throw new Error(`no blob for ${m.path}`);
    taken.add(m.id);
    const id = entryId(m.path, e.finding);
    landing.push({ ...e, id, path: m.path, line: m.line, blob });
  }
  for (const id of taken) byId.delete(id);
  for (const e of landing) {
    if (byId.delete(e.id)) updated++;
    byId.set(e.id, e);
  }
  const moved = landing.length;
  let kept = 0;
  let gone = 0;
  for (const id of rec.keep) {
    const e = byId.get(id);
    if (!e) {
      unknown.push(id);
      continue;
    }
    byId.delete(id);
    const blob = blobs.get(e.path);
    if (blob === undefined) {
      gone++;
    } else {
      byId.set(id, { ...e, blob });
      kept++;
    }
  }
  let added = 0;
  for (const n of rec.add) {
    const blob = blobs.get(n.path);
    if (blob === undefined) throw new Error(`no blob for ${n.path}`);
    const id = entryId(n.path, n.finding);
    const cls = n.class ?? byId.get(id)?.class;
    if (byId.delete(id)) updated++;
    else added++;
    byId.set(id, { id, ...n, ...(cls !== undefined && { class: cls }), blob, date });
  }
  const all = [...byId.values()];
  const sizes = all.map((e) => utf8Bytes(JSON.stringify(e)) + 1);
  let size = sizes.reduce((n, s) => n + s, 0);
  let evicted = 0;
  while (evicted < all.length && size > MAX_LEDGER_BYTES) size -= sizes[evicted++] ?? 0;
  return {
    entries: all.slice(evicted),
    added,
    updated,
    resolved,
    kept,
    moved,
    gone,
    unknown,
    evicted,
  };
}

export function utf8Bytes(s: string): number {
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    n += c < 0x80 ? 1 : c < 0x8_00 ? 2 : c < 0x1_00_00 ? 3 : 4;
  }
  return n;
}

export function isStale(date: string, now: number): boolean {
  const [y, m, d] = date.split('-').map(Number);
  return now - Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1) > EXPIRY_DAYS * 86_400_000;
}

export function select(entries: Entry[], paths?: readonly string[]): Entry[] {
  if (paths === undefined) return entries;
  const want = new Set(paths.map((p) => normalPath(p)));
  return entries.filter((e) => want.has(e.path));
}

// The most one read returns, in characters of JSON; a file reviewed often holds
// dozens of entries, and a read loads every one into the reviewing session.
export const MAX_READ = 8000;

export type Ranked = { entries: Entry[]; matched: number; reopened: number };

// The entries whose finding, reason or class holds any of the query's words of three
// characters or more, those holding the most words first, then the newest, then
// the last recorded. A reader stops paging once entries stop bearing on the
// change, so the order has to put the closest first. No words keeps every entry.
// Every entry `reopen` holds comes back, query or not, ahead of all others so a
// reader that stops early still sees it, and counts as `reopened`, not `matched`.
export function ranked(
  entries: readonly Entry[],
  query = '',
  reopen: (e: Entry) => boolean = () => false,
): Ranked {
  const words = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}_.#/-]+/u)
    .map((w) => w.replaceAll(/^[.-]+|[.-]+$/g, ''))
    .filter((w) => w.length >= 3);
  const rows = entries.map((e, at) => {
    const text = `${e.finding} ${e.reason} ${e.class ?? ''}`.toLowerCase();
    const score = words.filter((w) => text.includes(w)).length;
    return { e, at, score, open: reopen(e) };
  });
  const kept = rows
    .filter((r) => r.open || words.length === 0 || r.score > 0)
    .toSorted(
      (a, b) =>
        Number(b.open) - Number(a.open) ||
        b.score - a.score ||
        b.e.date.localeCompare(a.e.date) ||
        b.at - a.at,
    );
  const reopened = kept.filter((r) => r.open).length;
  return { entries: kept.map((r) => r.e), matched: kept.length - reopened, reopened };
}

// The rows from `offset` whose JSON array fits in `max`, always at least one;
// `next` is where the following read starts, null when none remain.
export function paged<T>(
  rows: readonly T[],
  offset: number,
  max = MAX_READ,
): { rows: T[]; next: number | null } {
  const out: T[] = [];
  // The brackets, then each row and its comma (the last comma is the closing bracket).
  let size = 1;
  for (const [i, row] of rows.entries()) {
    if (i < offset) continue;
    const n = JSON.stringify(row).length + 1;
    if (out.length > 0 && size + n > max) return { rows: out, next: i };
    out.push(row);
    size += n;
  }
  return { rows: out, next: null };
}

// `git ls-tree -r -z` output as path to blob id.
export function blobsOf(lsTree: string): Map<string, string> {
  const blobs = new Map<string, string>();
  for (const rec of lsTree.split('\0')) {
    const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/s.exec(rec);
    if (m?.[1] && m[2]) blobs.set(m[2], m[1]);
  }
  return blobs;
}

// The other repositories' ledgers to drop so that, with this one, the store
// holds at most MAX_REPOS: the least recently updated go first.
export function staleKeys(
  ledgers: readonly { key: string; updated: number }[],
  keep: string,
): string[] {
  const others = ledgers.filter((l) => l.key !== keep).toSorted((a, b) => a.updated - b.updated);
  return others.slice(0, Math.max(0, others.length - (MAX_REPOS - 1))).map((l) => l.key);
}

function datesByClass(entries: readonly Entry[]): Map<string, Set<string>> {
  const by = new Map<string, Set<string>>();
  for (const e of entries) {
    if (e.class === undefined) continue;
    const dates = by.get(e.class) ?? new Set<string>();
    dates.add(e.date);
    by.set(e.class, dates);
  }
  return by;
}

// At most this many instances come with a proposal, the newest first.
export const MAX_INSTANCES = 5;

export type Proposal = {
  class: string;
  dates: number;
  instances: Pick<Entry, 'id' | 'path' | 'finding' | 'reason' | 'date'>[];
};

// The classes a record brought to RECUR_DATES dates. One already there before
// is not proposed again; one that fell below, as when its entries are resolved
// or settled again on one day, is proposed when it next reaches it.
export function recurring(before: readonly Entry[], after: readonly Entry[]): Proposal[] {
  const was = datesByClass(before);
  const out: Proposal[] = [];
  for (const [cls, dates] of datesByClass(after)) {
    if (dates.size < RECUR_DATES || (was.get(cls)?.size ?? 0) >= RECUR_DATES) continue;
    const instances = after
      .filter((e) => e.class === cls)
      .toSorted((a, b) => b.date.localeCompare(a.date))
      .slice(0, MAX_INSTANCES)
      .map(({ id, path, finding, reason, date }) => ({ id, path, finding, reason, date }));
    out.push({ class: cls, dates: dates.size, instances });
  }
  return out;
}

// The most characters of JSON the class list takes in a read's answer.
export const MAX_CLASSES_TEXT = 1500;

// The ledger's classes with their entry counts, most used first, so a cycle
// reuses a class's words whichever files it reviews; `omitted` counts those
// past MAX_CLASSES_TEXT.
export function classesOf(entries: readonly Entry[]): {
  classes: { class: string; entries: number }[];
  omitted: number;
} {
  const counts = new Map<string, number>();
  for (const e of entries) {
    if (e.class !== undefined) counts.set(e.class, (counts.get(e.class) ?? 0) + 1);
  }
  const all = [...counts]
    .map(([c, n]) => ({ class: c, entries: n }))
    .toSorted((a, b) => b.entries - a.entries || a.class.localeCompare(b.class));
  const classes = paged(all, 0, MAX_CLASSES_TEXT).rows;
  return { classes, omitted: all.length - classes.length };
}
