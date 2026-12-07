import { describe, expect, test } from 'vitest';

import { classOf, frictionOf, gateMessage, sessionOf } from '../scripts/friction/count.mjs';

const at = '2026-12-05T10:00:00Z';
const turn = (text: string, timestamp = at) => ({
  type: 'user',
  timestamp,
  message: { role: 'user', content: text },
});
const refusal = (text: string) => ({
  type: 'user',
  timestamp: at,
  message: {
    role: 'user',
    content: [
      { type: 'tool_result', is_error: true, content: `<tool_use_error>${text}</tool_use_error>` },
    ],
  },
});
const note = (text: string) => ({
  type: 'attachment',
  timestamp: at,
  attachment: { type: 'hook_additional_context', content: [text] },
});
const notice = (text: string) => ({
  type: 'system',
  subtype: 'informational',
  timestamp: at,
  content: text,
});

test('within a window, gate messages before its first turn answer a turn outside it', () => {
  const s = sessionOf(
    [
      turn('earlier', '2026-11-01T00:00:00Z'),
      refusal('review-cycle: one'),
      turn('in the window'),
      refusal('review-cycle: two'),
    ],
    Date.parse('2026-12-01'),
  );
  expect([s.turns, s.refused, Object.values(s.refusal)]).toEqual([1, 1, [1]]);
  const untrimmed = sessionOf(
    [turn('earlier', '2026-11-01T00:00:00Z'), refusal('review-cycle: one')],
    Date.parse('2026-12-01'),
    false,
  );
  expect(Object.values(untrimmed.refusal)).toEqual([1]);
  const inside = sessionOf(
    [turn('<task-notification>\n<task-id>a1</task-id>'), refusal('review-cycle: three')],
    Date.parse('2026-12-01'),
  );
  expect(Object.values(inside.refusal)).toEqual([1]);
});

test('a turn tagged with its origin counts only when a human typed it', () => {
  const typed = { ...turn('fix it'), origin: { kind: 'human' } };
  const pasted = {
    type: 'user',
    timestamp: at,
    origin: { kind: 'human' },
    message: { role: 'user', content: [{ type: 'text', text: 'see image' }] },
  };
  const queued = { ...turn('next'), origin: { kind: 'task-notification' } };
  const s = sessionOf([
    typed,
    refusal('review-cycle: one'),
    refusal('review-cycle: two'),
    pasted,
    queued,
  ]);
  expect([s.turns, s.refused]).toEqual([2, 1]);
});

describe('gateMessage', () => {
  test('tells a refusal, a note to the agent and a notice to the user apart', () => {
    expect(gateMessage(refusal('review-cycle: more than one push. Run each'))?.kind).toBe(
      'refusal',
    );
    expect(
      gateMessage(note('review-cycle: files changed while this command ran: a.ts'))?.kind,
    ).toBe('note');
    expect(gateMessage(notice('review-cycle: review-cycle: ran a push without asking'))?.kind).toBe(
      'notice',
    );
  });
  test("leaves out Claude Code's own reload notices under the plugin's name", () => {
    for (const text of [
      'review-cycle: reloaded (11 hooks: config.set)',
      'review-cycle: reload failed, the previous version stays loaded',
      'review-cycle: plugin.json changed — reloaded',
    ]) {
      expect(gateMessage(notice(text))).toBeNull();
    }
    expect(gateMessage(notice('review-cycle: merge #1 granted by "yes"'))?.kind).toBe('notice');
  });
  test('ignores what another plugin or tool said', () => {
    expect(gateMessage(refusal('pr-watch: no'))).toBeNull();
    expect(gateMessage(note('comment-check: comment slop detected'))).toBeNull();
    expect(gateMessage(turn('review-cycle: is this a refusal?'))).toBeNull();
  });
});

test('classOf folds quoted parts and numbers so one cause reads the same each time', () => {
  expect(classOf('<tool_use_error>review-cycle: `pnpm` alongside `git push`, which')).toBe(
    classOf('review-cycle: `tsc` alongside `git commit`, which'),
  );
  expect(classOf('review-cycle: review-cycle: merge #481 granted by "yes" (x.1)')).toBe(
    'merge #N granted by "yes"',
  );
});

test('counts per user turn, from the date given on, in sessions with a turn', () => {
  const s = sessionOf(
    [
      turn('old', '2026-11-01T00:00:00Z'),
      turn('fix it'),
      refusal('review-cycle: more than one push. Run each push as its own command'),
      note('review-cycle: ran a push without asking, since the stop-before setting is merge'),
      note('review-cycle: ran a push without asking, since the stop-before setting is merge'),
      { ...turn('injected'), isMeta: true },
      turn('<task-notification>\n<task-id>a1</task-id>'),
      turn('The pr-watch plugin sent a message:\npr-watch: #1 is ready'),
    ],
    Date.parse('2026-12-01'),
  );
  const r = frictionOf([s, sessionOf([note('review-cycle: reloaded')])]);
  expect(r).toMatchObject({
    sessions: 1,
    turns: 1,
    refusedTurns: 1,
    refusals: 1,
    notes: 2,
    notices: 0,
  });
  expect(r.byNote).toEqual([
    { cause: 'ran a push without asking, since the stop-before', count: 2 },
  ]);
});
