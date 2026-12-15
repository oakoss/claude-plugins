#!/usr/bin/env node
// Runs `claude plugin test` for the plugins named, or for every plugin with a
// hooks module, all at once, and prints each plugin's output whole once it
// finishes. Fails when any run fails or reports no tests: a Claude Code without
// mods exits 0 having run none. CI's hook-tests job runs it one plugin a job.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

// A hooks module, as CI's hook-tests job picks them: a hooks.json naming modules.
const discovered = () =>
  readdirSync(join(root, 'plugins'), { withFileTypes: true })
    .filter((d) => {
      const hooks = join(root, 'plugins', d.name, 'hooks', 'hooks.json');
      return (
        d.isDirectory() && existsSync(hooks) && readFileSync(hooks, 'utf8').includes('"modules"')
      );
    })
    .map((d) => join('plugins', d.name));
const named = process.argv.slice(2);
const plugins = named.length > 0 ? named : discovered();
if (plugins.length === 0) {
  console.error('test-hooks: no plugin under plugins/ has a hooks module');
  process.exit(1);
}
console.log(`claude plugin test: ${plugins.join(', ')}`);

function test(plugin) {
  return new Promise((done) => {
    const child = spawn('claude', ['plugin', 'test', plugin], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (b) => (out += b));
    child.stderr.on('data', (b) => (out += b));
    child.on('error', (error) => done({ plugin, out: `${out}${error.message}\n`, ok: false }));
    child.on('close', (code, signal) => {
      const ran = /^Ran [1-9]\d* tests?/m.test(out);
      if (code === 0 && !ran) out += `${plugin}: claude plugin test ran no tests\n`;
      if (code !== 0)
        out += `${plugin}: claude plugin test ${signal ? `was killed by ${signal}` : `exited ${code}`}\n`;
      done({ plugin, out, ok: code === 0 && ran });
    });
  });
}

const results = await Promise.all(
  plugins.map((p) =>
    test(p).then((r) => {
      process.stdout.write(`\n== ${r.plugin} ==\n${r.out}`);
      return r;
    }),
  ),
);
const failed = results.filter((r) => !r.ok).map((r) => r.plugin);
if (failed.length > 0) {
  console.error(`\nclaude plugin test failed: ${failed.join(', ')}`);
  // Set rather than exit, so the output written above drains first.
  process.exitCode = 1;
}
