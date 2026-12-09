// A diff's review tier, read through a `Git` the hook supplies.

import { nulList, reviewablePaths, type Git } from '../base/git';
import { legsOf, type LegPick } from './reviewers';
import { changeKind, pathsOf, tierOf, type Change, type Facts, type Verdict } from './tier';

export type TierRead = Verdict & Readonly<{ legs: readonly LegPick[] }>;

// The tier of the reviewable changes from `from` to the tree `to`, limited to
// `paths` when given, and the legs it spawns. null for no change. Throws
// naming the git step that failed.
export async function readTier(
  git: Git,
  root: string,
  from: string,
  to: string,
  paths?: readonly string[],
): Promise<TierRead | null> {
  const scope = paths ?? (await reviewablePaths(git, root, from, to));
  if (scope === null) throw new Error('listing the changed paths failed');
  if (scope.length === 0) return null;
  const changes = await changesOf(git, root, from, to, scope);
  if (changes.length === 0) {
    throw new Error(`git counted no lines in ${scope.length} changed paths`);
  }
  const touched = changes.flatMap((c) => pathsOf(c));
  // A deleted or moved plugin or skill keeps its markers only in `from`.
  const before = await layoutOf(git, root, from, touched);
  const after = await layoutOf(git, root, to, touched);
  const attrs = await generatedOf(git, root, to, touched);
  const raw = await run(git, root, 'git diff-tree --raw', [
    'git',
    '--literal-pathspecs',
    'diff-tree',
    '-r',
    '-z',
    '--raw',
    from,
    to,
    '--',
    ...scope,
  ]);
  const facts: Facts = { layouts: [before, after], ...attrs, submodules: parseSubmodules(raw) };
  const v = tierOf(changes, facts);
  if (v === null) return null;
  const code = changes.filter((c) => changeKind(c, facts) === 'code').flatMap((c) => pathsOf(c));
  const reason = attrs.unread === null ? v.reason : `${v.reason}; ${attrs.unread}`;
  return { ...v, reason, legs: legsOf(code) };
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

const PLUGIN = '.claude-plugin/plugin.json';
const SKILL = 'SKILL.md';
const markIn = (dir: string, marker: string): string => (dir === '' ? marker : `${dir}/${marker}`);
const dirOf = (path: string, marker: string): string =>
  path.slice(0, -marker.length).replace(/\/$/, '');

// The plugin roots and skill directories git lists, from `ls-tree -z
// --name-only` over their marker files; '' for the tree's top.
export function parseLayout(out: string): { roots: string[]; skills: string[] } {
  const found = nulList(out);
  return {
    roots: found
      .filter((p) => p === PLUGIN || p.endsWith(`/${PLUGIN}`))
      .map((p) => dirOf(p, PLUGIN)),
    skills: found.filter((p) => p === SKILL || p.endsWith(`/${SKILL}`)).map((p) => dirOf(p, SKILL)),
  };
}

// Which directories above the touched paths are plugin roots or skills in `tree`.
async function layoutOf(
  git: Git,
  root: string,
  tree: string,
  paths: readonly string[],
): Promise<{ roots: string[]; skills: string[] }> {
  const dirs = new Set(['']);
  for (const p of paths) {
    const segs = p.split('/').slice(0, -1);
    for (let n = 1; n <= segs.length; n++) dirs.add(segs.slice(0, n).join('/'));
  }
  const marks = [...dirs].flatMap((d) => [markIn(d, PLUGIN), markIn(d, SKILL)]);
  const argv = ['git', '--literal-pathspecs', 'ls-tree', '-z', '--name-only', tree, '--'];
  return parseLayout(await run(git, root, 'git ls-tree', [...argv, ...marks]));
}

// The paths `diff-tree -z --raw` (no rename detection) shows as a gitlink,
// mode 160000, on either side: `:old new oldsha newsha status\0path\0`.
export function parseSubmodules(out: string): Set<string> {
  const parts = out.split('\0');
  const found = new Set<string>();
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [modes, path] = [parts[i] ?? '', parts[i + 1] ?? ''];
    if (/^:(?:160000 \S+|\S+ 160000) /.test(modes)) found.add(path);
  }
  return found;
}

// check-attr -z prints `path\0attribute\0value\0` for each path.
export function parseAttrs(out: string): { generated: Set<string>; kept: Set<string> } {
  const parts = nulList(out);
  const generated = new Set<string>();
  const kept = new Set<string>();
  for (let i = 0; i + 2 < parts.length; i += 3) {
    const [path, value] = [parts[i], parts[i + 2]];
    if (path === undefined) continue;
    if (value === 'set' || value === 'true') generated.add(path);
    else if (value === 'unset' || value === 'false') kept.add(path);
  }
  return { generated, kept };
}

// What `tree`'s `.gitattributes` mark linguist-generated, and unmark. A git
// without `check-attr --source` (before 2.40) reads none, so every path counts
// and `unread` says why; any other failure throws.
async function generatedOf(
  git: Git,
  root: string,
  tree: string,
  paths: readonly string[],
): Promise<{ generated: Set<string>; kept: Set<string>; unread: string | null }> {
  const argv = ['git', 'check-attr', '-z', '--source', tree, 'linguist-generated', '--'];
  const r = await git([...argv, ...paths], { cwd: root });
  if (r.exitCode === 0) return { ...parseAttrs(r.stdout), unread: null };
  if (!/unknown option/i.test(r.stderr)) throw new Error(`git check-attr failed: ${whyOf(r)}`);
  return {
    generated: new Set(),
    kept: new Set(paths),
    unread: `.gitattributes not read (${whyOf(r)}), so every file counts`,
  };
}
