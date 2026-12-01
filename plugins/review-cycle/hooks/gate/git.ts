// Git reads the gate makes, through a `Git` the hook supplies (`gitOf` in
// state/engine.ts), so they run under plain tests.

import {
  CONFIG_PATH,
  EMPTY_TREE,
  EXCLUDES,
  coverage,
  ignoresOf,
  type Review,
  type Row,
} from '../review/witness';
import type { Classification } from '../shell/command';
import { parseReflog, REFLOG_FORMAT, type Entry } from './attribution';

export type Run = { exitCode: number; stdout: string; stderr: string };
export type Git = (
  argv: string[],
  opts?: { cwd?: string; env?: Record<string, string>; stdin?: string },
) => Promise<Run>;

// A repository by its working tree and by the object store its worktrees share.
export type Repo = { top: string; common: string };

export function sha(s: string): string | null {
  const t = s.trim();
  return /^[a-f0-9]{40}$/.test(t) ? t : null;
}

export function firstLine(s: string): string {
  return s.trim().split('\n')[0] ?? '';
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// The repository at `dir` (or the given cwd), 'none' when there is none, and
// a throw when git could not say.
export async function repoAt(git: Git, dir: string | null, cwd?: string): Promise<Repo | 'none'> {
  const argv = ['git', ...(dir === null ? [] : ['-C', dir])];
  const r = await git(
    [...argv, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'],
    cwd === undefined ? {} : { cwd },
  );
  if (r.exitCode === 0) {
    const [top, common] = r.stdout.trim().split('\n');
    if (top && common) return { top, common };
  }
  if (/not a git repository/i.test(r.stderr)) return 'none';
  throw new Error(`git rev-parse failed: ${firstLine(r.stderr) || `exit ${r.exitCode}`}`);
}

// HEAD's commit, or EMPTY_TREE on an unborn branch or when HEAD names a
// missing object; a throw when git failed.
export async function headOf(git: Git, root: string): Promise<string> {
  const r = await git(['git', 'rev-parse', '--verify', '-q', 'HEAD^{commit}'], { cwd: root });
  if (r.exitCode === 0) {
    const head = sha(r.stdout);
    if (head) return head;
  }
  if (r.exitCode === 1 && r.stdout.trim() === '') return EMPTY_TREE;
  throw new Error(`git rev-parse HEAD failed: ${firstLine(r.stderr) || `exit ${r.exitCode}`}`);
}

// The trees git holds among `ids`, and git's warning, if it printed one. One
// --batch-check answers per id and exits non-zero only for an unusable
// repository; `cat-file -e` fails differently by case (measured on git 2.56.1,
// CPL-529). No lazy fetch: a partial clone would ask its remote for each.
export async function heldTrees(
  git: Git,
  root: string,
  ids: readonly string[],
): Promise<{ held: Set<string>; warning: string | null }> {
  if (ids.length === 0) return { held: new Set(), warning: null };
  const r = await git(['git', 'cat-file', '--batch-check'], {
    cwd: root,
    env: { GIT_NO_LAZY_FETCH: '1' },
    stdin: `${ids.join('\n')}\n`,
  });
  if (r.exitCode !== 0) {
    throw new Error(`git cat-file failed: ${firstLine(r.stderr) || `exit ${r.exitCode}`}`);
  }
  const held = new Set<string>();
  for (const line of r.stdout.split('\n')) {
    const [id, type] = line.split(' ');
    if (id && type === 'tree') held.add(id);
  }
  return { held, warning: firstLine(r.stderr) || null };
}

export const failure = (step: string, r: Run): string =>
  `${step}: ${firstLine(r.stderr) || `exit ${r.exitCode}`}`;

// The merge base of `tip` with each remote's copy of branch `name`, one per
// copy that shares its history. A push and a review both read the branch's
// start from these.
export async function defaultBases(
  git: Git,
  root: string,
  tip: string,
  name: string,
): Promise<{ bases: string[] } | { failed: string }> {
  const r = await git(['git', 'for-each-ref', '--format=%(objectname)', `refs/remotes/*/${name}`], {
    cwd: root,
  });
  if (r.exitCode !== 0) return { failed: failure('git for-each-ref', r) };
  return basesWith(
    git,
    root,
    tip,
    r.stdout.split('\n').map((line) => sha(line)),
  );
}

// The merge base of `tip` with each of `copies` that shares its history.
export async function basesWith(
  git: Git,
  root: string,
  tip: string,
  copies: readonly (string | null)[],
): Promise<{ bases: string[] } | { failed: string }> {
  const bases: string[] = [];
  for (const copy of new Set(copies)) {
    if (copy === null) continue;
    const mb = await git(['git', 'merge-base', tip, copy], { cwd: root });
    // Exit 1 with nothing printed: the two share no history.
    if (mb.exitCode === 1 && mb.stdout.trim() === '' && mb.stderr.trim() === '') continue;
    const base = mb.exitCode === 0 ? sha(mb.stdout) : null;
    if (base === null) return { failed: failure('git merge-base', mb) };
    bases.push(base);
  }
  return { bases };
}

// Default branch names to try, most likely first: the HEAD of the remote this
// branch pushes to, origin's, any other remote's, then main and master.
async function defaultNames(git: Git, root: string): Promise<string[]> {
  const branch = await git(['git', 'symbolic-ref', '-q', 'HEAD'], { cwd: root });
  if (branch.exitCode > 1) throw new Error(failure('git symbolic-ref', branch));
  let pushRemote = '';
  if (branch.exitCode === 0) {
    const r = await git(
      ['git', 'for-each-ref', '--format=%(push:remotename)', branch.stdout.trim()],
      {
        cwd: root,
      },
    );
    if (r.exitCode !== 0) throw new Error(failure('git for-each-ref', r));
    pushRemote = r.stdout.trim();
  }
  const heads = await git(
    ['git', 'for-each-ref', '--format=%(refname)%09%(symref)', 'refs/remotes/*/HEAD'],
    { cwd: root },
  );
  if (heads.exitCode !== 0) throw new Error(failure('git for-each-ref', heads));
  const named: { remote: string; name: string }[] = [];
  for (const line of heads.stdout.split('\n')) {
    const m = /^refs\/remotes\/(.+)\/HEAD\trefs\/remotes\/\1\/(.+)$/.exec(line.trim());
    if (m?.[1] && m[2]) named.push({ remote: m[1], name: m[2] });
  }
  const rank = (remote: string) => (remote === pushRemote ? 0 : remote === 'origin' ? 1 : 2);
  named.sort((a, b) => rank(a.remote) - rank(b.remote));
  return [...new Set([...named.map((n) => n.name), 'main', 'master'])];
}

export const NO_REVIEW_BASE =
  'no remote copy of a default branch shares history with HEAD (no remote HEAD names one, and no main or master), so a review shows every file; `git remote set-head origin --auto` names it';

// Where HEAD left the default branch, which a review shows from: the newest
// merge base with any remote's copy of the first name in defaultNames that
// has one, or the empty tree, with why, when none does. A push reads its
// target's own default branch (push-coverage.ts), so the two can differ when
// remotes name different defaults; the push then refuses what this left out.
export async function reviewBaseRead(
  git: Git,
  root: string,
): Promise<{ base: string; fallback: string | null }> {
  const head = await headOf(git, root);
  if (head === EMPTY_TREE) return { base: EMPTY_TREE, fallback: null };
  for (const name of await defaultNames(git, root)) {
    const found = await defaultBases(git, root, head, name);
    if ('failed' in found) throw new Error(found.failed);
    let newest: { base: string; ahead: number } | null = null;
    for (const base of new Set(found.bases)) {
      const count = await git(['git', 'rev-list', '--count', `${base}..${head}`], { cwd: root });
      const ahead = Number(count.stdout.trim());
      if (count.exitCode !== 0 || !Number.isInteger(ahead)) {
        throw new Error(failure('git rev-list --count', count));
      }
      if (newest === null || ahead < newest.ahead) newest = { base, ahead };
    }
    if (newest !== null) return { base: newest.base, fallback: null };
  }
  return { base: EMPTY_TREE, fallback: NO_REVIEW_BASE };
}

export async function reviewBase(git: Git, root: string): Promise<string> {
  const { base } = await reviewBaseRead(git, root);
  return base;
}

export async function treeOf(git: Git, root: string, commit: string): Promise<string | null> {
  if (commit === EMPTY_TREE) return EMPTY_TREE;
  const r = await git(['git', 'rev-parse', `${commit}^{tree}`], { cwd: root });
  return r.exitCode === 0 ? sha(r.stdout) : null;
}

// The config is read from the tree being judged, not the working tree: an
// `ignore` entry counts only once it is part of what gets reviewed.
async function pathspecs(git: Git, root: string, tree: string): Promise<string[]> {
  const r = await git(['git', 'show', `${tree}:${CONFIG_PATH}`], { cwd: root });
  return ['.', ...EXCLUDES, ...ignoresOf(r.exitCode === 0 ? r.stdout : null)];
}

function nulList(out: string): string[] {
  return out.split('\0').filter(Boolean);
}

// Paths that differ between two trees and need review: the excludes and
// `ignore` patterns applied, the config always included.
export async function reviewablePaths(
  git: Git,
  root: string,
  from: string,
  to: string,
): Promise<string[] | null> {
  const base = ['git', 'diff-tree', '-r', '-z', '--no-renames', '--name-only', from, to, '--'];
  const main = await git([...base, ...(await pathspecs(git, root, to))], { cwd: root });
  const cfg = await git([...base, CONFIG_PATH], { cwd: root });
  if (main.exitCode !== 0 || cfg.exitCode !== 0) return null;
  return [...new Set([...nulList(main.stdout), ...nulList(cfg.stdout)])];
}

// Runs one step and names it in any failure: git's own first error line, or
// the runner's reason when it could not run the step at all (a timeout).
async function must(name: string, run: Promise<Run>): Promise<Run> {
  let r: Run;
  try {
    r = await run;
  } catch (error) {
    throw new Error(`${name} failed: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
  if (r.exitCode !== 0)
    throw new Error(`${name} failed: ${firstLine(r.stderr) || `exit ${r.exitCode}`}`);
  return r;
}

// A tree built in a scratch copy of the index, so the real index is never
// touched. `prepare` stages into it; its commands see GIT_INDEX_FILE.
async function scratchTree(
  git: Git,
  root: string,
  prepare: (env: Record<string, string>) => Promise<void>,
): Promise<string> {
  const mk = await must('mktemp', git(['mktemp'], { cwd: root }));
  const scratch = mk.stdout.trim();
  if (!scratch) throw new Error('mktemp printed no path');
  const env = { GIT_INDEX_FILE: scratch };
  try {
    const idx = await must(
      'git rev-parse --git-path index',
      git(['git', 'rev-parse', '--path-format=absolute', '--git-path', 'index'], { cwd: root }),
    );
    await must(
      'copying the index',
      git(
        [
          'sh',
          '-c',
          'if [ -f "$1" ]; then cp "$1" "$2"; else rm -f "$2"; fi',
          'sh',
          idx.stdout.trim(),
          scratch,
        ],
        { cwd: root },
      ),
    );
    await prepare(env);
    const wt = await must('git write-tree', git(['git', 'write-tree'], { cwd: root, env }));
    const tree = sha(wt.stdout);
    if (tree === null) {
      throw new Error(`git write-tree printed no tree id: ${firstLine(wt.stdout) || '(nothing)'}`);
    }
    return tree;
  } finally {
    try {
      await git(['rm', '-f', scratch], { cwd: root });
    } catch {
      // A leftover temp file does not change the verdict.
    }
  }
}

export async function worktreeTree(git: Git, root: string): Promise<string> {
  return scratchTree(git, root, async (env) => {
    await must('git add -A', git(['git', 'add', '-A'], { cwd: root, env }));
  });
}

// The tree the command's commit would record: the index after replaying its
// `git add`s, plus `add -u` for `commit -a`.
export async function prospectTree(
  git: Git,
  root: string,
  cls: Extract<Classification, { kind: 'gated' }>,
): Promise<string> {
  return scratchTree(git, root, async (env) => {
    for (const argv of cls.adds) {
      await must('git add', git(['git', '-C', cls.dir, ...argv], { env }));
    }
    if (!cls.commit?.all) return;
    await must('git add -u', git(['git', ...cls.commit.config, 'add', '-u'], { cwd: root, env }));
  });
}

export type Coverage = { rows: Row[]; unread: number };

// Coverage of the paths `to` changes against `from`. `unread` counts reviewed
// trees git could not compare, which then cover nothing.
export async function coverageOf(
  git: Git,
  root: string,
  from: string,
  to: string,
  reviews: readonly Review[],
): Promise<Coverage | null> {
  const changed = await reviewablePaths(git, root, from, to);
  if (changed === null) return null;
  return coverageAt(git, root, changed, to, reviews);
}

// Coverage of `changed`, each as `to` holds it.
export async function coverageAt(
  git: Git,
  root: string,
  changed: readonly string[],
  to: string,
  reviews: readonly Review[],
): Promise<Coverage> {
  if (changed.length === 0) return { rows: [], unread: 0 };
  // A review shown none of the changed paths covers none of them, so its trees
  // need no comparing.
  const shown = new Set(changed);
  const relevant = reviews.filter((r) => r.reviewedPaths.some((p) => shown.has(p)));
  let unread = 0;
  const differing = new Map<string, Set<string>>();
  for (const tree of new Set(relevant.flatMap((r) => r.trees))) {
    // Changed paths are literal file names here, never pathspec magic.
    const d = await git(
      [
        'git',
        '--literal-pathspecs',
        'diff-tree',
        '-r',
        '-z',
        '--no-renames',
        '--name-only',
        tree,
        to,
        '--',
        ...changed,
      ],
      { cwd: root },
    );
    if (d.exitCode === 0) differing.set(tree, new Set(nulList(d.stdout)));
    else unread++;
  }
  return { rows: coverage(changed, relevant, differing), unread };
}

// HEAD's parent's tree; the caller has already resolved HEAD to a commit.
export async function parentTree(git: Git, root: string): Promise<string | null> {
  const p = await git(['git', 'rev-parse', '--verify', '-q', 'HEAD^'], { cwd: root });
  return p.exitCode === 0 ? treeOf(git, root, p.stdout.trim()) : EMPTY_TREE;
}

export type Refs = Map<string, string>;

// Remote-tracking refs by name. Symbolic refs are left out: their reflog does
// not follow the ref they point at.
export async function remoteRefs(git: Git, root: string): Promise<Refs> {
  const r = await git(
    ['git', 'for-each-ref', '--format=%(objectname)%09%(symref)%09%(refname)', 'refs/remotes'],
    { cwd: root },
  );
  if (r.exitCode !== 0) {
    throw new Error(`git for-each-ref failed: ${firstLine(r.stderr) || `exit ${r.exitCode}`}`);
  }
  const refs: Refs = new Map();
  for (const line of r.stdout.split('\n')) {
    const [id, symref, name] = line.split('\t');
    if (id && name && !symref) refs.set(name, id);
  }
  return refs;
}

// The reflog entries the command added to `ref`, newest first: the entries
// after the one that set its starting value `was`. A fresh clone logs nothing
// before a ref's first move, so a log that never reaches `was` is all new. A
// ref the command created stops at `remote: renamed`: a renamed remote keeps
// the old remote's entries below that line. At most 50 are read.
async function reflogSince(
  git: Git,
  root: string,
  ref: string,
  was: string | undefined,
): Promise<{ id: string; message: string }[]> {
  const r = await git(['git', 'log', '-g', '-n', '50', '--format=%H %gs', ref, '--'], {
    cwd: root,
  });
  if (r.exitCode !== 0) {
    throw new Error(`git log -g ${ref} failed: ${firstLine(r.stderr) || `exit ${r.exitCode}`}`);
  }
  const entries: { id: string; message: string }[] = [];
  for (const line of r.stdout.split('\n')) {
    const space = line.indexOf(' ');
    if (space === -1) break;
    const id = line.slice(0, space);
    const message = line.slice(space + 1);
    if (id === was) break;
    if (was === undefined && message.startsWith('remote: renamed ')) break;
    entries.push({ id, message });
  }
  return entries;
}

// Remote-tracking refs a push moved, by name, and the commit the latest push
// set: git logs those moves as `update by push`, and a fetch after it can move
// the ref on. A push that updates no remote-tracking ref, deletes one, or
// leaves no reflog is not seen.
export async function pushedRefs(
  git: Git,
  root: string,
  before: Refs,
  after: Refs,
): Promise<{ name: string; id: string }[]> {
  const pushed: { name: string; id: string }[] = [];
  for (const [ref, id] of after) {
    if (before.get(ref) === id) continue;
    const log = await reflogSince(git, root, ref, before.get(ref));
    const push = log.find((e) => e.message.startsWith('update by push'));
    if (push) pushed.push({ name: ref.slice('refs/remotes/'.length), id: push.id });
  }
  return pushed;
}

// HEAD's newest `n` reflog entries, newest first. git cannot read it while
// HEAD is unborn, so callers skip it then.
export async function headLog(git: Git, root: string, n: number): Promise<Entry[]> {
  const r = await git(
    ['git', 'log', '-g', '-n', String(n), '--date=raw', `--format=${REFLOG_FORMAT}`, 'HEAD', '--'],
    { cwd: root },
  );
  if (r.exitCode !== 0) {
    throw new Error(`git log -g HEAD failed: ${firstLine(r.stderr) || `exit ${r.exitCode}`}`);
  }
  return parseReflog(r.stdout);
}

// How many entries HEAD's reflog holds. While HEAD is unborn git will not
// read it, so the log file's entries are counted instead, skipping the ones
// that record a deletion (a null new id), as `rev-list -g` does. A reftable
// repository keeps no such file, so an unborn HEAD there cannot be counted.
export async function headLogCount(git: Git, root: string, unborn: boolean): Promise<number> {
  if (!unborn) {
    const r = await git(['git', 'rev-list', '-g', '--count', 'HEAD'], { cwd: root });
    const n = Number(r.stdout.trim());
    if (r.exitCode !== 0 || !Number.isInteger(n)) {
      throw new Error(`git rev-list -g failed: ${firstLine(r.stderr) || `exit ${r.exitCode}`}`);
    }
    return n;
  }
  const p = await git(['git', 'rev-parse', '--path-format=absolute', '--git-path', 'logs/HEAD'], {
    cwd: root,
  });
  const path = p.stdout.trim();
  if (p.exitCode !== 0 || !path) {
    throw new Error(`git rev-parse failed: ${firstLine(p.stderr) || `exit ${p.exitCode}`}`);
  }
  const count = await git([
    'sh',
    '-c',
    // awk counts, so a file it cannot read fails the call rather than counting 0.
    'if [ -f "$1" ]; then awk \'$2 ~ /^[0-9a-f]+$/ && $2 !~ /^0+$/ { n++ } END { print n + 0 }\' "$1"; else echo none; fi',
    'sh',
    path,
  ]);
  const out = count.stdout.trim();
  if (out === 'none') {
    const exists = await git(['git', 'reflog', 'exists', 'HEAD'], { cwd: root });
    if (exists.exitCode === 0) throw new Error("HEAD's reflog cannot be read while HEAD is unborn");
    return 0;
  }
  const n = Number(out);
  if (count.exitCode !== 0 || !Number.isInteger(n)) {
    throw new Error(
      `counting ${path} failed: ${firstLine(count.stderr) || `exit ${count.exitCode}`}`,
    );
  }
  return n;
}

// A digest of HEAD and every reviewable change against it, blob ids included:
// equal digests mean nothing a reviewer should see has moved.
export async function snapshotOf(
  git: Git,
  root: string,
  head: string,
  tree: string,
): Promise<string | null> {
  const base = ['git', 'diff-tree', '-r', '--no-renames', '--raw', head, tree, '--'];
  const main = await git([...base, ...(await pathspecs(git, root, tree))], { cwd: root });
  const cfg = await git([...base, CONFIG_PATH], { cwd: root });
  if (main.exitCode !== 0 || cfg.exitCode !== 0) return null;
  const bytes = new TextEncoder().encode(`${head}\n${main.stdout}${cfg.stdout}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}
