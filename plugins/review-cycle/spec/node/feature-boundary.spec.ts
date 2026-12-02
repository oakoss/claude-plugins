// The review gate and the publish gate are switched apart, so neither may
// import the other, and base/, which both stand on, imports neither. Only the
// root files compose them.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';

const HOOKS = path.join(import.meta.dirname, '../../hooks');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

// `base`, `review`, `publish`, `root` for the other files in hooks/, or
// `types` for the contract outside it, which imports nothing.
function roleOf(file: string): string {
  const rel = path.relative(HOOKS, file);
  if (rel.startsWith('..')) return 'types';
  const top = rel.split(path.sep)[0] ?? '';
  return ['base', 'review', 'publish'].includes(top) ? top : 'root';
}

const ALLOWED: Record<string, readonly string[]> = {
  base: ['base', 'types'],
  review: ['base', 'review', 'types'],
  publish: ['base', 'publish', 'types'],
  root: ['base', 'review', 'publish', 'root', 'types'],
};

// Every relative specifier, type-only and re-exports included. A multi-line
// import puts its specifier on the line with `from`.
const SPECIFIER = /(?:\bfrom|^\s*import)\s*'(\.[^']*)'/gm;

test('review and publish import neither each other, and base imports neither', () => {
  const files = walk(HOOKS);
  const crossings: string[] = [];
  let edges = 0;
  let raw = 0;
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    raw += text.split('\n').filter((line) => /(?:\bfrom|^\s*import)\s*'\./.test(line)).length;
    for (const m of text.matchAll(SPECIFIER)) {
      edges++;
      const target = path.resolve(path.dirname(file), m[1] ?? '');
      const from = roleOf(file);
      const to = roleOf(target);
      // A hook test anywhere may use the shared fixtures at the root.
      const isFixture = to === 'root' && file.endsWith('.test.ts');
      if (!ALLOWED[from]?.includes(to) && !isFixture) {
        crossings.push(
          `${path.relative(HOOKS, file)} imports ${m[1]} (${from} -> ${to}): move the shared piece into base/, or compose the two in register.ts or bash.ts`,
        );
      }
    }
  }
  // A pattern that stopped matching would find no crossings at all.
  expect(edges).toBe(raw);
  expect(edges).toBeGreaterThan(100);
  expect(crossings).toEqual([]);
});
