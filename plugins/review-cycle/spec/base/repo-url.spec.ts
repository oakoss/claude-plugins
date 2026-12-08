import { describe, expect, test } from 'vitest';

import { remoteIdentity, repoOf } from '../../hooks/base/repo-url';

describe('repoOf', () => {
  test.each([
    ['git@github.com:o/r.git', 'github.com/o/r'],
    ['https://github.com/o/r', 'github.com/o/r'],
    ['https://github.com/O/R.git/', 'github.com/o/r'],
    ['ssh://git@github.com/o/r.git', 'github.com/o/r'],
    ['/remote.git', null],
    ['file:///remote.git', null],
    ['https://github.com/o', null],
  ])('%s is %j', (url, want) => {
    expect(repoOf(url)).toBe(want);
  });
});

describe('remoteIdentity', () => {
  test('two URLs of one repository read the same', () => {
    expect(remoteIdentity('git@github.com:o/r.git')).toBe(remoteIdentity('https://github.com/o/r'));
  });

  test('a fork and its upstream read apart', () => {
    expect(remoteIdentity('git@github.com:me/r.git')).not.toBe(
      remoteIdentity('git@github.com:o/r.git'),
    );
  });

  test('a local path reads as itself', () => {
    expect(remoteIdentity(' /remote.git\n')).toBe('/remote.git');
  });
});
