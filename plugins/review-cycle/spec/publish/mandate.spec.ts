import { describe, expect, test } from 'vitest';

import { mandateAfter } from '../../hooks/publish/mandate';

const command = (args: string) => ({ name: 'pr-kit:do-epic', args });

describe('an epic job', () => {
  test.each([
    ['cpl-12', 'cpl-12'],
    ['CPL-12 as drafts', 'CPL-12'],
    ['#cpl-x1y2.3', 'cpl-x1y2.3'],
  ])('the typed command with %j starts one', (args, epic) => {
    expect(mandateAfter(null, command(args), true)).toEqual({ epic });
  });
  test.each(['', 'the parser', 'after lunch'])('%j names no epic and starts none', (args) => {
    expect(mandateAfter({ epic: 'cpl-12' }, command(args), true)).toBeNull();
  });
  test('another command or a message starting a turn ends it; a queued one does not', () => {
    const job = { epic: 'cpl-12' };
    expect(mandateAfter(job, undefined, true)).toBeNull();
    expect(mandateAfter(job, { name: 'review-cycle:review', args: '' }, true)).toBeNull();
    expect(mandateAfter(job, undefined, false)).toEqual(job);
  });
});
