import { describe, expect, test } from 'vitest';

import { grantOf, unreadOffer } from '../../hooks/publish/exact';
import { consentOf, ownWords } from '../../hooks/publish/reading';

const OFFERS = [
  '',
  'Want me to push the branch and open a pull request?',
  'Should I merge #3 and #4? CI is green on both.',
  'Merge the version PR to release?',
  'Done.\n\nPush `fix/x` to `origin`?',
];

const PROMPTS = ['yes', 'yes, go ahead', 'push it', 'merge #3', 'not yet', 'ship it', 'no'];

const cases: [string, string][] = PROMPTS.flatMap((p) =>
  OFFERS.map((o): [string, string] => [p, o]),
);

describe('consentOf', () => {
  test('reads only the yes and its unread reason', () => {
    for (const [text, before] of cases) {
      expect(consentOf(text, before), `${text} ‹after› ${before}`).toEqual({
        grant: grantOf(text, before),
        unread: unreadOffer(text, before),
        said: text,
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
    expect(consentOf(ownWords(paste), offer).grant.push).toBe('none');
    expect(consentOf(ownWords(`yes\n\n${paste}`), offer).grant.push).toBe('push');
  });
});
