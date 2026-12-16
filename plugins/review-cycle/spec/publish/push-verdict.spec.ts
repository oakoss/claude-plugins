import { describe, expect, test } from 'vitest';

import { parseDryRun, type DefaultBranch } from '../../hooks/base/push-targets';
import { readCommand } from '../../hooks/base/shell/command';
import type { PushSpec } from '../../hooks/base/shell/git-args';
import { NO_GRANT, type PushLevel } from '../../hooks/publish/consent';
import {
  askingReason,
  coveredRefusal,
  neededFor,
  refusedTail,
  namesTag,
  pushOutcome,
  unasked,
  unnamedTarget,
} from '../../hooks/publish/push-verdict';

function specOf(command: string): PushSpec {
  const c = readCommand(command).classification;
  if (c.kind !== 'gated' || c.push === null) throw new Error(`not a push: ${command}`);
  return c.push;
}

const grant = (push: PushLevel) => ({ ...NO_GRANT, push });

describe('the request a push needs', () => {
  test.each([
    ['git push', 'push'],
    ['git push --force-with-lease', 'lease'],
    ['git push --force', 'bare'],
    ['git push origin +main', 'bare'],
  ])('%s needs %s', (command, needed) => {
    expect(neededFor(specOf(command))).toBe(needed);
  });
});

describe('what a grant covers', () => {
  const cases: [string, PushLevel, string | null][] = [
    ['git push', 'none', 'push'],
    ['git push', 'push', null],
    ['git push --force-with-lease', 'push', 'lease'],
    ['git push --force-with-lease', 'lease', null],
    ['git push --force', 'lease', 'bare'],
    ['git push --force', 'bare', null],
    ['git push', 'bare', null],
  ];
  test.each(cases)('%s under %s', (command, level, missing) => {
    expect(unasked(specOf(command), grant(level))).toBe(missing);
  });
});

// Output copied from git 2.56 `git push --dry-run --porcelain` runs.
const URL = '/tmp/remote.git';
const dry = (...lines: string[]) => [`To ${URL}`, ...lines, 'Done'].join('\n');
const MAIN = new Map<string, DefaultBranch>([[URL, { branch: 'main' }]]);
const BY_NAME = 'a plain yes to that question covers';
const TO_MAIN_WHY = 'it pushes to `main`, the default branch';

const core = (line: string) => askingReason(parseDryRun(dry(line)), MAIN, true);

describe("what git's dry run says a push updates", () => {
  test('reads each ref, its flag and its remote', () => {
    expect(
      parseDryRun(
        dry(
          '*\tHEAD:refs/heads/fix/x\t[new branch]',
          '*\trefs/tags/v1:refs/tags/v1\t[new tag]',
          "Would set upstream of 'fix/x' to 'fix/x' of 'origin'",
        ),
      ),
    ).toEqual([
      { flag: '*', from: 'HEAD', to: 'refs/heads/fix/x', url: URL },
      { flag: '*', from: 'refs/tags/v1', to: 'refs/tags/v1', url: URL },
    ]);
  });
  const cases: [string, string, string | null][] = [
    ['a new feature branch', '*\tHEAD:refs/heads/fix/x\t[new branch]', null],
    ['an up-to-date feature branch', '=\tHEAD:refs/heads/fix/x\t[up to date]', null],
    // A commit in the same command lands after the dry run, before the push.
    [
      'an up-to-date default branch',
      '=\trefs/heads/main:refs/heads/main\t[up to date]',
      TO_MAIN_WHY,
    ],
    ['the default branch', ' \trefs/heads/fix/x:refs/heads/main\tb65222b..9f4a349', TO_MAIN_WHY],
    ['a tag', '*\trefs/tags/v1:refs/tags/v1\t[new tag]', 'it pushes the tag `v1`'],
    ['a delete', '-\t:refs/heads/old\t[deleted]', 'it deletes `old`'],
    [
      'a forced update',
      '+\trefs/heads/x:refs/heads/x\t1..2 (forced update)',
      'it force-updates `x`',
    ],
  ];
  test.each(cases)('%s', (_name, line, reason) => {
    expect(askingReason(parseDryRun(dry(line)), MAIN)).toBe(reason);
  });
  test('a remote whose default branch could not be read asks, saying why', () => {
    const refs = parseDryRun(dry('*\tHEAD:refs/heads/fix/x\t[new branch]'));
    const unreadable = new Map<string, DefaultBranch>([[URL, { unreadable: 'fatal: no' }]]);
    expect(askingReason(refs, unreadable)).toBe(
      `the default branch of ${URL} could not be read (fatal: no)`,
    );
  });
  test('with the Publish gate off, only a force or a delete asks', () => {
    expect(core('+\trefs/heads/fix/x:refs/heads/fix/x\tabc...def (forced update)')).toBe(
      'it force-updates `fix/x`',
    );
    expect(core('-\t:refs/heads/old\t[deleted]')).toBe('it deletes `old`');
    expect(core(' \trefs/heads/main:refs/heads/main\tb65222b..9f4a349')).toBeNull();
    expect(core('*\trefs/tags/v1:refs/tags/v1\t[new tag]')).toBeNull();
  });
  // Measured: `git push -q --dry-run --porcelain` printed only `Done`.
  test('a dry run that names no ref asks', () => {
    expect(askingReason(parseDryRun('Done\n'), MAIN)).toBe(
      'its dry run named no ref it would update',
    );
  });
});

// A push's own reason to ask, recording each time it is checked.
function asked(reason: string | null) {
  const calls: number[] = [];
  const check = () => {
    calls.push(1);
    return Promise.resolve(reason);
  };
  return { calls, check };
}

const plainTarget = (
  refs: Parameters<typeof unnamedTarget>[0],
  defaults: ReadonlyMap<string, DefaultBranch>,
  named: readonly string[],
) => unnamedTarget(refs, defaults, named, 'push');
const refTo = (to: string) => [{ flag: ' ', to, url: URL }];
const gone = (to: string) => [{ flag: '-', to, url: URL }];

const MAIN_WHY = TO_MAIN_WHY;
const TAG_WHY = 'it pushes the tag `v1.2.0`';
const ALONG =
  ' (git may be sending it along with the one named: --no-follow-tags pushes only what the command names)';

describe('what a push the user asked for must name', () => {
  test.each([
    ['refs/heads/main', [], TO_MAIN_WHY],
    ['refs/heads/main', ['main'], null],
    ['refs/heads/fix/x', [], null],
    ['refs/tags/v1.2.0', [], TAG_WHY],
    ['refs/tags/v1.2.0', ['tag:*'], null],
    ['refs/tags/v1.2.0', ['tag:1.2.0'], null],
    // Another tag was named: git may be sending this one along with it.
    ['refs/tags/v1.2.0', ['tag:v1'], `${TAG_WHY}${ALONG}`],
    ['refs/tags/v1.2.0', ['main'], TAG_WHY],
  ] as const)('%s named by %j', (to, named, why) => {
    expect(plainTarget(refTo(to), MAIN, named)?.why ?? null).toBe(why);
  });
  test('naming a tag covers pushing it, never deleting it', () => {
    const tags = ['tag:v1.2.0', 'tag:v1.3.0'];
    expect(plainTarget(gone('refs/tags/v1.2.0'), MAIN, tags)).toEqual({
      why: 'it deletes the tag `v1.2.0`',
      offers: null,
    });
    expect(plainTarget(gone('refs/tags/v1.2.0'), MAIN, ['tag:*'])?.offers).toBeNull();
    // A branch that is not the default is covered as under any push grant.
    expect(plainTarget(gone('refs/heads/fix/x'), MAIN, tags)).toBeNull();
    expect(plainTarget(refTo('refs/heads/fix/x'), MAIN, tags)).toBeNull();
  });
  test('an opt-in it could not read is named beside the default branch', () => {
    const unread = new Map<string, DefaultBranch>([[URL, { branch: 'main', optIn: 'X' }]]);
    expect(plainTarget(refTo('refs/heads/main'), unread, [])?.why).toBe(
      'it pushes to `main`, the default branch (X)',
    );
  });
  test('the step it suggests names the target', () => {
    expect(plainTarget(refTo('refs/heads/main'), MAIN, [])?.offers).toEqual([
      { step: 'push', branch: 'main' },
    ]);
    expect(plainTarget(refTo('refs/tags/v1.2.0'), MAIN, [])?.offers).toEqual([
      { step: 'push-tag', tag: 'v1.2.0' },
    ]);
  });
  test('a default branch it cannot read is taken to be main or master', () => {
    expect(plainTarget(refTo('refs/heads/main'), new Map(), [])?.why).toBe(MAIN_WHY);
    expect(plainTarget(refTo('refs/heads/develop'), new Map(), [])).toBeNull();
  });
  test('an up-to-date or rejected ref lands nothing', () => {
    const upToDate = [{ flag: '=', from: 'refs/heads/main', to: 'refs/heads/main', url: URL }];
    expect(plainTarget(upToDate, MAIN, [])).toBeNull();
    const rejected = [{ flag: '!', to: 'refs/heads/main', url: URL }];
    expect(plainTarget(rejected, MAIN, [])).toBeNull();
  });
  test('deleting the default branch is never covered, even when named', () => {
    const del = [{ flag: '-', from: '', to: 'refs/heads/main', url: URL }];
    expect(plainTarget(del, MAIN, ['main'])).toEqual({
      why: 'it deletes `main`, the default branch',
      offers: null,
    });
  });
  test('a tag is named by its name, with or without a v, or by any-tag', () => {
    expect(namesTag(['tag:*'], 'v2')).toBe(true);
    expect(namesTag(['tag:v2'], '2')).toBe(true);
    expect(namesTag(['tag:review-cycle@0.27.0'], 'review-cycle@0.27.0')).toBe(true);
    expect(namesTag(['tag:0.2.0'], 'v0.3.0')).toBe(false);
  });
});

describe('what a push not covered may do', () => {
  test('a covered push runs and checks nothing', async () => {
    const a = asked('x');
    expect(await pushOutcome(null, false, a.check)).toEqual({ kind: 'covered' });
    expect(a.calls).toEqual([]);
  });
  test('a plain push something lets through runs unasked unless it always asks', async () => {
    expect(await pushOutcome('push', true, asked(null).check)).toEqual({ kind: 'unasked' });
    expect(await pushOutcome('push', true, asked('it pushes a tag').check)).toEqual({
      kind: 'refused',
      missing: 'push',
      always: 'it pushes a tag',
    });
  });
  test('nothing lets it through, or it forces: refused, with nothing checked', async () => {
    for (const [missing, lets] of [
      ['push', false],
      ['lease', true],
      ['bare', true],
    ] as const) {
      const a = asked('x');
      expect(await pushOutcome(missing, lets, a.check)).toEqual({
        kind: 'refused',
        missing,
        always: null,
      });
      expect(a.calls).toEqual([]);
    }
  });
});

describe('what a push that still needs something says, on either path', () => {
  const change = { change: { why: 'it names no branch', fix: 'Name one.' } };
  const tag = {
    unnamed: { why: 'it pushes the tag `v1`', offers: [{ step: 'push-tag' as const, tag: 'v1' }] },
  };
  const never = { unnamed: { why: 'it deletes the tag `v1`', offers: null } };
  test('asked for, it says what the request still lacks', () => {
    expect(coveredRefusal(change, 'cmd')).toBe(
      'the user asked for a push, but it names no branch, so nothing ran. Name one.',
    );
    expect(coveredRefusal(tag, 'cmd')).toMatch(
      /so nothing ran\. To push there, .*\{"step":"push-tag","version":"v1"\}.*a plain yes to that question covers it\..* The command: cmd$/,
    );
    expect(coveredRefusal(never, 'cmd')).toContain('The gate never does that for the user.');
    expect(coveredRefusal(never, 'cmd')).not.toContain(BY_NAME);
  });
  test('two refs each need their own command and grant', () => {
    const two = {
      unnamed: {
        why: 'x',
        offers: [
          { step: 'push' as const, branch: 'main' },
          { step: 'push-tag' as const, tag: 'v1' },
        ],
      },
    };
    expect(coveredRefusal(two, 'cmd')).toContain('run it as one command for each of these');
    expect(coveredRefusal(two, 'cmd')).toContain(
      'the question "Push `main` to `origin` and push the `v1` tag?"',
    );
    expect(coveredRefusal(two, 'cmd').split(BY_NAME)).toHaveLength(2);
    expect(coveredRefusal(two, 'cmd')).toContain(
      "no stop word in it (wait, not yet, hold, don't) is about that step",
    );
  });
  test('refused, it asks what a grant must name, or says no answer covers it', () => {
    expect(refusedTail(tag, 'cmd', null)).toContain('{"step":"push-tag","version":"v1"}');
    expect(refusedTail(never, 'cmd', null)).toMatch(
      /^Even asked for, it deletes the tag `v1`, and the gate never does that/,
    );
    expect(refusedTail(never, 'cmd', null)).not.toContain(BY_NAME);
    expect(refusedTail(change, 'cmd', null)).toBe(
      'No answer lets it run as written: it names no branch. Name one.',
    );
    // The reason the refusal already gave is not given again.
    expect(refusedTail(change, 'cmd', 'it names no branch')).toBe(
      'No answer lets it run as written. Name one.',
    );
  });
});
