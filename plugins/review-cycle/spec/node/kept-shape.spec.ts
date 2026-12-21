// A change to a kept record's types needs a new shape tag, or a reload into
// the new code takes back a record the old code wrote. When the pins fail, bump
// the tag of each record whose type changed (GATE_SHAPE in hooks/review/kept.ts,
// PUBLISH_SHAPE in hooks/publish/kept.ts) and pin the new values.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';

import { PUBLISH_SHAPE } from '../../hooks/publish/kept';
import { GATE_SHAPE } from '../../hooks/review/kept';
import { REPO_ROOT } from './agents';

const PINNED = { review: 'gate-23', publish: 'publish-8', contract: 'dd093b920535aed6' };

const read = (file: string) =>
  readFileSync(path.join(REPO_ROOT, 'plugins/review-cycle', file), 'utf8');

test('the kept records change their shape tags whenever their types change', () => {
  const contract = read('types/index.d.ts')
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n')
    .replaceAll(/\s+/g, ' ')
    .trim();
  expect({
    review: GATE_SHAPE,
    publish: PUBLISH_SHAPE,
    contract: createHash('sha256').update(contract).digest('hex').slice(0, 16),
  }).toEqual(PINNED);
});

// On a failure here, pass the atom its exported tag rather than a literal.
test('each atom is kept under its pinned tag', () => {
  expect(read('hooks/review/keep.ts')).toContain('shape: GATE_SHAPE');
  expect(read('hooks/publish/keep.ts')).toContain('shape: PUBLISH_SHAPE');
});
