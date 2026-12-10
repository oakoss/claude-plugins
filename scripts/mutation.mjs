#!/usr/bin/env node
// Mutation testing on demand: Stryker mutates the named modules and runs only
// the specs that import them, then lists each mutant a test did not catch. A
// survivor is a question, not a finding: some cannot be caught by any test,
// and a spec that reaches the module only through another one is not run.
//
//   pnpm test:mutation plugins/review-cycle/hooks/publish/consent.ts
//   pnpm test:mutation <module> <module> …
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const root = realpathSync(process.cwd());
const REPORT = join(root, 'reports/mutation/mutation.json');

// Each module as Stryker matches it: its real path, relative to the repository.
const named = process.argv.slice(2);
if (named.length === 0) {
  console.error('Name the modules to mutate, e.g. plugins/review-cycle/hooks/publish/consent.ts');
  process.exit(2);
}
const modules = named.map((m) => {
  try {
    const path = relative(root, realpathSync(resolve(root, m)));
    return path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path) ? null : path;
  } catch {
    return null;
  }
});
const outside = named.filter((_, i) => modules[i] === null);
if (outside.length > 0) {
  console.error(`Not a file in this repository: ${outside.join(', ')}`);
  process.exit(2);
}

function* specsIn(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && entry.name !== 'node_modules') yield* specsIn(path);
    else if (entry.name.endsWith('.spec.ts')) yield path;
  }
}

// A spec counts when one of its relative imports resolves to a mutated module.
const IMPORT = /\bfrom\s+['"](\.{1,2}\/[^'"]+)['"]/g;
const stem = (path) => path.replace(/\.(tsx?|js)$/, '');
const wanted = new Set(modules.map((m) => stem(join(root, m))));
const specs = [...specsIn(join(root, 'plugins')), ...specsIn(join(root, 'tests'))].filter((spec) =>
  [...readFileSync(spec, 'utf8').matchAll(IMPORT)].some(([, from]) =>
    wanted.has(stem(resolve(dirname(spec), from))),
  ),
);
if (specs.length === 0) {
  console.error(`No spec imports ${modules.join(', ')} directly, so no test could catch a mutant.`);
  process.exit(2);
}
console.log(`Specs that import it:\n${specs.map((s) => `  ${relative(root, s)}`).join('\n')}`);

try {
  rmSync(REPORT, { force: true });
} catch (error) {
  console.error(`Could not remove the last report, ${relative(root, REPORT)} (${error.message}).`);
  process.exit(2);
}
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
if (run.status !== 0) process.exit(run.status ?? 1);

// Stryker passes a run that mutated nothing, so each module must have mutants.
let files;
try {
  files = JSON.parse(readFileSync(REPORT, 'utf8')).files ?? {};
} catch (error) {
  console.error(`Stryker left no readable report (${error.message}), so the run proves nothing.`);
  process.exit(2);
}
const empty = modules.filter((m) => (files[m]?.mutants?.length ?? 0) === 0);
if (empty.length > 0) {
  console.error(`Stryker mutated nothing in ${empty.join(', ')}.`);
  process.exit(2);
}
