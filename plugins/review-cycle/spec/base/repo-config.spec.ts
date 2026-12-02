import { expect, test } from 'vitest';

import { ignoresOf } from '../../hooks/base/repo-config';

test('ignore patterns from the config', () => {
  expect(ignoresOf('{"ignore": ["dist/**", 3, ""]}')).toEqual([':(exclude,glob)dist/**']);
  expect(ignoresOf('not json')).toEqual([]);
  expect(ignoresOf(null)).toEqual([]);
});
