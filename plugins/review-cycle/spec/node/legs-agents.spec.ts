// The tier tool names legs the skills spawn as `review-cycle:<leg>`: a leg
// with no agent file behind it would fail to spawn, or spawn nothing.

import path from 'node:path';

import { expect, test } from 'vitest';

import { ALL_LEGS } from '../../hooks/review/reviewers';
import { listAgents } from './agents';

test('every leg the tier tool names is an agent the skills can spawn', () => {
  const agents = listAgents({ min: ALL_LEGS.length }).map((f) => path.basename(f, '.md'));
  for (const leg of ALL_LEGS) expect(agents).toContain(leg);
});
