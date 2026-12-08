// Where a review cycle's fixes landed, from the trees its rounds were given.

import { nulList, type Git } from '../base/git';

export type Growth = Readonly<{ files: number; added: number; deleted: number }>;

export type Churn = Readonly<{
  // Files every fixing round changed, once two rounds fixed something.
  files: readonly string[];
  fixing: number;
  rounds: number;
  growth: Growth;
}>;

// Each round's fix set is what changed from its tree to the next round's;
// a round whose set is empty applied no fix.
export function churnOf(sets: readonly (readonly string[])[]): Omit<Churn, 'growth'> {
  const fixing = sets.filter((s) => s.length > 0);
  const [first, ...rest] = fixing;
  const files =
    fixing.length < 2 || first === undefined
      ? []
      : first.filter((f) => rest.every((s) => s.includes(f)));
  return { files, fixing: fixing.length, rounds: sets.length };
}

// `--shortstat` prints ` N files changed, A insertions(+), D deletions(-)`,
// leaving out a count that is zero; null when it names no files.
export function parseShortstat(out: string): Growth | null {
  const n = (re: RegExp) => Number(re.exec(out)?.[1] ?? 0);
  const files = /(\d+) files? changed/.exec(out)?.[1];
  if (files === undefined) return null;
  return {
    files: Number(files),
    added: n(/(\d+) insertions?\(\+\)/),
    deleted: n(/(\d+) deletions?\(-\)/),
  };
}

// The summary's `Churn:` and `Growth:` lines.
export function churnLines(c: Churn): { churn: string; growth: string } {
  const { files, added, deleted } = c.growth;
  const growth =
    files === 0
      ? 'none'
      : added === 0 && deleted === 0
        ? `+0 -0 (${files} files changed, no lines)`
        : `+${added} -${deleted}`;
  return {
    churn:
      c.files.length === 0
        ? 'none'
        : `${c.files.join(', ')} (${c.fixing} of ${c.fixing} fixing rounds)`,
    growth,
  };
}

const whyOf = (r: { exitCode: number; stderr: string }): string => {
  const first = r.stderr.split('\n')[0] ?? '';
  return first === '' ? `exit ${r.exitCode}` : first;
};

// Reads the fix set of each round from `trees` (each round's spawn tree, in
// order) to `now`. Throws naming the git step that failed.
export async function readChurn(
  git: Git,
  root: string,
  trees: readonly string[],
  now: string,
): Promise<Churn> {
  const [first] = trees;
  if (first === undefined) throw new Error('no review round has run in this cycle');
  const ends = [...trees.slice(1), now];
  const sets: string[][] = [];
  for (const [i, from] of trees.entries()) {
    const to = ends[i] ?? now;
    const r = await git(['git', 'diff-tree', '-r', '-z', '--name-only', from, to], { cwd: root });
    if (r.exitCode !== 0) throw new Error(`git diff-tree failed: ${whyOf(r)}`);
    sets.push(nulList(r.stdout));
  }
  const s = await git(['git', 'diff', '--shortstat', first, now], { cwd: root });
  if (s.exitCode !== 0) throw new Error(`git diff --shortstat failed: ${whyOf(s)}`);
  // Two tree ids differ only when their contents do, so shortstat names files.
  const growth = parseShortstat(s.stdout);
  if (growth === null && first !== now) {
    throw new Error('git diff --shortstat printed nothing for trees that differ');
  }
  return { ...churnOf(sets), growth: growth ?? { files: 0, added: 0, deleted: 0 } };
}
