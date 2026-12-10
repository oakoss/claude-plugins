import { defineConfig } from 'vitest/config';

import base from './vitest.config';

// scripts/mutation.mjs names the specs that import the mutated modules, so a
// spec that fails under instrumentation for its own reasons (a stack-depth
// check) stays out of the run.
const specs: unknown = JSON.parse(process.env.MUTATION_SPECS ?? 'null');
if (!Array.isArray(specs) || !specs.every((s) => typeof s === 'string')) {
  throw new Error(
    'vitest.mutation.config.ts runs through pnpm test:mutation, which sets MUTATION_SPECS',
  );
}

export default defineConfig({ ...base, test: { ...base.test, include: specs } });
