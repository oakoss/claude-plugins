import { defineConfig } from 'vitest/config';

// The hooks modules' pure logic, register() under a recording `on`, the prose
// anchors, and the repository's own conventions (tests/). Engine events are
// raised only by `claude plugin test`.
export default defineConfig({
  resolve: {
    alias: { 'claude-code': new URL('vitest.claude-code.ts', import.meta.url).pathname },
  },
  test: {
    include: ['plugins/**/*.spec.ts', 'tests/**/*.spec.ts'],
    // Specs and their setup start git and other processes, all files at once;
    // under CI load one file ran 10x slower than locally and passed the 5 s default.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
