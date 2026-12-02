// What a push would publish that no review saw. A path counts as published
// when the branch changed it since it left the default branch, and is covered
// when a review saw that content or the destination already holds it.

import { describeUncovered, EMPTY_TREE, uncoveredOf, type Review } from '../review/witness';
import type { PushSpec } from '../shell/git-args';
import { remoteTips, stackPushed, type LeaseIo } from '../shell/stack';
import { coverageAt, firstLine, reviewablePaths, sha, type Git } from './git';
import { NO_DEFAULT_BRANCH, pushTargets } from './push-judge';

export const REVIEW_FIRST =
  'Run `/review-cycle:review` on the branch, then push again; content already on the destination branch needs nothing.';

const RETRY = 'Push again once git answers, or the user can push it from their own terminal.';

const unchecked = (why: string, next: string) =>
  `${why}, so the gate cannot check that a reviewer saw what it publishes, and nothing ran. ${next}`;

// What a push publishes that no review saw, and what git could not answer.
type Findings = { unseen: string[]; failed: string[] };

function refusal(f: Findings): string | null {
  if (f.failed.length > 0) return unchecked(`git failed (${f.failed.join('; ')})`, RETRY);
  if (f.unseen.length > 0) {
    return `it publishes content no reviewer saw (${f.unseen.join('; ')}), so nothing ran. ${REVIEW_FIRST}`;
  }
  return null;
}

// The refusal of `gh stack push` or `submit` for what it publishes, or null.
export async function stackUnreviewed(
  git: Git,
  root: string,
  io: LeaseIo,
  remote: string | null,
  reviews: readonly Review[],
): Promise<string | null> {
  const pushed = await stackPushed(remote, io);
  if ('asks' in pushed) {
    return unchecked(
      `the gate cannot tell what the stack's push publishes (${pushed.asks})`,
      RETRY,
    );
  }
  const pushes = pushed.layers.map((l) => ({
    from: `refs/heads/${l.branch}`,
    to: `refs/heads/${l.branch}`,
    old: l.old,
    defaultBranch: pushed.trunk,
  }));
  return refusal(await unreviewedPublished(git, root, pushes, reviews));
}

// The refusal of `gh stack link` for the branches it pushes, or null. With no
// default branch read, everything each branch holds is checked.
export async function branchesUnreviewed(
  git: Git,
  root: string,
  io: LeaseIo,
  remote: string | null,
  branches: readonly string[],
  defaultBranch: string | null,
  reviews: readonly Review[],
): Promise<string | null> {
  // gh-stack pushes only the names that exist here, to the first one's remote;
  // the rest it links by their open pull request (`pushBranchArgs`, gh-stack).
  const local: string[] = [];
  for (const b of branches) {
    if ((await commitOf(git, root, `refs/heads/${b}`)) !== null) local.push(b);
  }
  if (local.length === 0) return null;
  // The remote's tips only spare what it already holds; unread, all is checked.
  const read = await remoteTips(remote, local[0] ?? null, io);
  const tips = 'asks' in read ? new Map<string, string>() : read;
  const pushes = local.map((b) => ({
    from: `refs/heads/${b}`,
    to: `refs/heads/${b}`,
    old: tips.get(b) ?? null,
    defaultBranch,
  }));
  return refusal(await unreviewedPublished(git, root, pushes, reviews));
}

// The refusal of a `git push` for what it publishes, or null. The refs come
// from the same dry run the push's consent read.
export async function gitPushUnreviewed(
  git: Git,
  root: string,
  spec: PushSpec,
  reviews: readonly Review[],
): Promise<string | null> {
  if (spec.argv === null) {
    return unchecked(
      'its remote or branch is built at run time',
      'Write the remote and branch out.',
    );
  }
  const targets = await pushTargets(git, root, spec.argv);
  if (targets.failed !== null)
    return unchecked(`a dry run of it failed (${targets.failed})`, RETRY);
  const pushes: Published[] = [];
  for (const ref of targets.refs) {
    if (ref.flag === '=' || ref.flag === '!' || !ref.from) continue;
    const d = targets.defaults.get(ref.url);
    // A remote naming no HEAD (an empty one, or one whose HEAD is unborn) gives
    // no base, so everything the tip holds is checked.
    const empty = d !== undefined && 'unreadable' in d && d.unreadable === NO_DEFAULT_BRANCH;
    if (!empty && (d === undefined || 'unreadable' in d)) {
      return unchecked(
        `the default branch of ${ref.url} could not be read (${d === undefined ? 'not read' : d.unreadable})`,
        RETRY,
      );
    }
    const defaultBranch = d !== undefined && 'branch' in d ? d.branch : null;
    pushes.push({ from: ref.from, to: ref.to, old: ref.old ?? null, defaultBranch });
  }
  return refusal(await unreviewedPublished(git, root, pushes, reviews));
}

// One ref a push updates: what it sends, where, the destination's tip before
// it when there is one, and the default branch of the remote it goes to, null
// for a remote that has none yet.
export type Published = Readonly<{
  from: string;
  to: string;
  old: string | null;
  defaultBranch: string | null;
}>;

async function commitOf(git: Git, root: string, rev: string): Promise<string | null> {
  const r = await git(['git', 'rev-parse', '--verify', '-q', `${rev}^{commit}`], { cwd: root });
  return r.exitCode === 0 ? sha(r.stdout) : null;
}

const why = (step: string, r: { exitCode: number; stderr: string }) =>
  `${step}: ${firstLine(r.stderr) || `exit ${r.exitCode}`}`;

// The paths `tip` changed since it left the default branch, by every remote's
// copy of that branch: a fork whose own copy lags upstream would otherwise
// count upstream's work as the branch's (measured, CPL-530). With no copy
// sharing its history, everything the tip holds.
async function branchPaths(
  git: Git,
  root: string,
  tip: string,
  defaultBranch: string | null,
): Promise<{ paths: string[] } | { failed: string }> {
  let paths: string[] | null = null;
  if (defaultBranch !== null) {
    const r = await git(
      ['git', 'for-each-ref', '--format=%(objectname)', `refs/remotes/*/${defaultBranch}`],
      { cwd: root },
    );
    if (r.exitCode !== 0) return { failed: why('git for-each-ref', r) };
    for (const copy of new Set(r.stdout.split('\n').map((line) => sha(line)))) {
      if (copy === null) continue;
      const mb = await git(['git', 'merge-base', tip, copy], { cwd: root });
      // Exit 1 with nothing printed: the two share no history.
      if (mb.exitCode === 1 && mb.stdout.trim() === '' && mb.stderr.trim() === '') continue;
      const base = mb.exitCode === 0 ? sha(mb.stdout) : null;
      if (base === null) return { failed: why('git merge-base', mb) };
      const listed = await reviewablePaths(git, root, base, tip);
      if (listed === null) return { failed: 'git could not list what the branch changes' };
      const both = new Set(listed);
      paths = paths === null ? listed : paths.filter((p) => both.has(p));
    }
  }
  if (paths !== null) return { paths };
  const all = await reviewablePaths(git, root, EMPTY_TREE, tip);
  return all === null ? { failed: 'git could not list what the branch holds' } : { paths: all };
}

// Each ref's paths no review saw, and each ref git could not answer for.
export async function unreviewedPublished(
  git: Git,
  root: string,
  pushes: readonly Published[],
  reviews: readonly Review[],
): Promise<Findings> {
  const f: Findings = { unseen: [], failed: [] };
  for (const p of pushes) {
    const name = p.to.replace(/^refs\/(heads|tags)\//, '');
    const tip = await commitOf(git, root, p.from);
    if (tip === null) {
      f.failed.push(`${name}: git could not resolve \`${p.from}\``);
      continue;
    }
    const listed = await branchPaths(git, root, tip, p.defaultBranch);
    if ('failed' in listed) {
      f.failed.push(`${name}: ${listed.failed}`);
      continue;
    }
    let { paths } = listed;
    // Skipped when the old tip is not here: that only leaves more to check.
    const old = p.old === null ? null : await commitOf(git, root, p.old);
    if (old !== null) {
      const moved = await reviewablePaths(git, root, old, tip);
      if (moved !== null) {
        const differs = new Set(moved);
        paths = paths.filter((path) => differs.has(path));
      }
    }
    const c = await coverageAt(git, root, paths, tip, reviews);
    if (c.unread > 0) {
      f.failed.push(`${name}: git could not compare ${c.unread} reviewed tree(s) with it`);
      continue;
    }
    const rows = uncoveredOf(c.rows);
    if (rows.length > 0) f.unseen.push(`${name}: ${describeUncovered(rows)}`);
  }
  return f;
}
