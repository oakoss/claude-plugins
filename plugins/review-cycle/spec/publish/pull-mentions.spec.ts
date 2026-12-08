import { describe, expect, test } from 'vitest';

import { HERE, mentionsOf } from '../../hooks/publish/pull-mentions';

const here = 'own/repo';
const of = (text: string, n = '446', home: string | null = here) =>
  [...mentionsOf(text, n, home)].toSorted();

describe('mentionsOf', () => {
  test.each([
    ['a bare number', 'Merge #446?', [HERE]],
    ['PR before the number', 'Merge PR#446?', [HERE]],
    ['PR and a space', 'Merge PR #446?', [HERE]],
    ['owner and name', 'Merge other/x#446?', ['other/x']],
    ['mixed case', 'Merge Other/X#446?', ['other/x']],
    ['the session repository in full', 'Merge own/repo#446?', [HERE]],
    ['a URL', 'Merge https://github.com/other/x/pull/446?', ['other/x']],
    ['a URL with a trailing path', 'CI on https://github.com/other/x/pull/446/checks', ['other/x']],
    ['a URL without a scheme', 'Merge github.com/other/x/pull/446?', ['other/x']],
    ['the session repository by URL', 'Merge https://github.com/own/repo/pull/446?', [HERE]],
    [
      'a markdown link, read as its URL',
      'Merge [#446](https://github.com/other/x/pull/446)?',
      ['other/x'],
    ],
    [
      'one pull request written two ways',
      'Merge other/x#446 (https://github.com/other/x/pull/446)?',
      ['other/x'],
    ],
    ['a name alone beside its full name', 'Merge other/x#446, x#446?', ['other/x']],
    ['a fork and its upstream', 'Merge fork/x#446 or other/x#446?', ['fork/x', 'other/x']],
    ['this repository and another', 'Merge #446, or other/x#446?', [HERE, 'other/x']],
    ['another number', 'Merge other/x#447?', []],
    ['a version starting with the number', 'Ship v2 at 446.0, merge #447?', []],
    ['a number in a longer one', 'Merge #4460?', []],
    ['nothing', 'Anything else?', []],
    ['a URL to a longer number', 'Merge https://github.com/other/x/pull/4460?', []],
    ['a reference inside a path', 'See docs/other/x#446?', []],
    ['a number with a decimal after it', 'Merge #446.1?', []],
    ['PR inside a repository name', 'Merge other/open-pr#446?', ['other/open-pr']],
    ['a URL on another host', 'See notgithub.com/other/x/pull/446', []],
    ['www before the host', 'Merge https://www.github.com/other/x/pull/446?', ['other/x']],
    [
      'the session repository in full beside its name alone',
      'Merge own/repo#446, repo#446?',
      [HERE],
    ],
    [
      'a name alone a full name explains over the session repository',
      'Merge other/repo#446 (repo#446)?',
      ['other/repo'],
    ],
  ])('%s', (_name, text, want) => {
    expect(of(text)).toEqual([...want].toSorted());
  });

  test('a name alone matches the session repository by name', () => {
    expect(of('Merge repo#446?')).toEqual([HERE]);
  });

  test('a name alone that no full name explains stays its own repository', () => {
    expect(of('Merge x#446?')).toEqual(['?/x']);
  });

  test('a name alone shared by two full names stays apart from both', () => {
    expect(of('Merge fork/x#446, other/x#446 or x#446?')).toEqual(['?/x', 'fork/x', 'other/x']);
  });

  test('the session repository matches whatever case gh gives it', () => {
    expect(of('Merge own/repo#446?', '446', 'Own/Repo')).toEqual([HERE]);
  });

  test('with the session repository unread, its full name counts as another repository', () => {
    expect(of('Merge own/repo#446?', '446', null)).toEqual(['own/repo']);
    expect(of('Merge #446?', '446', null)).toEqual([HERE]);
  });
});
