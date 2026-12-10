#!/usr/bin/env node
// Mutation testing on demand: Stryker mutates the named modules and runs only
// the specs that import them, then lists each mutant a test did not catch. A
// survivor is a question, not a finding: some cannot be caught by any test,
// and a spec that reaches the module only through another one is not run.
//
//   pnpm test:mutation plugins/review-cycle/hooks/publish/consent.ts
//   pnpm test:mutation <module> <module> …
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const modules = process.argv.slice(2);
if (modules.length === 0) {
  console.error('Name the modules to mutate, e.g. plugins/review-cycle/hooks/publish/consent.ts');
  process.exit(2);
}

const root = realpathSync(process.cwd());
// A module that is not a file would mutate nothing and still pass.
const missing = modules.filter((m) => !existsSync(resolve(root, m)));
if (missing.length > 0) {
  console.error(`No such module: ${missing.join(', ')}`);
  process.exit(2);
}
const stem = (path) => realpathSync(resolve(root, path)).replace(/\.tsx?$/, '');

function* specsIn(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && entry.name !== 'node_modules') yield* specsIn(path);
    else if (entry.name.endsWith('.spec.ts')) yield path;
  }
}

// The modules a spec imports by a relative path, without their extension.
const IMPORT = /\bfrom\s+['"](\.{1,2}\/[^'"]+)['"]/g;
const imported = new Map(
  [...specsIn(join(root, 'plugins')), ...specsIn(join(root, 'tests'))].map((spec) => [
    spec,
    new Set(
      [...readFileSync(spec, 'utf8').matchAll(IMPORT)].map(([, from]) =>
        resolve(dirname(spec), from).replace(/\.(tsx?|js)$/, ''),
      ),
    ),
  ]),
);

const untested = modules.filter((m) => ![...imported.values()].some((s) => s.has(stem(m))));
if (untested.length > 0) {
  console.error(
    `No spec imports ${untested.join(', ')} directly, so none of its mutants could be caught.`,
  );
  process.exit(2);
}
const wanted = new Set(modules.map((m) => stem(m)));
const specs = [...imported].filter(([, s]) => [...s].some((m) => wanted.has(m))).map(([p]) => p);
console.log(`Specs that import it:\n${specs.map((s) => `  ${relative(root, s)}`).join('\n')}`);

const run = spawnSync(
  join(root, 'node_modules/.bin/stryker'),
  ['run', '--mutate', modules.join(',')],
  {
    stdio: 'inherit',
    env: { ...process.env, MUTATION_SPECS: JSON.stringify(specs.map((s) => relative(root, s))) },
  },
);
if (run.error) {
  console.error(`Stryker did not start (${run.error.message}); run pnpm install.`);
  process.exit(1);
}
if (run.signal) {
  console.error(`Stryker was stopped by ${run.signal}.`);
  process.exit(1);
}
process.exit(run.status ?? 1);
