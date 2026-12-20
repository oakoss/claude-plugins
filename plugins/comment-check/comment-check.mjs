import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';

import { MAX_BYTES, skipsPath, slopDirective, slopFindings } from './hooks/slop.ts';

function key(value) {
  if (!value || typeof value !== 'string') throw new Error('missing event ID');
  return createHash('sha256').update(value).digest('hex');
}

const lifetime = 24 * 60 * 60 * 1000;
const digest = /^[a-f0-9]{64}$/;
const entries = (path) => readdirSync(path, { withFileTypes: true });

function markOwner(session) {
  const marker = join(session, `owner-${process.ppid}`);
  if (existsSync(marker) || existsSync(join(session, 'owner-unknown'))) return;
  // A short-lived shell wrapper cannot vouch for the lifetime of a session.
  const parent = spawnSync('ps', ['-p', String(process.ppid), '-o', 'comm='], {
    encoding: 'utf8',
    timeout: 1000,
  });
  const known = parent.status === 0 && basename(parent.stdout.trim()) === 'codex';
  mkdirSync(known ? marker : join(session, 'owner-unknown'), { recursive: true, mode: 0o700 });
}

function exited(owner) {
  const pid = Number(/^owner-([1-9]\d*)$/.exec(owner.name)?.[1]);
  if (!owner.isDirectory() || !Number.isSafeInteger(pid) || pid > 2_147_483_647) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error.code === 'ESRCH';
  }
}

function expireTurn(dir, cutoff) {
  for (const call of entries(dir)) {
    if (!call.isDirectory() || !digest.test(call.name)) continue;
    const path = join(dir, call.name);
    for (const file of entries(path)) {
      if (!file.isFile() || !/^[a-f0-9]{64}(\.new)?$/.test(file.name)) continue;
      const snapshot = join(path, file.name);
      if (lstatSync(snapshot).mtimeMs < cutoff) rmSync(snapshot);
    }
    if (entries(path).length === 0) rmdirSync(path);
  }
  if (entries(dir).length === 0) rmdirSync(dir);
}

function expire(workspace, current) {
  const cutoff = Date.now() - lifetime;
  let sessions;
  try {
    if (!lstatSync(workspace).isDirectory()) return;
    sessions = entries(workspace);
  } catch {
    return;
  }
  for (const entry of sessions) {
    if (!entry.isDirectory() || !digest.test(entry.name) || entry.name === current) continue;
    const session = join(workspace, entry.name);
    try {
      const children = entries(session);
      const owners = children.filter((child) => child.name.startsWith('owner-'));
      if (owners.length === 0 || !owners.every((owner) => exited(owner))) continue;
      for (const turn of children) {
        if (!turn.isDirectory() || !digest.test(turn.name)) continue;
        const dir = join(session, turn.name);
        expireTurn(dir, cutoff);
      }
      if (entries(session).every((child) => owners.some((owner) => owner.name === child.name))) {
        for (const owner of owners) rmdirSync(join(session, owner.name));
        rmdirSync(session);
      }
    } catch {
      // Another hook can clear the same abandoned session.
    }
  }
}

function targets(command, cwd, root) {
  const paths = new Map();
  const lines = command.split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    const match = /^\*\*\* (Add|Update) File: (.+)$/.exec(line);
    if (!match) continue;
    const from = resolve(cwd, match[2].trim());
    const move = lines[i + 1]?.match(/^\*\*\* Move to: (.+)$/);
    const to = move ? resolve(cwd, move[1].trim()) : from;
    if ([from, to].every((path) => path.startsWith(root + sep) && !skipsPath(path)))
      paths.set(to, from);
  }
  return paths;
}

function read(path) {
  if (!existsSync(path) || realpathSync(path) !== path) return null;
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > MAX_BYTES) return null;
  const text = readFileSync(path, 'utf8');
  return text.includes('\0') ? null : text;
}

function git(cwd, args, input) {
  return spawnSync('git', args, {
    cwd,
    input,
    encoding: 'utf8',
    timeout: 10_000,
    maxBuffer: 8 * MAX_BYTES,
    env: { ...process.env, LC_ALL: 'C', LANGUAGE: 'C' },
  });
}

function findings(path, file, snapshot) {
  if (existsSync(`${snapshot}.new`))
    return slopFindings({ path, file, text: file, replaced: null });
  if (!existsSync(snapshot)) return [];

  const diff = git(
    join(snapshot, '..'),
    [
      'diff',
      '--no-index',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--unified=0',
      '--',
      snapshot,
      '-',
    ],
    file,
  );
  if (diff.status === 0) return [];
  if (diff.status !== 1) throw new Error('git diff failed');
  const changed = new Set();
  const added = [];
  const removed = [];
  let n;
  for (const line of diff.stdout.split('\n')) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line);
    if (hunk) n = Number(hunk[1]);
    else if (n !== undefined && line.startsWith('+')) {
      changed.add(n++);
      added.push(line.slice(1));
    } else if (n !== undefined && line.startsWith('-')) removed.push(line.slice(1));
    else if (n !== undefined && line.startsWith(' ')) n++;
  }
  return slopFindings(
    { path, file, text: added.join('\n'), replaced: removed.join('\n') },
    changed,
  );
}

function run(e) {
  const cwd = resolve(e.cwd);
  const workspace = join(
    process.env.CODEX_HOME ?? join(homedir(), '.codex'),
    'comment-check',
    key(cwd),
  );
  const current = key(e.session_id);
  const session = join(workspace, current);
  if (e.hook_event_name === 'SessionEnd') return rmSync(session, { recursive: true, force: true });
  const turn = join(session, key(e.turn_id));
  if (['Stop', 'Interrupt'].includes(e.hook_event_name))
    return rmSync(turn, { recursive: true, force: true });
  if (e.tool_name !== 'apply_patch' || e.tool_target_is_remote) return;
  const call = join(turn, key(e.tool_use_id));
  const post = e.hook_event_name === 'PostToolUse';
  let keep = false;
  try {
    if (post && (!existsSync(call) || !/^Exit code: 0\r?\n/.test(e.tool_response))) return;
    if (!post) {
      if (e.hook_event_name !== 'PreToolUse') return;
      expire(workspace, current);
      rmSync(call, { recursive: true, force: true });
    }
    const repo = git(cwd, ['rev-parse', '--show-toplevel']);
    if (repo.status !== 0) {
      if (repo.stderr?.includes('not a git repository (')) return;
      throw new Error('git failed');
    }
    const notes = [];
    for (const [path, from] of targets(e.tool_input.command, cwd, repo.stdout.trimEnd())) {
      const snapshot = join(call, key(path));
      if (!post) {
        const before = read(from);
        if (before === null && existsSync(from)) continue;
        if (!existsSync(call)) markOwner(session);
        mkdirSync(call, { recursive: true, mode: 0o700 });
        writeFileSync(before === null ? `${snapshot}.new` : snapshot, before ?? '', {
          mode: 0o600,
        });
      } else {
        const file = read(path);
        if (file === null) continue;
        const hits = findings(path, file, snapshot);
        if (hits.length > 0) notes.push(slopDirective(path, hits, 'apply_patch'));
      }
    }
    keep = !post;
    return notes.join('\n\n');
  } finally {
    if (!keep) rmSync(call, { recursive: true, force: true });
  }
}

const event = JSON.parse(readFileSync(0, 'utf8'));
let note;
try {
  note = run(event);
} catch (error) {
  note = `comment-check: comment-slop scan skipped (${error.message}).`;
}
if (note)
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: event.hook_event_name, additionalContext: note },
    }),
  );
