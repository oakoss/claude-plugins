// What a push would publish that no review saw. A path counts as published
// when the branch changed it since it left the default branch, and is covered
// when a review saw that content or the destination already holds it.

import {
  basesWith,
  defaultBases,
  failure,
  messageOf,
  must,
  named,
  reviewablePaths,
  sha,
  type Git,
} from '../base/git';
import { NO_DEFAULT_BRANCH, pushTargets } from '../base/push-targets';
import { EMPTY_TREE } from '../base/repo-config';
import { runTimeWords, type PushSpec } from '../base/shell/git-args';
import { remoteTips, stackPushed, type LeaseIo } from '../base/shell/stack';
import { coverageAt } from './coverage-git';
import { describeUncovered, uncoveredOf, type Review } from './witness';

export const REVIEW_FIRST =
  'Run `/review-cycle:review` on the branch, then push again; content already on the destination branch needs nothing.';

const RETRY = 'Push again once git answers, or the user can push it from their own terminal.';

const unchecked = (why: string, next: string) =>
  `${why}, so the gate cannot check that a reviewer saw what it publishes, and nothing ran. ${next}`;

type Findings = { unseen: string[]; failed: string[]; fixups: string[]; published: number };

// Before git 2.44 --autosquash folds only with -i, and Claude Code sets
// GIT_SEQUENCE_EDITOR=false, so `true` runs the planned todo unedited.
const FOLD = 'GIT_SEQUENCE_EDITOR=true git rebase -i --autosquash';

// What `git commit --fixup` and its siblings write, for autosquash to fold.
const FIXUP = /^(fixup|amend|squash)! /;

// Reviewers miss more in a large diff, so past this a push suggests a split.
export const LARGE_PUSH = 30;

function refusal(f: Findings): string | null {
  if (f.failed.length > 0) return unchecked(`git failed (${f.failed.join('; ')})`, RETRY);
  if (f.fixups.length > 0) {
    return `it publishes fixup commits not yet folded in (${f.fixups.join('; ')}), so nothing ran. Fold them with \`${FOLD} <base> </dev/null\`, where <base> is the status tool's \`reviewBase\` before the branch's first push and its upstream (\`@{u}\`) after it, or \`--root\` when no remote holds any of it, then push again.`;
  }
  if (f.unseen.length > 0) {
    return `it publishes content no reviewer saw (${f.unseen.join('; ')}), so nothing ran. ${REVIEW_FIRST}`;
  }
  return null;
}

export type Coverage = { deny: string } | { note: string | null };

function verdictOf(f: Findings): Coverage {
  const refused = refusal(f);
  if (refused !== null) return { deny: refused };
  return {
    note:
      f.published > LARGE_PUSH
        ? `review-cycle: this push publishes ${f.published} changed files. Reviewers miss more in a diff that size; suggest to the user splitting the next change into smaller pull requests or gh-stack layers.`
        : null,
  };
}

// The refusal of `gh stack push` or `submit` for what it publishes, or a note
// for one that may run.
export async function stackUnreviewed(
  git: Git,
  root: string,
  io: LeaseIo,
  remote: string | null,
  reviews: readonly Review[],
): Promise<Coverage> {
  const pushed = await stackPushed(remote, io);
  if ('asks' in pushed) {
    return {
      deny: unchecked(
        `the gate cannot tell what the stack's push publishes (${pushed.asks})`,
        'remedy' in pushed ? pushed.remedy : RETRY,
      ),
    };
  }
  const pushes = pushed.layers.map((l) => ({
    from: `refs/heads/${l.branch}`,
    to: `refs/heads/${l.branch}`,
    old: l.old,
    defaultBranch: pushed.trunk,
  }));
  return verdictOf(await unreviewedPublished(git, root, pushes, reviews));
}

// The refusal of `gh stack link` for the branches it pushes, or a note. With
// no default branch read, everything each branch holds is checked.
export async function branchesUnreviewed(
  git: Git,
  root: string,
  io: LeaseIo,
  remote: string | null,
  branches: readonly string[],
  defaultBranch: string | null,
  reviews: readonly Review[],
): Promise<Coverage> {
  // gh-stack pushes only the names that exist here, to the first one's remote;
  // the rest it links by their open pull request (`pushBranchArgs`, gh-stack).
  const local: string[] = [];
  for (const b of branches) {
    if ((await commitOf(git, root, `refs/heads/${b}`)) !== null) local.push(b);
  }
  if (local.length === 0) return { note: null };
  // The remote's tips only spare what it already holds; unread, all is checked.
  const read = await remoteTips(remote, local[0] ?? null, io);
  const tips = 'asks' in read ? new Map<string, string>() : read;
  const pushes = local.map((b) => ({
    from: `refs/heads/${b}`,
    to: `refs/heads/${b}`,
    old: tips.get(b) ?? null,
    defaultBranch,
  }));
  return verdictOf(await unreviewedPublished(git, root, pushes, reviews));
}

// The refusal of a `git push` for what it publishes, or a note for one that
// may run. The refs come from the same dry run the push's consent read.
export async function gitPushUnreviewed(
  git: Git,
  root: string,
  spec: PushSpec,
  reviews: readonly Review[],
): Promise<Coverage> {
  if (spec.argv === null) {
    const { why, fix } = runTimeWords(spec);
    return { deny: unchecked(why, fix) };
  }
  // A dry run before that step would read targets the step can change.
  if (spec.after !== null) {
    return {
      deny: unchecked(
        `\`git ${spec.after}\` runs before it in the same command, which can change where it goes`,
        'Run that step on its own first, and the push is judged after it.',
      ),
    };
  }
  const targets = await pushTargets(git, root, spec.argv);
  if (targets.failed !== null) {
    return { deny: unchecked(`a dry run of it failed (${targets.failed})`, RETRY) };
  }
  const pushes: Published[] = [];
  for (const ref of targets.refs) {
    if (ref.flag === '=' || ref.flag === '!' || !ref.from) continue;
    const d = targets.defaults.get(ref.url);
    // A remote naming no HEAD (an empty one, or one whose HEAD is unborn) gives
    // no base, so everything the tip holds is checked.
    const empty = d !== undefined && 'unreadable' in d && d.unreadable === NO_DEFAULT_BRANCH;
    if (!empty && (d === undefined || 'unreadable' in d)) {
      return {
        deny: unchecked(
          `the default branch of ${ref.url} could not be read (${d === undefined ? 'not read' : d.unreadable})`,
          RETRY,
        ),
      };
    }
    const defaultBranch = d !== undefined && 'branch' in d ? d.branch : null;
    pushes.push({ from: ref.from, to: ref.to, old: ref.old ?? null, defaultBranch });
  }
  return verdictOf(await unreviewedPublished(git, root, pushes, reviews));
}

// A remote's default branch as this repository last read it: the branch its
// HEAD names, else main or master, whichever it has a copy of.
async function localDefault(git: Git, root: string, remote: string): Promise<string | null> {
  const head = await named(
    'git symbolic-ref',
    git(['git', 'symbolic-ref', '-q', `refs/remotes/${remote}/HEAD`], { cwd: root }),
  );
  if (head.exitCode > 1) throw new Error(failure('git symbolic-ref', head));
  const headName =
    head.exitCode === 0 ? head.stdout.trim().replace(`refs/remotes/${remote}/`, '') : '';
  for (const name of [headName, 'main', 'master']) {
    if (name !== '' && (await commitOf(git, root, `refs/remotes/${remote}/${name}`)) !== null)
      return name;
  }
  return null;
}

// Every remote's copy of `branch`, each the command pushed at its tip before it.
async function copiesBefore(
  git: Git,
  root: string,
  branch: string,
  moved: ReadonlyMap<string, string | null>,
): Promise<(string | null)[]> {
  const r = await must(
    'git for-each-ref',
    git(
      ['git', 'for-each-ref', '--format=%(objectname)%09%(refname)', `refs/remotes/*/${branch}`],
      {
        cwd: root,
      },
    ),
  );
  return r.stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const fields = line.split('\t');
      const ref = fields.at(-1) ?? '';
      return moved.has(ref) ? (moved.get(ref) ?? null) : sha(fields[0] ?? '');
    });
}

// A note on what a push the gate did not judge, such as one a script made,
// published that no review saw, or null. `name` is the remote-tracking ref
// the push moved, as `origin/feat`. Content reached without moving that ref,
// such as a pull by URL, reads as the push's own: only the remote knows better.
export async function pushedUnreviewed(
  git: Git,
  root: string,
  pushed: readonly { name: string; id: string; old: string | null }[],
  reviews: readonly Review[],
): Promise<string | null> {
  const listed = await must('git remote', git(['git', 'remote'], { cwd: root }));
  // A remote's name may hold a slash, so the longest that prefixes the ref is it.
  const remotes = listed.stdout
    .split('\n')
    .map((r) => r.trim())
    .filter(Boolean)
    .toSorted((a, b) => b.length - a.length);
  const moved = new Map(pushed.map((p) => [`refs/remotes/${p.name}`, p.old]));
  const pushes: Published[] = [];
  for (const p of pushed) {
    const remote = remotes.find((r) => p.name.startsWith(`${r}/`));
    if (remote === undefined) continue;
    const branch = p.name.slice(remote.length + 1);
    const defaultBranch = await localDefault(git, root, remote);
    pushes.push({
      from: p.id,
      to: `refs/heads/${branch}`,
      old: p.old,
      defaultBranch,
      // A copy this command pushed already holds the tip, so it counts at its old one.
      ...(branch === defaultBranch && { copies: await copiesBefore(git, root, branch, moved) }),
    });
  }
  const f = await unreviewedPublished(git, root, pushes, reviews);
  if (f.failed.length > 0) {
    return `review-cycle could not check whether this command's push published content no reviewer saw (${f.failed.join('; ')}). Tell the user.`;
  }
  if (f.unseen.length === 0) return null;
  return `review-cycle: this command pushed content no reviewer saw (${f.unseen.join('; ')}), past the gate, which checks only a push it can read. Tell the user, and offer to review it with /review-cycle:review.`;
}

// One ref a push updates: what it sends, where, the destination's tip before
// it when there is one, and the default branch of the remote it goes to, null
// for a remote that has none yet. `copies`, when given, are that branch's
// copies to measure from, in place of the remotes' copies now.
export type Published = Readonly<{
  from: string;
  to: string;
  old: string | null;
  defaultBranch: string | null;
  copies?: readonly (string | null)[];
}>;

async function commitOf(git: Git, root: string, rev: string): Promise<string | null> {
  const argv = ['git', 'rev-parse', '--verify', '-q', `${rev}^{commit}`];
  const r = await named(`git rev-parse ${rev}`, git(argv, { cwd: root }));
  return r.exitCode === 0 ? sha(r.stdout) : null;
}

// The paths `tip` changed since it left the default branch, by every remote's
// copy of that branch: a fork whose own copy lags upstream would otherwise
// count upstream's work as the branch's (measured, CPL-530). With no copy
// sharing its history, everything the tip holds.
async function branchPaths(
  git: Git,
  root: string,
  tip: string,
  defaultBranch: string | null,
  copies: readonly (string | null)[] | undefined,
): Promise<string[]> {
  let paths: string[] | null = null;
  if (defaultBranch !== null) {
    const bases =
      copies === undefined
        ? await defaultBases(git, root, tip, defaultBranch)
        : await basesWith(git, root, tip, copies);
    for (const base of new Set(bases)) {
      const listed = await reviewablePaths(git, root, base, tip);
      const both = new Set(listed);
      paths = paths === null ? listed : paths.filter((p) => both.has(p));
    }
  }
  return paths ?? reviewablePaths(git, root, EMPTY_TREE, tip);
}

// Each ref's paths no review saw, and each ref git could not answer for.
export async function unreviewedPublished(
  git: Git,
  root: string,
  pushes: readonly Published[],
  reviews: readonly Review[],
): Promise<Findings> {
  const f: Findings = { unseen: [], failed: [], fixups: [], published: 0 };
  for (const p of pushes) {
    const name = p.to.replace(/^refs\/(heads|tags)\//, '');
    let tip: string | null;
    let subjects: string;
    try {
      tip = await commitOf(git, root, p.from);
      if (tip === null) {
        f.failed.push(`${name}: git could not resolve \`${p.from}\``);
        continue;
      }
      // Commits no remote holds yet are the ones this push sends.
      const argv = ['git', 'log', '--format=%s', tip, '--not', '--remotes'];
      const log = await must('git log', git(argv, { cwd: root }));
      subjects = log.stdout;
    } catch (error) {
      f.failed.push(`${name}: ${messageOf(error)}`);
      continue;
    }
    const folds = subjects.split('\n').filter((s) => FIXUP.test(s));
    if (folds.length > 0) {
      f.fixups.push(`${name}: ${folds.length} (${folds[0]})`);
      continue;
    }
    // An old tip git does not hold leaves more to check; a lookup the runner
    // gives up on is a git failure, not content no review saw.
    let old: string | null = null;
    try {
      if (p.old !== null) old = await commitOf(git, root, p.old);
    } catch (error) {
      f.failed.push(`${name}: ${messageOf(error)}`);
      continue;
    }
    let paths: string[];
    try {
      paths = await branchPaths(git, root, tip, p.defaultBranch, p.copies);
    } catch (error) {
      f.failed.push(`${name}: ${messageOf(error)}`);
      continue;
    }
    if (old !== null) {
      const moved = await reviewablePaths(git, root, old, tip).catch(() => null);
      if (moved !== null) {
        const differs = new Set(moved);
        paths = paths.filter((path) => differs.has(path));
      }
    }
    f.published += paths.length;
    const c = await coverageAt(git, root, paths, tip, reviews);
    if (c.unread > 0) {
      f.failed.push(`${name}: git could not compare ${c.unread} reviewed tree(s) with it`);
      continue;
    }
    const rows = uncoveredOf(c.rows);
    if (rows.length > 0) f.unseen.push(`${name}: ${describeUncovered(rows)}`);
  }
  return f;
}
