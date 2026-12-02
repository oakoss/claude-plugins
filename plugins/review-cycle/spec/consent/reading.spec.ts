import { describe, expect, test } from 'vitest';

import { NOTHING_POINTED } from '../../hooks/consent/consent';
import corpus from '../../hooks/consent/consent.corpus.json' with { type: 'json' };
import { grantOf, unreadOffer } from '../../hooks/consent/exact';
import { consentOf, ownWords, readMessage } from '../../hooks/consent/reading';

const OFFERS = [
  '',
  'Want me to push the branch and open a pull request?',
  'Should I merge #3 and #4? CI is green on both.',
  'Merge the version PR to release?',
];

const cases: [string, string][] = (corpus as { prompt: string; offer?: string }[]).flatMap((c) =>
  [...OFFERS, ...(c.offer === undefined ? [] : [c.offer])].map((o): [string, string] => [
    c.prompt,
    o,
  ]),
);

describe('readMessage', () => {
  test('reads only the yes and its unread reason, over the labeled corpus', () => {
    for (const [text, before] of cases) {
      expect(readMessage(text, before), `${text} ‹after› ${before}`).toEqual({
        text,
        grant: grantOf(text, before),
        hold: null,
        unread: unreadOffer(text, before),
        pointed: NOTHING_POINTED,
        drops: false,
        ends: false,
      });
    }
  });
});

const pasted = (id: string, body: string) =>
  `<pasted_content id="${id}">\n${body}\n</pasted_content id="${id}">`;

describe('ownWords', () => {
  test('drops each pasted block, keeping the words around it', () => {
    const text = `I called it out and it still blocked me.\n\n${pasted('c986', '❯ Push to main')}\nthoughts?`;
    expect(ownWords(text)).toBe('I called it out and it still blocked me.\n\n\nthoughts?');
  });
  test('a block closes only on its own id', () => {
    const text = pasted('0a1b', `x\n</pasted_content id="2c3d">\npush it`);
    expect(ownWords(text)).toBe('');
  });
  test.each(['example', 'wxyz', '0a1b2', '0A1B'])(
    'a block whose id %j is not four lowercase hex digits, as Claude Code writes them, is words',
    (id) => {
      const typed = pasted(id, 'push it');
      expect(ownWords(typed)).toBe(typed);
    },
  );
  test('tags typed inside a line are words, and none leaves a break to split them', () => {
    const inline = `don't <pasted_content id="0a1b">\nx\n</pasted_content id="0a1b"> push it`;
    expect(ownWords(inline)).toBe(inline);
    const openMidLine = `don't <pasted_content id="0a1b">\nx\n</pasted_content id="0a1b">`;
    expect(ownWords(openMidLine)).toBe(openMidLine);
    const closeMidLine = `<pasted_content id="0a1b">\nx\n</pasted_content id="0a1b"> push it`;
    expect(ownWords(closeMidLine)).toBe(closeMidLine);
    const quoted =
      'Is `<pasted_content id="0e1f">` right?\nDo not push yet.\nAnd `</pasted_content id="0e1f">`?';
    expect(ownWords(quoted)).toBe(quoted);
  });
  test("an unclosed tag is the user's words", () => {
    const text = '<pasted_content id="0a1b">\npush it';
    expect(ownWords(text)).toBe(text);
  });
  test('a pasted yes grants nothing, and one typed beside a paste still does', () => {
    const offer = 'Done.\n\nPush `fix/x` to `origin`?';
    const paste = pasted('c986', 'yes');
    expect(readMessage(ownWords(paste), offer).grant.push).toBe('none');
    expect(readMessage(ownWords(`yes\n\n${paste}`), offer).grant.push).toBe('push');
  });
});

describe('a fresh message', () => {
  test('starts the consent from itself alone', () => {
    const r = readMessage('push it', '');
    expect(consentOf(r)).toEqual({
      grant: r.grant,
      unread: r.unread,
      said: 'push it',
      pointed: r.pointed,
    });
  });
});
