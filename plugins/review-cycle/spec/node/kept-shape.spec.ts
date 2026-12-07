// A change to a kept record's types needs a new shape tag, or a reload into
// the new code takes back a record the old code wrote. On a failure here, bump
// the tag of each atom whose type changed (KeptReview in hooks/review/keep.ts,
// KeptPublish in hooks/publish/keep.ts) and pin the new values.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';

import { REPO_ROOT } from './agents';

const PINNED = { review: 'gate-19', publish: 'publish-5', contract: '4e42280a0012d6c6' };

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
    review: /shape: '(gate-\d+)'/.exec(read('hooks/review/keep.ts'))?.[1],
    publish: /shape: '(publish-\d+)'/.exec(read('hooks/publish/keep.ts'))?.[1],
    contract: createHash('sha256').update(contract).digest('hex').slice(0, 16),
  }).toEqual(PINNED);
});
