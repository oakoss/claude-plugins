import { describe, expect, test } from 'claude-code/testing';

import {
  endTurn,
  fakeStore,
  fakeWorld,
  legUnderWay,
  review,
  settle,
  startSession,
} from '../fixtures';

const PROPS = { isDraft: false, isWorking: false, hint: '? for shortcuts' };

// The tail review-cycle hands the hook beneath it, read by drawing the line.
function hintLine(on: any): ($: any) => Promise<string | undefined> {
  let seen: { tail?: string } = {};
  on('ui.render', { component: 'PromptHint' }, (($$: any, e: { props: { tail?: string } }) => {
    seen = e.props;
    const { Text } = $$.ui.resolve(e);
    return h(Text, {}, 'hint');
  }) as any);
  return async ($) => {
    seen = {};
    await $.ui.mount({
      plugin: 'review-cycle',
      surface: 'terminal',
      component: 'PromptHint',
      props: PROPS,
    });
    return seen.tail;
  };
}

describe("the prompt hint line's tail", () => {
  test('names unreviewed files once a turn ends, and clears once a reviewer saw them', async ($, on) => {
    fakeStore(on);
    fakeWorld(on);
    const tail = hintLine(on);
    await startSession($);
    expect(await tail($)).toBeUndefined();
    await endTurn($);
    await settle();
    expect(await tail($)).toBe('review-cycle: 1 file unreviewed');
    await review($);
    await settle();
    expect(await tail($)).toBeUndefined();
  });

  test('shows nothing while a reviewer runs', async ($, on) => {
    fakeStore(on);
    fakeWorld(on);
    const tail = hintLine(on);
    await startSession($);
    await endTurn($);
    await settle();
    await legUnderWay($);
    expect(await tail($)).toBeUndefined();
  });

  test('a reviewer the engine lists as waiting still counts as running', async ($, on) => {
    fakeStore(on);
    const w = fakeWorld(on);
    const tail = hintLine(on);
    await startSession($);
    const id = await legUnderWay($);
    w.agents = [{ id, status: 'waiting' }];
    await endTurn($, 'answer', 'Which one?');
    expect(await tail($)).toBeUndefined();
    w.agents = [{ id, status: 'killed' }];
    await endTurn($, 'answer', 'Which one?');
    expect(await tail($)).toBe('review-cycle: 1 file unreviewed');
  });

  test('a reviewer that ended without finishing hides the line only until a turn ends', async ($, on) => {
    fakeStore(on);
    fakeWorld(on);
    const tail = hintLine(on);
    await startSession($);
    await legUnderWay($);
    await endTurn($, 'answer', 'Which one?');
    expect(await tail($)).toBe('review-cycle: 1 file unreviewed');
  });

  test(
    'with the Review gate off there is no tail',
    { options: { enabled: false } },
    async ($, on) => {
      fakeStore(on);
      fakeWorld(on);
      const tail = hintLine(on);
      await startSession($);
      await endTurn($);
      await settle();
      expect(await tail($)).toBeUndefined();
    },
  );
});
