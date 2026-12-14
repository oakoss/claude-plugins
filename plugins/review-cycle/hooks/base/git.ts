// Git reads the gate makes, through a `Git` the hook supplies (`gitOf` in
// engine.ts), so they run under plain tests.

import { CONFIG_PATH, EMPTY_TREE, EXCLUDES, ignoresOf } from './repo-config';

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
  const r = await named(
    'git rev-parse',
    git(
      [...argv, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'],
      cwd === undefined ? {} : { cwd },
    ),
  );
  if (r.exitCode === 0) {
    const [top, common] = r.stdout.trim().split('\n');
    if (top && common) return { top, common };
  }
  if (/not a git repository/i.test(r.stderr)) return 'none';
  throw stepFailed('git rev-parse', r);
}

// The branch checked out, or null on a detached HEAD; a throw when git failed.
export async function currentBranchOf(git: Git, root: string): Promise<string | null> {
  const r = await named(
    'git symbolic-ref HEAD',
    git(['git', 'symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: root }),
  );
  if (r.exitCode === 0) return r.stdout.trim() || null;
  if (r.exitCode === 1) return null;
  throw stepFailed('git symbolic-ref HEAD', r);
}

// HEAD's commit, or EMPTY_TREE on an unborn branch or when HEAD names a
// missing object; a throw when git failed.
export async function headOf(git: Git, root: string): Promise<string> {
  const r = await named(
    'git rev-parse HEAD',
    git(['git', 'rev-parse', '--verify', '-q', 'HEAD^{commit}'], { cwd: root }),
  );
  if (r.exitCode === 0) {
    const head = sha(r.stdout);
    if (head) return head;
  }
  if (r.exitCode === 1 && r.stdout.trim() === '') return EMPTY_TREE;
  throw stepFailed('git rev-parse HEAD', r);
}

// The tree `commit` holds, or null when git has no such commit; a throw when git failed.
export async function treeOf(git: Git, root: string, commit: string): Promise<string | null> {
  const rev = `${commit}^{tree}`;
  const r = await named(
    `git rev-parse ${rev}`,
    git(['git', 'rev-parse', '--verify', '-q', rev], { cwd: root }),
  );
  if (r.exitCode === 0) return sha(r.stdout) ?? null;
  if (r.exitCode === 1 && r.stdout.trim() === '') return null;
  throw stepFailed(`git rev-parse ${rev}`, r);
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
  const r = await must(
    'git cat-file',
    git(['git', 'cat-file', '--batch-check'], {
      cwd: root,
      env: { GIT_NO_LAZY_FETCH: '1' },
      stdin: `${ids.join('\n')}\n`,
    }),
  );
  const held = new Set<string>();
  for (const line of r.stdout.split('\n')) {
    const [id, type] = line.split(' ');
    if (id && type === 'tree') held.add(id);
  }
  return { held, warning: firstLine(r.stderr) || null };
}

// Why a git run failed: its first error line, or its exit code when it printed none.
export const reasonOf = (r: Pick<Run, 'exitCode' | 'stderr'>): string =>
  firstLine(r.stderr) || `exit ${r.exitCode}`;

// A step git ran and failed, named as a runner's rejection of it is.
export const stepFailed = (step: string, r: Pick<Run, 'exitCode' | 'stderr'>): StepFailed =>
  new StepFailed(step, reasonOf(r));

export const failure = (step: string, r: Pick<Run, 'exitCode' | 'stderr'>): string =>
  stepFailed(step, r).message;

// A step git ran cleanly whose output the gate cannot read.
const unreadable = (step: string, stdout: string): string =>
  `${step} printed ${JSON.stringify(firstLine(stdout))}, which the gate cannot read`;

// The merge base of `tip` with each remote's copy of branch `name`, one per
// copy that shares its history. A push and a review both read the branch's
// start from these.
export async function defaultBases(
  git: Git,
  root: string,
  tip: string,
  name: string,
): Promise<string[]> {
  const r = await must(
    'git for-each-ref',
    git(['git', 'for-each-ref', '--format=%(objectname)', `refs/remotes/*/${name}`], {
      cwd: root,
    }),
  );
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
): Promise<string[]> {
  const bases: string[] = [];
  for (const copy of new Set(copies)) {
    if (copy === null) continue;
    const mb = await named('git merge-base', git(['git', 'merge-base', tip, copy], { cwd: root }));
    // Exit 1 with nothing printed: the two share no history.
    if (mb.exitCode === 1 && mb.stdout.trim() === '' && mb.stderr.trim() === '') continue;
    if (mb.exitCode !== 0) throw stepFailed('git merge-base', mb);
    const base = sha(mb.stdout);
    if (base === null) throw new Error(unreadable('git merge-base', mb.stdout));
    bases.push(base);
  }
  return bases;
}

// Default branch names to try, most likely first: the HEAD of the remote this
// branch pushes to, origin's, any other remote's, then main and master.
async function defaultNames(git: Git, root: string): Promise<string[]> {
  const branch = await must(
    'git symbolic-ref',
    git(['git', 'symbolic-ref', '-q', 'HEAD'], { cwd: root }),
    noneIsAnswer,
  );
  let pushRemote = '';
  if (branch.exitCode === 0) {
    const r = await must(
      'git for-each-ref',
      git(['git', 'for-each-ref', '--format=%(push:remotename)', branch.stdout.trim()], {
        cwd: root,
      }),
    );
    pushRemote = r.stdout.trim();
  }
  const heads = await must(
    'git for-each-ref',
    git(['git', 'for-each-ref', '--format=%(refname)%09%(symref)', 'refs/remotes/*/HEAD'], {
      cwd: root,
    }),
  );
  const remoteDefaults: { remote: string; name: string }[] = [];
  for (const line of heads.stdout.split('\n')) {
    const m = /^refs\/remotes\/(.+)\/HEAD\trefs\/remotes\/\1\/(.+)$/.exec(line.trim());
    if (m?.[1] && m[2]) remoteDefaults.push({ remote: m[1], name: m[2] });
  }
  const rank = (remote: string) => (remote === pushRemote ? 0 : remote === 'origin' ? 1 : 2);
  remoteDefaults.sort((a, b) => rank(a.remote) - rank(b.remote));
  return [...new Set([...remoteDefaults.map((n) => n.name), 'main', 'master'])];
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
    let newest: { base: string; ahead: number } | null = null;
    for (const base of new Set(await defaultBases(git, root, head, name))) {
      const step = 'git rev-list --count';
      const count = await must(
        step,
        git(['git', 'rev-list', '--count', `${base}..${head}`], { cwd: root }),
      );
      const ahead = Number(count.stdout.trim());
      if (!Number.isInteger(ahead)) throw new TypeError(unreadable(step, count.stdout));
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

// The config is read from the tree being judged, not the working tree: an
// `ignore` entry counts only once it is part of what gets reviewed.
async function pathspecs(git: Git, root: string, tree: string): Promise<string[]> {
  const r = await git(['git', 'show', `${tree}:${CONFIG_PATH}`], { cwd: root });
  return ['.', ...EXCLUDES, ...ignoresOf(r.exitCode === 0 ? r.stdout : null)];
}

export function nulList(out: string): string[] {
  return out.split('\0').filter(Boolean);
}

// Paths that differ between two trees and need review: the excludes and
// `ignore` patterns applied, the config always included.
export async function reviewablePaths(
  git: Git,
  root: string,
  from: string,
  to: string,
  step = `listing what changed since ${from}`,
): Promise<string[]> {
  const base = ['git', 'diff-tree', '-r', '-z', '--no-renames', '--name-only', from, to, '--'];
  const specs = await named(step, pathspecs(git, root, to));
  const main = await must(step, git([...base, ...specs], { cwd: root }));
  const cfg = await must(step, git([...base, CONFIG_PATH], { cwd: root }));
  return [...new Set([...nulList(main.stdout), ...nulList(cfg.stdout)])];
}

// Names a step in its rejection, such as the runner's reason when it could
// not run the step at all (a timeout).
export async function named<T>(name: string, step: Promise<T>): Promise<T> {
  try {
    return await step;
  } catch (error) {
    // A step already named, by the runner or by its exit, is renamed, not
    // named twice; wrap one git run, so the step it renames is that run.
    const reason = error instanceof StepFailed ? error.reason : messageOf(error);
    throw new StepFailed(name, reason, { cause: error });
  }
}

export class StepFailed extends Error {
  constructor(
    readonly step: string,
    readonly reason: string,
    options?: ErrorOptions,
  ) {
    super(`${step} failed: ${reason}`, options);
  }
}

// git's options that take the next word as their value, before the subcommand.
const VALUED = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);

// The step a run is, by its command: `git <subcommand>` for git.
export function stepOf(argv: readonly string[]): string {
  const [command, ...rest] = argv;
  if (command !== 'git') return command ?? 'a command';
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i] ?? '';
    if (VALUED.has(word)) i++;
    else if (!word.startsWith('-')) return `git ${word}`;
  }
  return 'git';
}

// A Git whose runner rejections name the step they interrupted.
export function namedGit(git: Git): Git {
  return (argv, opts) => named(stepOf(argv), git(argv, opts));
}

// Runs one step and names it in any failure: git's own first error line, or
// the runner's reason.
export async function must(
  name: string,
  run: Promise<Run>,
  ok: (r: Run) => boolean = (r) => r.exitCode === 0,
): Promise<Run> {
  const r = await named(name, run);
  if (!ok(r)) throw stepFailed(name, r);
  return r;
}

// For the reads whose exit 1 means none: only an exit above it failed.
export const noneIsAnswer = (r: Run): boolean => r.exitCode <= 1;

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

export type Refs = Map<string, string>;

// Remote-tracking refs by name. Symbolic refs are left out: their reflog does
// not follow the ref they point at.
export async function remoteRefs(git: Git, root: string): Promise<Refs> {
  const r = await must(
    'git for-each-ref',
    git(
      ['git', 'for-each-ref', '--format=%(objectname)%09%(symref)%09%(refname)', 'refs/remotes'],
      {
        cwd: root,
      },
    ),
  );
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
  const r = await must(
    `git log -g ${ref}`,
    git(['git', 'log', '-g', '-n', '50', '--format=%H %gs', ref, '--'], { cwd: root }),
  );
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
): Promise<{ name: string; id: string; branch: string }[]> {
  const moved: { name: string; id: string }[] = [];
  for (const [ref, id] of after) {
    if (before.get(ref) === id) continue;
    const log = await reflogSince(git, root, ref, before.get(ref));
    const push = log.find((e) => e.message.startsWith('update by push'));
    if (push) moved.push({ name: ref.slice('refs/remotes/'.length), id: push.id });
  }
  if (moved.length === 0) return [];
  const r = await named('git remote', git(['git', 'remote'], { cwd: root }));
  const remotes = r.exitCode === 0 ? r.stdout.split('\n').filter(Boolean) : [];
  return moved.map((p) => ({ ...p, branch: branchOfTracking(p.name, remotes) }));
}

// The branch of a remote-tracking name (`team/origin/fix/x`), read against the
// remotes there are, the longest first, since a remote's name may hold a slash.
export function branchOfTracking(name: string, remotes: readonly string[]): string {
  const remote = remotes
    .filter((r) => name.startsWith(`${r}/`))
    .toSorted((a, b) => b.length - a.length)[0];
  return remote === undefined ? name.slice(name.indexOf('/') + 1) : name.slice(remote.length + 1);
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
