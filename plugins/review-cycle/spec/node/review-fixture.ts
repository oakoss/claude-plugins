import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { reviewRequest, type Assignment } from '../../hooks/review/request';

export const finding = {
  path: 'total.js',
  line: 1,
  severity: 'important',
  description: 'Subtracts the amount',
  evidence: 'total(1, 2) is -1',
  recommendation: 'Use addition',
};

export function seededReview(repo: string, legs: readonly Assignment[]) {
  function git(...args: string[]) {
    return execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  }
  const base = execFileSync('git', ['mktree'], { cwd: repo, encoding: 'utf8', input: '' }).trim();
  const path = join(repo, 'total.js');
  writeFileSync(path, 'const total = (a, b) => a - b;');
  git('add', 'total.js');
  const tree = git('write-tree').trim();
  const diff = git('diff', '--no-ext-diff', '--no-textconv', '--binary', base, tree, '--');
  writeFileSync(path, 'private local edit');
  return reviewRequest({
    cycleId: 'isolated',
    iteration: 1,
    tier: 'full',
    pass: 'review',
    base,
    head: base,
    tree,
    scope: { uncommitted: true },
    diff,
    intent: 'Add the amounts',
    paths: ['total.js'],
    checks: ['pnpm test'],
    legs,
  });
}
