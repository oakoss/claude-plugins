// The init skill tells the user which /config switch to check when the gate
// seems missing, and the README which switch does what. Both read the keys and
// titles from plugin.json, so a renamed key or title fails here, not in a
// user's session.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';

import { expectAnchors, REPO_ROOT } from './agents';

const read = (file: string) =>
  readFileSync(path.join(REPO_ROOT, 'plugins/review-cycle', file), 'utf8');

const manifest = JSON.parse(read('.claude-plugin/plugin.json')) as {
  userConfig: Record<string, { title: string; default?: unknown; options?: unknown }>;
};
const SWITCHES = ['enabled', 'publish'] as const;

test('the two gate switches are the manifest rows the prose names', () => {
  const rows = SWITCHES.map((key) => manifest.userConfig[key]);
  expect(rows.map((r) => r?.title)).toEqual(['Review gate', 'Publish gate']);
  expect(rows[0]?.default).toBe(true);
  // /config draws the choice it holds; follow takes the Review gate's value (base/switches.ts).
  expect(rows[1]?.options).toEqual(['follow', 'on', 'off']);
  expect(rows[1]?.default).toBe('follow');
});

test('the init skill and the README name both switches by key and title', () => {
  for (const [file, text] of [
    ['init', read('skills/init/SKILL.md')],
    ['README', read('README.md')],
  ] as const) {
    expectAnchors(
      text,
      file,
      SWITCHES.flatMap((key) => {
        const title = manifest.userConfig[key]?.title ?? key;
        return [
          [`review-cycle.${key}`, `names the ${key} key as /config stores it`],
          [title, `names the row as /config titles it: ${title}`],
        ] as const;
      }),
    );
  }
});

test('the README says the Publish gate follows the Review gate by default', () => {
  expectAnchors(read('README.md'), 'README', [
    ['`follow`, the default, takes the Review gate', 'the inheritance a user would not guess'],
    [
      'only a release, a force push, a remote delete and a merge with `--admin` still need you',
      'what the Publish gate keeps when off (publish/ladder.ts isCore)',
    ],
  ]);
});
