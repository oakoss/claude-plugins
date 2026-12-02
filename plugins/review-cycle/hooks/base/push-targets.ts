// Where a git push goes: the refs a dry run says it updates, and each remote's
// default branch. Facts only; what a push may do with them is decided elsewhere.

import { firstLine, messageOf, type Git } from './git';
import { CONFIG_PATH, pushesToDefaultOf } from './repo-config';
import type { PushSpec } from './shell/git-args';

// One remote ref a `git push --dry-run --porcelain` would update: its flag
// (` ` fast-forward, `+` forced, `-` deleted, `*` new, `!` rejected, `=` up
// to date), the local source and full destination refs, the remote's URL, and
// the destination's tip before the push, abbreviated, when it has one.
export type DryRunRef = { flag: string; from?: string; to: string; url: string; old?: string };

export function parseDryRun(stdout: string): DryRunRef[] {
  const refs: DryRunRef[] = [];
  let url = '';
  for (const line of stdout.split('\n')) {
    if (line.startsWith('To ')) {
      url = line.slice(3).trim();
      continue;
    }
    const m = /^(.)\t([^\t]*)\t(.*)$/.exec(line);
    if (!m) continue;
    const [, flag = '', refspec = '', summary = ''] = m;
    const colon = refspec.indexOf(':');
    const ref: DryRunRef = {
      flag,
      from: refspec.slice(0, colon),
      to: refspec.slice(colon + 1),
      url,
    };
    const old = /^([0-9a-f]+)\.\.\.?[0-9a-f]+/.exec(summary)?.[1];
    refs.push(old === undefined ? ref : { ...ref, old });
  }
  return refs;
}

// A remote's default branch, or why it could not be read. `opened`: the
// remote's own copy opts in to `pushToDefaultBranch`; `optIn`: why it was unread.
export type DefaultBranch =
  | { branch: string; opened?: boolean; optIn?: string }
  | { unreadable: string };

// Git's own credential prompt fails instead of waiting, so the push asks.
const NO_PROMPT = { GIT_TERMINAL_PROMPT: '0' };
// Also after the push's options, to beat a -q or --verify; the leading
// --dry-run is the one no option value can swallow. Measured on git 2.56.
// A submodule push runs that submodule's hooks, which --no-verify misses.
const DRY_RUN = [
  '--dry-run',
  '--porcelain',
  '--no-verify',
  '--no-quiet',
  '--recurse-submodules=no',
];

export type PushTargets = {
  refs: DryRunRef[];
  defaults: Map<string, DefaultBranch>;
  failed: string | null;
};

// What `ls-remote --symref` leaves when it answers with no HEAD: an empty
// remote does (measured on git 2.56.1, CPL-530).
export const NO_DEFAULT_BRANCH = 'no default branch named';

// One dry run per push judged, shared by every check that reads its targets.
const targetsRead = new WeakMap<object, Promise<PushTargets>>();

export function pushTargets(
  git: Git,
  top: string,
  argv: NonNullable<PushSpec['argv']>,
): Promise<PushTargets> {
  const known = targetsRead.get(argv);
  if (known !== undefined) return known;
  const read = readPushTargets(git, top, argv);
  targetsRead.set(argv, read);
  return read;
}

// The refs a push updates, from a dry run with git's own push config applied,
// and the default branch of each remote it goes to. A dry run that fails
// still lists the refs it would update: one ref rejected does not stop the rest.
async function readPushTargets(
  git: Git,
  top: string,
  argv: NonNullable<PushSpec['argv']>,
): Promise<PushTargets> {
  const { config, args, end } = argv;
  const probe = ['--dry-run', ...args.slice(0, end), ...DRY_RUN, ...args.slice(end)];
  const dry = await git(['git', ...config, 'push', ...probe], { cwd: top, env: NO_PROMPT });
  const failed = dry.exitCode === 0 ? null : firstLine(dry.stderr) || `exit ${dry.exitCode}`;
  const refs = parseDryRun(dry.stdout);
  const defaults = new Map<string, DefaultBranch>();
  for (const url of new Set(refs.map((r) => r.url))) {
    const head = await git(['git', 'ls-remote', '--symref', url, 'HEAD'], {
      cwd: top,
      env: NO_PROMPT,
    });
    const branch = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(head.stdout)?.[1];
    if (head.exitCode === 0 && branch !== undefined) {
      // SHA-1 and SHA-256 repositories name objects in 40 or 64 hex digits.
      const tip = /^([0-9a-f]{40}(?:[0-9a-f]{24})?)\tHEAD$/m.exec(head.stdout)?.[1] ?? null;
      defaults.set(url, { branch, ...(await openedAt(git, top, tip)) });
    } else defaults.set(url, { unreadable: firstLine(head.stderr) || NO_DEFAULT_BRANCH });
  }
  return { refs, defaults, failed };
}

// Whether the remote's default branch, at `tip`, opts in to pushes there
// following the setting, and why not when its file could not be read. Read
// from the remote's copy, never the pushed one, so the push that adds the
// opt-in still asks. Every failure reads as off. A tip not fetched here and a
// missing file both make `git show` say the path "does not exist" (measured
// on git 2.56.1), so the tip is looked for first.
async function openedAt(
  git: Git,
  top: string,
  tip: string | null,
): Promise<{ opened: boolean; optIn?: string }> {
  if (tip === null) return { opened: false };
  try {
    const held = await git(['git', 'cat-file', '-e', `${tip}^{commit}`], {
      cwd: top,
      env: { GIT_NO_LAZY_FETCH: '1' },
    });
    if (held.exitCode !== 0) {
      return {
        opened: false,
        optIn: `this clone has not fetched the remote's default branch at ${tip.slice(0, 7)}, so the gate could not check it for a \`pushToDefaultBranch\` opt-in: run \`git fetch\` first`,
      };
    }
    const r = await git(['git', 'show', `${tip}:${CONFIG_PATH}`], {
      cwd: top,
      env: { GIT_NO_LAZY_FETCH: '1', ...NO_PROMPT },
    });
    if (r.exitCode !== 0) {
      // git words a path absent from the tree two ways, by whether it is on disk.
      return /does not exist|exists on disk, but not in/.test(r.stderr)
        ? { opened: false }
        : {
            opened: false,
            optIn: `its \`${CONFIG_PATH}\` could not be read (${firstLine(r.stderr)})`,
          };
    }
    const on = pushesToDefaultOf(r.stdout);
    return on === null
      ? {
          opened: false,
          optIn: `its \`${CONFIG_PATH}\` is not valid JSON, so its \`pushToDefaultBranch\` was not read`,
        }
      : { opened: on };
  } catch (error) {
    return {
      opened: false,
      optIn: `its \`${CONFIG_PATH}\` could not be read (${messageOf(error)})`,
    };
  }
}
