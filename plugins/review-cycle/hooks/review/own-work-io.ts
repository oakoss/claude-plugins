// The status tool's own-work count: the fixes are diffed from the tree the
// cycle's first round reviewed, which the skill passes, to the tree the latest
// review was given, which the gate keeps across a reload.

import { ensureRoot, gitOf, type $ } from '../state/engine';
import { state } from '../state/gate-state';
import { citedOf, ownWorkOf, parseRanges, type OwnWork } from './own-work';

const OBJECT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

export async function ownWorkFor(
  $: $,
  since: unknown,
  findings: unknown,
  confirmation: unknown,
): Promise<OwnWork | { error: string }> {
  const cited = citedOf(findings);
  if (typeof cited === 'string') return { error: cited };
  if (confirmation !== undefined && typeof confirmation !== 'boolean') {
    return { error: 'confirmation must be true or false' };
  }
  if (typeof since !== 'string' || !OBJECT_ID.test(since)) {
    return { error: "since must be the cycle's first spawn tree, as the status tool printed it" };
  }
  const latest = state.reviews.at(-1)?.trees[0];
  if (latest === undefined || !state.reviews.some((r) => r.trees[0] === since)) {
    return { error: `no reviewer this session was given ${since}; count by hand` };
  }
  const root = await ensureRoot($);
  if (!root) return { error: 'not in a git repository' };
  const git = gitOf($);
  const listed = await git(['git', 'ls-tree', '-r', '-z', '--name-only', latest], {
    cwd: root.top,
  });
  // Pinned against the user's diff settings: prefixes parseRanges reads, no
  // textconv or merged hunks to move the line numbers.
  const r = await git(
    [
      'git',
      '-c',
      'core.quotePath=false',
      'diff',
      '-U0',
      '--inter-hunk-context=0',
      '--no-renames',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      since,
      latest,
    ],
    { cwd: root.top },
  );
  const failed = [listed, r].find((x) => x.exitCode !== 0);
  if (failed) {
    return {
      error: `the fixes since round 1 could not be diffed: ${failed.stderr.trim() || `exit ${failed.exitCode}`}`,
    };
  }
  const top = `${root.top}/`;
  const relative = cited.map((c) => ({
    ...c,
    path: c.path.startsWith(top) ? c.path.slice(top.length) : c.path.replace(/^\.\//, ''),
  }));
  // A path that misses the reviewed tree would count as the original work's
  // unseen; one a fix is wrong about counts wherever it points, a deleted file too.
  const files = new Set(listed.stdout.split('\0').filter(Boolean));
  const missing = [
    ...new Set(relative.filter((c) => !c.fixWrong && !files.has(c.path)).map((c) => c.path)),
  ];
  if (missing.length > 0) {
    return {
      error: `not files of the reviewed tree: ${missing.join(', ')}. Pass each path relative to ${root.top}.`,
    };
  }
  return ownWorkOf(relative, parseRanges(r.stdout), confirmation === true);
}
