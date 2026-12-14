// Which changed paths a review saw, read through a `Git` the hook supplies.

import { nulList, reviewablePaths, type Git } from '../base/git';
import { coverage, type Review, type Row } from './witness';

export type Coverage = { rows: Row[]; unread: number };

export class CoverageUnread extends Error {
  constructor() {
    super('git could not read which paths a reviewer saw');
  }
}

// Coverage of the paths `to` changes against `from`. `unread` counts reviewed
// trees git could not compare, which then cover nothing.
export async function coverageOf(
  git: Git,
  root: string,
  from: string,
  to: string,
  reviews: readonly Review[],
): Promise<Coverage> {
  const changed = await reviewablePaths(git, root, from, to);
  if (changed === null) throw new CoverageUnread();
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
