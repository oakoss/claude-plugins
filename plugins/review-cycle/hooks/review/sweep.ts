// Ends what a review cycle's legs left running in its scratch directory, then
// removes it. Takes its process runner and clock as parameters, so it holds no
// `$` and runs against real processes in tests.

export type Run = (argv: string[]) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
export type Sleep = (ms: number) => Promise<void>;

export type Swept = { dir: string; stopped: number; removed: boolean; errors: string[] };

// Time a TERM, then a KILL, gets before the next look.
const GRACE_MS = 500;

// The path followed by anything that cannot continue a file name, so a quoted
// or `;`-ended mention matches and `<dir>.log` or `<dir>-old` does not.
function patternOf(dir: string): string {
  const escaped = dir.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  return `${escaped}([^-.A-Za-z0-9_]|$)`;
}

function pidsIn(stdout: string, own: number): Set<number> {
  const pids = new Set<number>();
  for (const line of stdout.split('\n')) {
    const pid = Number(line.trim());
    if (Number.isInteger(pid) && pid > 1 && pid !== own) pids.add(pid);
  }
  return pids;
}

// pgrep as well as lsof: a reader blocked opening a pipe under `dir` holds no
// file yet, so lsof misses it. Exit 1 is "no match" for both; a death by
// signal also reads as 1 through the runner, which no look here can tell apart.
async function holders(run: Run, dir: string, own: number, errors: string[]): Promise<Set<number>> {
  const pids = new Set<number>();
  const lsof = await run(['lsof', '-t', '+D', dir]);
  if (lsof.exitCode > 1)
    errors.push(`lsof failed: ${lsof.stderr.trim() || `exit ${lsof.exitCode}`}`);
  for (const pid of pidsIn(lsof.stdout, own)) pids.add(pid);
  const pgrep = await run(['pgrep', '-f', patternOf(dir)]);
  if (pgrep.exitCode > 1)
    errors.push(`pgrep failed: ${pgrep.stderr.trim() || `exit ${pgrep.exitCode}`}`);
  for (const pid of pidsIn(pgrep.stdout, own)) pids.add(pid);
  return pids;
}

function listed(pids: Set<number>): string[] {
  return [...pids].map(String);
}

export type SweepOptions = Readonly<{
  // Leave the directory, ending nothing, when a process holds it or the look
  // for one failed: it may belong to another session that is still working.
  spareInUse?: boolean;
  // mise's trusted-configs directory (miseTrustDir), or null for none.
  trustDir?: string | null;
}>;

// Where mise keeps a trust: a symlink in this directory pointing at the
// trusted path. mise's own lookup order; null without a home to fall back on.
export function miseTrustDir(
  env: Readonly<{ MISE_STATE_DIR?: string; XDG_STATE_HOME?: string; HOME?: string }>,
): string | null {
  if (env.MISE_STATE_DIR) return `${env.MISE_STATE_DIR}/trusted-configs`;
  if (env.XDG_STATE_HOME) return `${env.XDG_STATE_HOME}/mise/trusted-configs`;
  return env.HOME ? `${env.HOME}/.local/state/mise/trusted-configs` : null;
}

// find's -lname pattern for any path under `dir`.
const inside = (dir: string): string => `${dir.replaceAll(/[*?[\]\\]/g, String.raw`\$&`)}/*`;

// A trust left for a deleted path returns when the path is made again
// (measured on mise 2026.12.2), so a copy's trust goes with the copy. Only
// links into `roots` are removed: other dangling links may be the user's.
async function untrust(
  run: Run,
  trustDir: string,
  roots: readonly string[],
  errors: string[],
): Promise<void> {
  // No trust directory means mise never trusted anything here. Asked of test
  // rather than read from find's error, which follows the locale.
  const there = await run(['test', '-d', trustDir]);
  if (there.exitCode !== 0) return;
  const into = roots.flatMap((r, i) => [...(i > 0 ? ['-o'] : []), '-lname', inside(r)]);
  // -H follows trustDir when it is a link, as a dotfiles setup may make it,
  // and never the trust links found in it.
  const r = await run([
    'find',
    '-H',
    trustDir,
    '-maxdepth',
    '1',
    '-type',
    'l',
    '(',
    ...into,
    ')',
    '-delete',
  ]);
  if (r.exitCode !== 0) {
    errors.push(`removing mise trust failed: ${r.stderr.trim() || `exit ${r.exitCode}`}`);
  }
}

export async function sweep(
  run: Run,
  sleep: Sleep,
  dir: string,
  own: number,
  options: SweepOptions = {},
): Promise<Swept> {
  const errors: string[] = [];
  const found = await holders(run, dir, own, errors);
  if (options.spareInUse === true && (found.size > 0 || errors.length > 0)) {
    const why = found.size > 0 ? `in use by ${listed(found).join(' ')}` : 'could not tell';
    return { dir, stopped: 0, removed: false, errors: [...errors, `left: ${why}`] };
  }
  let left = new Set<number>();
  if (found.size > 0) {
    // kill's exit status is not read: a process that exited between the look
    // and the signal fails it too. The next look decides.
    await run(['kill', '-TERM', ...listed(found)]);
    await sleep(GRACE_MS);
    left = await holders(run, dir, own, errors);
    if (left.size > 0) {
      await run(['kill', '-KILL', ...listed(left)]);
      await sleep(GRACE_MS);
      left = await holders(run, dir, own, errors);
    }
    if (left.size > 0) errors.push(`still running after KILL: ${listed(left).join(' ')}`);
  }
  // macOS's /var is /private/var, and mbx and copy-tree record the real path.
  let root = dir;
  try {
    const real = await run(['realpath', dir]);
    if (real.exitCode === 0 && real.stdout.trim()) root = real.stdout.trim();
  } catch {
    // No realpath to start leaves the path as given.
  }
  if (options.trustDir) {
    try {
      await untrust(run, options.trustDir, root === dir ? [dir] : [dir, root], errors);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      errors.push(`removing mise trust did not finish: ${why}`);
    }
  }
  // A Rust copy built through mbx keeps its target in mbx's cache, outside `dir`.
  try {
    const mbx = await run(['mbx', 'clean', '--under', root]);
    if (mbx.exitCode !== 0) {
      errors.push(`mbx clean failed: ${mbx.stderr.trim() || `exit ${mbx.exitCode}`}`);
    }
  } catch (error) {
    // No mbx to start means none of its build output; anything else is reported.
    const why = error instanceof Error ? error.message : String(error);
    if (!why.includes('ENOENT')) errors.push(`mbx clean did not finish: ${why}`);
  }
  let rm = await run(['rm', '-rf', '--', dir]);
  if (rm.exitCode !== 0) {
    // A deny-delete ACL stops rm even for the owner (measured: a leg's copied
    // settings file, and symlinks a leg made). macOS's chmod -N drops one;
    // elsewhere chmod refuses -N. Only what is wholly inside `dir` changes: a
    // link itself (-h), a directory, or a file with no other hard link.
    const links = await run(['find', dir, '-type', 'l', '-exec', 'chmod', '-h', '-N', '{}', '+']);
    const rest = await run([
      'find',
      dir,
      '(',
      '-type',
      'd',
      '-o',
      '-type',
      'f',
      '-links',
      '1',
      ')',
      '-exec',
      'chmod',
      '-N',
      '{}',
      '+',
    ]);
    const failed = [links, rest].find((r) => r.exitCode !== 0);
    if (failed === undefined) {
      rm = await run(['rm', '-rf', '--', dir]);
    } else {
      errors.push(`clearing ACLs failed: ${failed.stderr.trim() || `exit ${failed.exitCode}`}`);
    }
  }
  const removed = rm.exitCode === 0;
  if (!removed) errors.push(`rm failed: ${rm.stderr.trim() || `exit ${rm.exitCode}`}`);
  const stopped = [...found].filter((pid) => !left.has(pid)).length;
  return { dir, stopped, removed, errors };
}

export type Owner = Readonly<{ pid: number; started: string }>;

// The scratch tool's `.owner` mark: `<pid>\t<ps -o lstart=>`.
export function ownerOf(mark: string): Owner | null {
  const [pid, started] = mark.trim().split('\t');
  const n = Number(pid);
  const at = started?.trim() ?? '';
  return Number.isInteger(n) && n > 1 && at !== '' ? { pid: n, started: at } : null;
}

// The start time tells a running owner from a later process given its pid.
export function madeByAnother(owner: Owner, own: number, startedNow: string): boolean {
  return owner.pid !== own && startedNow.trim() === owner.started;
}

// The scratch directories the scratch tool's answers in `texts` name: each
// answer's first line is the directory it made under `tmp`.
export function scratchNamed(texts: readonly string[], tmp: string): string[] {
  const prefix = `${tmp}/review-cycle.`;
  const dirs = texts.flatMap((text) => {
    const first = text.split('\n', 1)[0]?.trim() ?? '';
    const rest = first.slice(prefix.length);
    return first.startsWith(prefix) && /^[A-Za-z0-9]+$/.test(rest) ? [first] : [];
  });
  return [...new Set(dirs)];
}
