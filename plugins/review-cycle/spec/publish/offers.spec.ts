import { expect, test } from 'vitest';

import { askUser, type Offer } from '../../hooks/publish/offers';

// The review skill points here for how to ask before a push, so each shape of
// refusal must say to ask and then end the turn.
test.each<[string, Offer[]]>([
  ['one step', [{ step: 'pr' }]],
  ['several steps', [{ step: 'pr' }, { step: 'merge', pulls: ['7'] }]],
])('a refusal for %s says to ask in their own words and end the turn', (_, offers) => {
  const text = askUser(offers, 'gh pr create');
  expect(text).toContain('say in your own words what it does, end your reply on the question "');
  expect(text).toContain('end your turn');
  expect(text).toContain('mcp__review-cycle__act_on');
});
