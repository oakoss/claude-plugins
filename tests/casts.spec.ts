// A cast that narrows a value without checking it is where a wrong shape from
// gh, git or the store gets through. Hooks may not add one; lower a count here
// when a change removes some.

import { spawnSync } from 'node:child_process';
import path from 'node:path';

import { expect, test } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '..');
const RULE = 'typescript(no-unsafe-type-assertion)';

// Measured on oxlint 1.96.0 at this file's commit.
const ALLOWED: Record<string, number> = {
  'comment-check': 0,
  'pr-watch': 12,
  'review-cycle': 73,
  session: 2,
};

const TEST_CODE = /(?:\.test\.ts|\/fixtures\.ts|\/world\.ts)$/;

function castsByPlugin(): Record<string, number> {
  const r = spawnSync(
    path.join(ROOT, 'node_modules/.bin/oxlint'),
    ['-D', 'typescript/no-unsafe-type-assertion', '--format', 'json', 'plugins'],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  if (r.error) throw r.error;
  const { diagnostics } = JSON.parse(r.stdout) as {
    diagnostics: { code: string; filename: string }[];
  };
  const counts: Record<string, number> = Object.fromEntries(
    Object.keys(ALLOWED).map((p) => [p, 0]),
  );
  for (const d of diagnostics) {
    const m = /^plugins\/([^/]+)\/hooks\//.exec(d.filename);
    if (d.code !== RULE || !m?.[1] || TEST_CODE.test(d.filename)) continue;
    counts[m[1]] = (counts[m[1]] ?? 0) + 1;
  }
  return counts;
}

test('hooks add no unchecked cast', () => {
  const counts = castsByPlugin();
  for (const [plugin, n] of Object.entries(counts)) {
    const allowed = ALLOWED[plugin] ?? 0;
    expect(
      n,
      `${plugin}'s hooks have ${n} unchecked casts, ${allowed} allowed. Run oxlint -D typescript/no-unsafe-type-assertion plugins/${plugin}/hooks to find them; read the value with a check (typeof, Array.isArray, pr-watch's at()) instead of a cast`,
    ).toBeLessThanOrEqual(allowed);
    expect(n, `${plugin}'s hooks have ${n} unchecked casts: lower ALLOWED to ${n}`).toBe(allowed);
  }
});
