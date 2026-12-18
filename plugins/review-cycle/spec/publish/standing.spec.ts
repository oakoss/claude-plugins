import { describe, expect, test } from 'vitest';

import type { GhAction } from '../../hooks/base/github';
import { grantFor, refsFor, targetsFor } from '../../hooks/publish/act-on';
import { NO_GRANT } from '../../hooks/publish/consent';
import { offerOf } from '../../hooks/publish/offers';
import {
  firstFit,
  fits,
  isSpent,
  isStandingGrant,
  mergedPull,
  releases,
  spent,
  shipHasPushed,
  shipLayers,
  type StandingGrant,
} from '../../hooks/publish/standing';

const standing = (input: object): StandingGrant => {
  const c = offerOf(input);
  if ('error' in c) throw new Error(c.error);
  return {
    id: 'abc.1',
    record: '1-abc.1',
    step: c.offer.step,
    grant: grantFor(c.offer),
    refs: refsFor(c.offer),
    targets: targetsFor(c.offer),
    quote: 'q',
    at: 1,
    message: 1,
    held: false,
  };
};

const mergeOf = (...lookup: string[]): GhAction => ({
  kind: 'merge',
  admin: false,
  auto: false,
  lookup,
});
const merge = mergeOf('446');
const pr: GhAction = { kind: 'pr' };
const pushTo = (branch: string): GhAction => ({ kind: 'push', ref: { branch, repo: null } });
const updates = (...refs: string[]) => ({ git: refs.map((ref) => ({ ref, deletes: false })) });
const deletes = (ref: string) => ({ git: [{ ref, deletes: true }] });
const approve = (...lookup: string[]): GhAction => ({ kind: 'approve', lookup });

const deleteIn = (repo: string | null): GhAction => ({
  kind: 'push',
  ref: { asks: 'it deletes', force: false, branch: { name: 'old', repo, deletes: true } },
});
const tagIn = (repo: string | null): GhAction => ({
  kind: 'push',
  ref: { asks: 'it force-updates the tag', force: true, tag: 'v1', tagRepo: repo },
});
// Each grant remote's push URLs as git prints them after `To`.
type Urls = readonly string[] | { asks: string };
const ORIGIN: [string, Urls] = ['origin', ['github.com:o/r.git']];
const UPSTREAM: [string, Urls] = ['upstream', ['https://github.com/up/r.git']];
const remotesOf = (...r: [string, Urls][]) => new Map(r);
const at = (a: GhAction, here: string | null, remotes = remotesOf(ORIGIN)) => ({
  gh: [a],
  here,
  remotes,
});

const to = (ref: string, deletes: boolean, url?: string, remotes = remotesOf(ORIGIN)) => ({
  git: [{ ref, deletes, ...(url === undefined ? {} : { url }) }],
  remotes,
});

const deleteTo = (url?: string, remotes = remotesOf(ORIGIN)) =>
  to('refs/heads/old', true, url, remotes);

describe('a git push fits a grant only where its remote pushes', () => {
  const del = { ...standing({ step: 'delete', branch: 'old' }), remote: 'origin' };
  const push = { ...standing({ step: 'push', branch: 'old' }), remote: 'origin' };
  const tag = { ...standing({ step: 'push-tag', version: 'v1' }), remote: 'origin' };
  const toUpstream = { ...del, remote: 'upstream' };

  test.each([
    ['the same repository by SSH', 'github.com:o/r.git', true],
    ['the same repository by HTTPS', 'https://github.com/o/r', true],
    ['a fork of the same name', 'github.com:me/r.git', false],
    ['another repository', 'https://github.com/other/x', false],
    ['no URL the dry run named', '', false],
  ])('a delete to %s', (_name, url, want) => {
    expect(fits(del, deleteTo(url))).toBe(want);
  });

  test('a push or a tag to another repository does not fit', () => {
    expect(fits(push, to('refs/heads/old', false, 'github.com:o/r.git'))).toBe(true);
    expect(fits(push, to('refs/heads/old', false, 'github.com:me/r.git'))).toBe(false);
    expect(fits(tag, to('refs/tags/v1', false, 'github.com:o/r.git'))).toBe(true);
    expect(fits(tag, to('refs/tags/v1', false, 'github.com:me/r.git'))).toBe(false);
  });

  test('a GitLab subgroup URL matches as git prints it', () => {
    const gl = remotesOf(['origin', ['gitlab.example:g/sub/repo.git']]);
    expect(fits(del, deleteTo('gitlab.example:g/sub/repo.git', gl))).toBe(true);
  });

  test('a local path matches itself', () => {
    expect(fits(del, deleteTo('/remote.git', remotesOf(['origin', ['/remote.git']])))).toBe(true);
  });

  test('any of several push URLs', () => {
    const two = remotesOf(['origin', ['github.com:a/r.git', 'github.com:o/r.git']]);
    expect(fits(del, deleteTo('github.com:o/r.git', two))).toBe(true);
  });

  test('a remote whose URLs could not be read fits nothing', () => {
    const unread = remotesOf(['origin', { asks: 'reading failed' }]);
    expect(fits(del, deleteTo('github.com:o/r.git', unread))).toBe(false);
  });

  test("a grant names its remote: origin's push does not fit a grant on upstream", () => {
    const both = remotesOf(ORIGIN, UPSTREAM);
    expect(fits(toUpstream, deleteTo('github.com:o/r.git', both))).toBe(false);
    expect(fits(toUpstream, deleteTo('https://github.com/up/r.git', both))).toBe(true);
  });

  test('a push the gate did not judge carries no URL and is checked by its branch', () => {
    expect(fits(del, deleteTo())).toBe(true);
  });
});

describe("a GitHub write fits a grant only in its remote's repository", () => {
  const del = standing({ step: 'delete', branch: 'old' });
  const tagDel = standing({ step: 'force-push-tag', version: 'v1' });

  test.each([
    ['the placeholder, gh defaulting to it', null, 'o/r', true],
    ['the placeholder, gh defaulting to another repository', null, 'up/r', false],
    ['the placeholder with gh unread', null, null, false],
    ['the repository by name, gh defaulting to another', 'o/r', 'up/r', true],
    ['the repository in another case', 'O/R', 'o/r', true],
    ['the repository with its host', 'github.com/o/r', 'o/r', true],
    ['another repository', 'other/r', 'o/r', false],
    ['a fork of the same name', 'fork/r', 'o/r', false],
  ])('a delete in %s', (_name, repo, here, want) => {
    expect(fits(del, at(deleteIn(repo), here))).toBe(want);
  });

  test('a tag write in another repository does not fit', () => {
    expect(fits(tagDel, at(tagIn('o/r'), 'o/r'))).toBe(true);
    expect(fits(tagDel, at(tagIn('other/r'), 'o/r'))).toBe(false);
  });

  test('a grant on upstream fits writes to upstream, not to origin', () => {
    const up = { ...del, remote: 'upstream' };
    const both = remotesOf(ORIGIN, UPSTREAM);
    expect(fits(up, at(deleteIn('up/r'), 'o/r', both))).toBe(true);
    expect(fits(up, at(deleteIn('o/r'), 'o/r', both))).toBe(false);
  });

  test('a remote that names no repository, or one unread, fits no write', () => {
    expect(fits(del, at(deleteIn('o/r'), 'o/r', remotesOf(['origin', ['/remote.git']])))).toBe(
      false,
    );
    const unread = remotesOf(['origin', { asks: 'reading failed' }]);
    expect(fits(del, at(deleteIn('o/r'), 'o/r', unread))).toBe(false);
  });

  test('a host alias in the remote URL still names its repository', () => {
    const alias = remotesOf(['origin', ['gh-work:o/r.git']]);
    expect(fits(del, at(deleteIn('o/r'), 'o/r', alias))).toBe(true);
  });
});

const create = (head?: string): GhAction =>
  head === undefined ? { kind: 'pr' } : { kind: 'pr', head };
const stack = (step: 'push' | 'sync' | 'submit' | 'link'): GhAction => ({
  kind: 'stack',
  step,
  where: { remote: null },
});

describe('a pull request grant covers only the actions its question named', () => {
  const ready = standing({ step: 'pr', does: ['ready'] });
  const open = standing({ step: 'pr' });
  test.each([
    ['marking it ready', ready, { kind: 'pr', does: 'ready' }, true],
    ['opening one', ready, create(), false],
    ['reverting one', ready, { kind: 'pr', does: 'revert' }, false],
    ['linking a stack', ready, stack('link'), false],
    ['opening one, under an open grant', open, create(), true],
    ['linking a stack, under an open grant', open, stack('link'), true],
    ['marking it ready, under an open grant', open, { kind: 'pr', does: 'ready' }, false],
    [
      'reverting one, under a revert grant',
      standing({ step: 'pr', does: ['revert'] }),
      { kind: 'pr', does: 'revert' },
      true,
    ],
  ] as const)('%s fits: %s', (_, s, action, fit) => {
    expect(fits(s, { gh: [action as GhAction] })).toBe(fit);
  });
  test('a grant runs each action once in a command', () => {
    const twice: GhAction = { kind: 'pr', does: 'ready' };
    expect(fits(ready, { gh: [twice, twice] })).toBe(false);
  });
  test('only a grant to open one fits the push its branch needs', () => {
    expect(fits(open, updates('refs/heads/fix/x'))).toBe(true);
    expect(fits(ready, updates('refs/heads/fix/x'))).toBe(false);
  });
});

describe('a stack submit grant naming its new layers', () => {
  const layered = standing({ step: 'stack-submit', branches: ['three', 'four'] });
  test.each([
    ['a named layer', create('three'), true, 'kept'],
    ['the other named layer', create('four'), true, 'kept'],
    ['a layer it did not name', create('five'), false, 'kept'],
    ['a pull request naming no head', create(), false, 'kept'],
    ['the submit', stack('submit'), true, 'spent'],
  ] as const)('%s: fits %s, and the grant is %s after it', (_, action, fit, after) => {
    expect(fits(layered, { gh: [action] })).toBe(fit);
    const left = spent(layered, { gh: [action] });
    expect(isSpent(left.grant)).toBe(after === 'spent');
    if (after === 'kept') expect(left).toEqual(layered);
  });
  test('the stack push fits once, and leaves the submit covered', () => {
    const pushed = spent(layered, { gh: [stack('push')] });
    expect(fits(layered, { gh: [stack('push')] })).toBe(true);
    expect(pushed).toEqual({ ...layered, pushed: true });
    expect(fits(pushed, { gh: [stack('push')] })).toBe(false);
    expect(fits(pushed, { gh: [stack('submit')] })).toBe(true);
  });
  test('neither gh stack link nor sync fits it', () => {
    expect(fits(layered, { gh: [stack('link')] })).toBe(false);
    expect(fits(layered, { gh: [stack('sync')] })).toBe(false);
  });
  test('a standing ship names its layers, and whether its push has run', () => {
    const pushed = { ...layered, pushed: true } as const;
    expect(shipLayers([layered])).toEqual(['three', 'four']);
    expect(shipLayers([{ ...layered, held: true }])).toBeNull();
    expect(shipLayers([standing({ step: 'stack-submit' })])).toBeNull();
    expect(shipHasPushed([layered])).toBe(false);
    expect(shipHasPushed([pushed])).toBe(true);
    expect(shipHasPushed([{ ...pushed, held: true }])).toBe(false);
    expect(shipHasPushed([{ ...standing({ step: 'stack-submit' }), pushed: true }])).toBe(false);
  });
  test('without layers, a stack submit grant opens pull requests only through the submit', () => {
    const plain = standing({ step: 'stack-submit' });
    expect(fits(plain, { gh: [create()] })).toBe(false);
    expect(fits(plain, { gh: [stack('submit')] })).toBe(true);
    expect(spent(plain, { gh: [stack('push')] }).grant.push).toBe('none');
  });
});

describe('fits', () => {
  test('a push only to the refs it names', () => {
    const s = standing({ step: 'push', branch: 'fix/x' });
    expect(fits(s, updates('refs/heads/fix/x'))).toBe(true);
    expect(fits(s, updates('refs/heads/fix/y'))).toBe(false);
    expect(fits(s, updates('refs/heads/fix/x', 'refs/tags/v1'))).toBe(false);
    expect(fits(s, updates())).toBe(false);
  });
  test('a delete only by a delete grant, and an update never by one', () => {
    const push = standing({ step: 'push', branch: 'fix/x' });
    const del = standing({ step: 'delete', branch: 'fix/x' });
    expect(fits(push, deletes('refs/heads/fix/x'))).toBe(false);
    expect(fits(del, deletes('refs/heads/fix/x'))).toBe(true);
    expect(fits(del, updates('refs/heads/fix/x'))).toBe(false);
  });
  test('a held grant fits nothing', () => {
    const s = { ...standing({ step: 'merge', pulls: ['446'] }), held: true };
    expect(fits(s, { gh: [merge] })).toBe(false);
  });
  test('a release by version fits the push of its tag', () => {
    const s = standing({ step: 'release', versions: ['v1'] });
    expect(fits(s, updates('refs/tags/v1'))).toBe(true);
    expect(fits(s, { gh: [{ kind: 'release', tag: 'v1' }] })).toBe(true);
  });
  test('a gh-stack push fits no git push', () => {
    const s = standing({ step: 'stack-push' });
    expect(fits(s, updates('refs/heads/fix/x'))).toBe(false);
    const stack: GhAction = { kind: 'stack', step: 'push', where: { remote: null } };
    expect(fits(s, { gh: [stack] })).toBe(true);
  });
  test('GitHub steps of the kinds it grants', () => {
    const s = standing({ step: 'merge', pulls: ['446'] });
    expect(fits(s, { gh: [merge] })).toBe(true);
    expect(fits(s, { gh: [pr] })).toBe(false);
    expect(fits(s, { gh: [merge, pr] })).toBe(false);
    expect(fits(s, { gh: [{ kind: 'unread', why: 'x' }] })).toBe(false);
  });
  test('a pull request grant fits the push of a branch it needs, and no tag or delete', () => {
    const s = standing({ step: 'pr' });
    expect(fits(s, updates('refs/heads/fix/x'))).toBe(true);
    expect(fits(s, updates('refs/tags/v1'))).toBe(false);
    expect(fits(s, deletes('refs/heads/fix/x'))).toBe(false);
  });
  test('a merge grant fits a stack merge, and a release grant a merge', () => {
    const stackMerge: GhAction = { kind: 'stack-merge', target: 3 };
    expect(fits(standing({ step: 'merge', pulls: ['2', '3'] }), { gh: [stackMerge] })).toBe(true);
    expect(fits(standing({ step: 'release', versions: ['v1'] }), { gh: [merge] })).toBe(true);
    expect(fits(standing({ step: 'approve', pulls: ['446'] }), { gh: [stackMerge] })).toBe(false);
  });
  test('a pull request grant fits gh stack link, not a stack push', () => {
    const s = standing({ step: 'pr' });
    const link: GhAction = { kind: 'stack', step: 'link', where: { remote: null } };
    const push: GhAction = { kind: 'stack', step: 'push', where: { remote: null } };
    expect(fits(s, { gh: [link] })).toBe(true);
    expect(fits(s, { gh: [push] })).toBe(false);
  });
  test('a write past review fits a push grant for its branch', () => {
    const s = standing({ step: 'push', branch: 'fix/x' });
    const write: GhAction = { kind: 'unreviewed', why: 'x', ref: { branch: 'fix/x', repo: null } };
    expect(fits(s, at(write, 'o/r'))).toBe(true);
  });
  test('a GitHub push to the branch it names', () => {
    const s = standing({ step: 'push', branch: 'fix/x' });
    expect(fits(s, at(pushTo('fix/x'), 'o/r'))).toBe(true);
    expect(fits(s, at(pushTo('main'), 'o/r'))).toBe(false);
    expect(fits(s, at({ kind: 'push', ref: { head: ['7'] } }, 'o/r'))).toBe(false);
  });
});

describe('mergedPull', () => {
  test.each([
    [['446'], null, '446'],
    [['446', '--repo', 'o/r'], 'o/r', '446'],
    [['446', '--repo', 'Other/X'], 'o/r', 'other/x#446'],
    [['https://github.com/other/x/pull/446'], 'o/r', 'other/x#446'],
    [['fix/x'], 'o/r', null],
  ])('%j in %s is %s', (lookup, here, pull) => {
    expect(mergedPull(lookup, here)).toBe(pull);
  });
  test('a merge it cannot name is none', () => {
    expect(mergedPull({ cannot: 'unnamed' }, 'o/r')).toBeNull();
  });
});

describe('spent', () => {
  test('a pull request action that ran leaves the others its grant names', () => {
    const s = standing({ step: 'pr', does: ['open', 'ready'] });
    const opened = spent(s, { gh: [{ kind: 'pr' }] });
    expect(opened.grant.prDoes).toEqual(['ready']);
    expect(isSpent(spent(opened, { gh: [{ kind: 'pr', does: 'ready' }] }).grant)).toBe(true);
  });
  test('a merge of several loses only the one that merged', () => {
    const s = standing({ step: 'merge', pulls: ['377', '378'] });
    const one = spent(s, { gh: [mergeOf('377')] });
    expect(one.grant).toMatchObject({ merge: true, mergeNamed: ['378'] });
    expect(isSpent(spent(one, { gh: [mergeOf('378')] }).grant)).toBe(true);
  });
  test("a merge of another repository's pull request spends no grant for this one's", () => {
    const s = standing({ step: 'merge', pulls: ['446'] });
    const other = spent(s, { gh: [mergeOf('446', '--repo', 'other/x')], here: 'o/r' });
    expect(other.grant).toEqual(s.grant);
    const here = spent(s, { gh: [mergeOf('446', '--repo', 'o/r')], here: 'o/r' });
    expect(isSpent(here.grant)).toBe(true);
  });
  test('a merge its words do not name spends only the grant it was judged by', () => {
    const s = standing({ step: 'merge', pulls: ['446'] });
    expect(spent(s, { gh: [mergeOf('fix/x')] }).grant).toEqual(s.grant);
    expect(isSpent(spent(s, { gh: [mergeOf('fix/x')] }, true).grant)).toBe(true);
  });
  test('a push is spent by the push it covered, and a pull request by its own step', () => {
    const s = standing({ step: 'push-pr', branch: 'fix/x' });
    const pushed = spent(s, updates('refs/heads/fix/x'));
    expect(pushed.grant).toMatchObject({ push: 'none', pushNamed: [], pr: true });
    expect(isSpent(pushed.grant)).toBe(false);
    expect(isSpent(spent(pushed, { gh: [pr] }).grant)).toBe(true);
  });
  test('a release of several keeps each version until it is released', () => {
    const s = standing({ step: 'release', versions: ['v1', 'v2'] });
    const tagged = spent(s, updates('refs/tags/v1'));
    expect(tagged.grant).toMatchObject({ push: 'push', pushNamed: ['tag:v2'] });
    expect(tagged.refs).toEqual(['refs/tags/v2']);
    const released = spent(tagged, { gh: [{ kind: 'release', tag: 'v1' }] });
    expect(released.grant).toMatchObject({ release: true, releaseNamed: ['v2'] });
  });
  test('the merge that is a release spends both', () => {
    const s = standing({ step: 'merge-release', pulls: ['130'] });
    expect(isSpent(spent(s, { gh: [mergeOf('130')] }).grant)).toBe(true);
  });
  test('an approval is spent only by approving the pull request it names', () => {
    const s = standing({ step: 'approve', pulls: ['446'] });
    expect(spent(s, { gh: [approve('447')] })).toEqual(s);
    expect(spent(s, { gh: [{ kind: 'approve' }] })).toEqual(s);
    expect(isSpent(spent(s, { gh: [approve('446', '--repo', 'o/r')], here: 'o/r' }).grant)).toBe(
      true,
    );
  });
  test('an approval or reply fits only the pull request it names', () => {
    const approve = standing({ step: 'approve', pulls: ['446'] });
    expect(fits(approve, { gh: [{ kind: 'approve', lookup: ['446'] }] })).toBe(true);
    expect(fits(approve, { gh: [{ kind: 'approve', lookup: ['447'] }] })).toBe(false);
    expect(fits(approve, { gh: [{ kind: 'approve' }] })).toBe(false);
    const reply = standing({ step: 'comment', pulls: ['5'] });
    expect(fits(reply, { gh: [{ kind: 'comment', lookup: ['5'] }] })).toBe(true);
    expect(fits(reply, { gh: [{ kind: 'comment', lookup: ['6'] }] })).toBe(false);
  });
  test('a merge named by branch is read from what GitHub resolved it to', () => {
    const resolved = new Map([['fix/x', 'o/r#377']]);
    expect(mergedPull(['fix/x'], 'o/r', resolved)).toBe('377');
  });
  test('a reply stands through the replies it covers', () => {
    const s = standing({ step: 'comment', pulls: ['5'] });
    expect(spent(s, { gh: [{ kind: 'comment', thread: 'reply' }] })).toEqual(s);
  });
  test('a comment grant neither fits nor is spent by taking back what someone wrote', () => {
    const s = standing({ step: 'comment', pulls: ['5'] });
    const dismissal: GhAction = { kind: 'comment', moderates: true, lookup: ['5'] };
    expect(fits(s, { gh: [dismissal] })).toBe(false);
    expect(spent(s, { gh: [dismissal] })).toEqual(s);
  });
  test('a top-level comment spends only itself, leaving the replies on its pull request', () => {
    const s = standing({ step: 'comment', pulls: ['5'] });
    expect(spent(s, { gh: [{ kind: 'comment', lookup: ['6'] }] })).toEqual(s);
    const left = spent(s, { gh: [{ kind: 'comment', lookup: ['5'] }] });
    expect(fits(left, { gh: [{ kind: 'comment', lookup: ['5'] }] })).toBe(false);
    expect(fits(left, { gh: [{ kind: 'comment', thread: 'reply', lookup: ['5'] }] })).toBe(true);
  });
  test('a grant whose comment posted is kept and read back', () => {
    const left = spent(standing({ step: 'comment', pulls: ['5'] }), {
      gh: [{ kind: 'comment', lookup: ['5'] }],
    });
    expect(isStandingGrant(structuredClone(left))).toBe(true);
    expect(isStandingGrant({ ...left, commented: false })).toBe(false);
  });
  test('a gh-stack submit spends its push and its pull requests', () => {
    const s = standing({ step: 'stack-submit' });
    const submit: GhAction = { kind: 'stack', step: 'submit', where: { remote: null } };
    expect(isSpent(spent(s, { gh: [submit] }).grant)).toBe(true);
  });
});

// A push grant to `branch`, its id carried in the grant for firstFit's judge to read.
const grantOf = (id: string, branch = 'old'): StandingGrant => {
  const s = { ...standing({ step: 'push', branch }), remote: 'origin' };
  return { ...s, id, grant: { ...s.grant, mergeStack: [id] } };
};

// Lets through the ids in `allows`; the setting, judged as no grant, answers
// `settingAllows`.
const judgeOf = (allows: string[], settingAllows: boolean) => {
  const asked: string[] = [];
  const judge = (g: typeof NO_GRANT) => {
    const id = g === NO_GRANT ? 'setting' : (g.mergeStack[0] ?? 'unknown');
    asked.push(id);
    const ok = id === 'setting' ? settingAllows : allows.includes(id);
    return Promise.resolve(ok ? { ok: id } : { deny: `${id} lacks` });
  };
  return { asked, judge };
};

describe('firstFit', () => {
  const older = grantOf('older');
  const newer = grantOf('newer');
  const newest = grantOf('newest');
  const use = to('refs/heads/old', false, 'github.com:o/r.git');

  test('the newest fitting grant judges first, and its yes ends the search', async () => {
    const { asked, judge } = judgeOf(['older', 'newest'], true);
    const r = await firstFit([older, newer, newest], use, judge);
    expect(r).toEqual({ verdict: { ok: 'newest' }, by: newest });
    expect(asked).toEqual(['newest']);
  });

  test('a refusing grant passes to the next newest', async () => {
    const { asked, judge } = judgeOf(['older'], false);
    const r = await firstFit([older, newer, newest], use, judge);
    expect(r).toEqual({ verdict: { ok: 'older' }, by: older });
    expect(asked).toEqual(['newest', 'newer', 'older']);
  });

  test('refused by every grant, the setting alone may let it through', async () => {
    const { asked, judge } = judgeOf([], true);
    const r = await firstFit([older, newest], use, judge);
    expect(r).toEqual({ verdict: { ok: 'setting' }, by: null });
    expect(asked).toEqual(['newest', 'older', 'setting']);
  });

  test('refused by every grant and the setting, it reports what the newest lacks', async () => {
    const { asked, judge } = judgeOf([], false);
    const r = await firstFit([older, newer, newest], use, judge);
    expect(r).toEqual({ verdict: { deny: 'newest lacks' }, by: null });
    expect(asked).toEqual(['newest', 'newer', 'older', 'setting']);
  });

  test('a grant that does not fit is never asked', async () => {
    const { asked, judge } = judgeOf(['elsewhere', 'older'], false);
    const r = await firstFit([older, grantOf('elsewhere', 'other')], use, judge);
    expect(r).toEqual({ verdict: { ok: 'older' }, by: older });
    expect(asked).toEqual(['older']);
  });

  test('with no grant fitting, the setting decides', async () => {
    const { judge } = judgeOf([], false);
    expect(await firstFit([], use, judge)).toEqual({
      verdict: { deny: 'setting lacks' },
      by: null,
    });
  });
});

describe('releases', () => {
  const held = { ...standing({ step: 'merge', pulls: ['446'] }), held: true };
  test('a grant of the same step naming its targets', () => {
    expect(releases(standing({ step: 'merge', pulls: ['446', '447'] }), held)).toBe(true);
  });
  test('not a grant of another step, or of other targets', () => {
    expect(releases(standing({ step: 'approve', pulls: ['446'] }), held)).toBe(false);
    expect(releases(standing({ step: 'merge', pulls: ['447'] }), held)).toBe(false);
  });
  test("not a ship's grant releasing a stack submit that covers any pull request", () => {
    const broad = { ...standing({ step: 'stack-submit' }), held: true };
    const ship = standing({ step: 'stack-submit', branches: ['three', 'four'] });
    expect(releases(ship, broad)).toBe(false);
    expect(releases(standing({ step: 'stack-submit' }), broad)).toBe(true);
  });
  test('a pull request grant only for every action the held one names', () => {
    const open = { ...standing({ step: 'pr' }), held: true };
    expect(releases(standing({ step: 'pr', does: ['ready'] }), open)).toBe(false);
    expect(releases(standing({ step: 'pr', does: ['ready', 'open'] }), open)).toBe(true);
  });
});

describe('isSpent', () => {
  test('only an empty grant', () => {
    expect(isSpent(NO_GRANT)).toBe(true);
    expect(isSpent({ ...NO_GRANT, mergeStack: ['stack'] })).toBe(false);
    expect(isSpent({ ...NO_GRANT, comment: true })).toBe(false);
  });
});

describe('isStandingGrant', () => {
  test('takes one act_on made, and refuses one with a field off', () => {
    const s = standing({ step: 'merge', pulls: ['446'] });
    expect(isStandingGrant(structuredClone(s))).toBe(true);
    expect(isStandingGrant({ ...s, step: 'force' })).toBe(false);
    expect(isStandingGrant({ ...s, record: 1 })).toBe(false);
    expect(isStandingGrant({ ...s, quote: null })).toBe(false);
    expect(isStandingGrant({ ...s, id: undefined })).toBe(false);
    expect(isStandingGrant({ ...s, held: 'no' })).toBe(false);
  });
});
