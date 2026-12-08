// A diff's review tier, read through a `Git` the hook supplies.

import { nulList, reviewablePaths, type Git } from '../base/git';
import { tierOf, type Change, type Verdict } from './tier';

// The tier of the reviewable changes from `from` to the tree `to`, limited to
// `paths` when given. null for no change. Throws naming the git step that failed.
export async function readTier(
  git: Git,
  root: string,
  from: string,
  to: string,
  paths?: readonly string[],
): Promise<Verdict | null> {
  const scope = paths ?? (await reviewablePaths(git, root, from, to));
  if (scope === null) throw new Error('listing the changed paths failed');
  if (scope.length === 0) return null;
  const changes = await changesOf(git, root, from, to, scope);
  if (changes.length === 0)
    throw new Error(`git counted no lines in ${scope.length} changed paths`);
  const roots = await pluginRoots(git, root, to, scope);
  const attrs = await generatedOf(git, root, to, scope);
  const v = tierOf(changes, { roots, ...attrs });
  if (v === null) return null;
  return attrs.unread === null ? v : { ...v, reason: `${v.reason}; ${attrs.unread}` };
}

const whyOf = (r: { exitCode: number; stderr: string }): string => {
  const first = r.stderr.split('\n')[0] ?? '';
  return first === '' ? `exit ${r.exitCode}` : first;
};

async function run(git: Git, root: string, name: string, argv: string[]): Promise<string> {
  const r = await git(argv, { cwd: root });
  if (r.exitCode !== 0) throw new Error(`${name} failed: ${whyOf(r)}`);
  return r.stdout;
}

const count = (s: string | undefined): number | null =>
  s === undefined || s === '-' ? null : Number(s);

// numstat -z prints `added\tdeleted\tpath\0`, or for a rename
// `added\tdeleted\t\0from\0path\0`; a binary file's counts are `-`.
export function parseNumstat(out: string): Change[] {
  const parts = out.split('\0');
  const changes: Change[] = [];
  for (let i = 0; i < parts.length; i++) {
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(parts[i] ?? '');
    if (m === null) continue;
    const [added, deleted] = [count(m[1]), count(m[2])];
    if (m[3] !== '') {
      changes.push({ path: m[3] ?? '', added, deleted });
      continue;
    }
    const from = parts[++i];
    const path = parts[++i];
    if (from !== undefined && path !== undefined) changes.push({ path, from, added, deleted });
  }
  return changes;
}

function changesOf(
  git: Git,
  root: string,
  from: string,
  to: string,
  paths: readonly string[],
): Promise<Change[]> {
  const argv = ['git', '--literal-pathspecs', 'diff-tree', '-r', '-z', '--numstat', '-M'];
  return run(git, root, 'git diff-tree --numstat', [...argv, from, to, '--', ...paths]).then(
    parseNumstat,
  );
}

const MARKER = '.claude-plugin/plugin.json';
const markerIn = (dir: string): string => (dir === '' ? MARKER : `${dir}/${MARKER}`);

// Every directory above a changed path that holds `.claude-plugin/plugin.json`
// in `tree`, '' for its top.
async function pluginRoots(
  git: Git,
  root: string,
  tree: string,
  paths: readonly string[],
): Promise<string[]> {
  const dirs = new Set(['']);
  for (const p of paths) {
    const segs = p.split('/').slice(0, -1);
    for (let n = 1; n <= segs.length; n++) dirs.add(segs.slice(0, n).join('/'));
  }
  const argv = ['git', '--literal-pathspecs', 'ls-tree', '-z', '--name-only', tree, '--'];
  const out = await run(git, root, 'git ls-tree', [...argv, ...[...dirs].map((d) => markerIn(d))]);
  return nulList(out).map((m) => m.slice(0, -MARKER.length).replace(/\/$/, ''));
}

// The paths `tree`'s `.gitattributes` mark linguist-generated, and those it
// unmarks. A git without `check-attr --source` (before 2.40) reads none, and
// `unread` says so.
async function generatedOf(
  git: Git,
  root: string,
  tree: string,
  paths: readonly string[],
): Promise<{ generated: Set<string>; kept: Set<string>; unread: string | null }> {
  const argv = ['git', 'check-attr', '-z', '--source', tree, 'linguist-generated', '--'];
  const r = await git([...argv, ...paths], { cwd: root });
  const generated = new Set<string>();
  const kept = new Set<string>();
  if (r.exitCode !== 0) {
    return { generated, kept, unread: `.gitattributes not read (${whyOf(r)})` };
  }
  const parts = nulList(r.stdout);
  for (let i = 0; i + 2 < parts.length; i += 3) {
    const [path, , value] = [parts[i], parts[i + 1], parts[i + 2]];
    if (path === undefined) continue;
    if (value === 'set' || value === 'true') generated.add(path);
    else if (value === 'unset' || value === 'false') kept.add(path);
  }
  return { generated, kept, unread: null };
}
