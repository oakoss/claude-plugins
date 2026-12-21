import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

import { defaultOf, lastSetOf, prunedOf, titleFor, trunksOf } from './hooks/title.ts';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const store = join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'session-titles');

function branchOf(cwd) {
  function git(args, optional = false) {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 5000 });
    if (result.status === 0) return result.stdout.trim();
    if (optional && result.status === 1) return null;
    throw new Error('Git unavailable');
  }
  const branch = git(['branch', '--show-current']);
  const remote = defaultOf(
    git(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], true) ?? '',
  );
  const configured = remote === null ? git(['config', '--get', 'init.defaultBranch'], true) : null;
  const trunks = trunksOf(remote, configured);
  return titleFor({ branch, trunks, current: undefined, lastSet: undefined }) === null
    ? null
    : { branch, trunks };
}

function save(threadId, title) {
  const temp = join(store, `.${randomUUID()}`);
  try {
    writeFileSync(temp, JSON.stringify({ at: Date.now(), title }), { mode: 0o600 });
    renameSync(temp, join(store, threadId));
  } finally {
    rmSync(temp, { force: true });
  }
  const entries = readdirSync(store)
    .filter((id) => uuid.test(id))
    .map((id) => [id, { at: statSync(join(store, id)).mtimeMs }]);
  for (const id of prunedOf(entries)) rmSync(join(store, id), { force: true });
}

async function retitle(cwd, threadId, git) {
  if (typeof threadId !== 'string' || !uuid.test(threadId)) throw new Error('Unknown thread');
  const path = join(store, threadId);
  const lastSet = existsSync(path) ? lastSetOf(JSON.parse(readFileSync(path, 'utf8'))) : undefined;
  const server = spawn('codex', ['app-server'], {
    cwd,
    stdio: ['pipe', 'pipe', 'ignore'],
    timeout: 5000,
  });
  const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
  let id = 0;
  server.on('error', () => server.stdout.destroy());
  server.stdin.on('error', () => server.kill());
  async function rpc(method, params) {
    server.stdin.write(`${JSON.stringify({ id: ++id, method, params })}\n`);
    for (;;) {
      const line = await lines.next();
      if (line.done) throw new Error('App Server unavailable');
      const reply = JSON.parse(line.value);
      if (reply.id !== id) continue;
      if (reply.error || !reply.result) throw new Error('App Server request failed');
      return reply.result;
    }
  }
  async function read() {
    const { thread } = await rpc('thread/read', { threadId, includeTurns: false });
    if (
      thread.id !== threadId ||
      realpathSync(thread.cwd) !== realpathSync(cwd) ||
      (thread.name !== null && typeof thread.name !== 'string')
    )
      throw new Error('Unverified thread');
    return thread.name ?? undefined;
  }
  try {
    await rpc('initialize', { clientInfo: { name: 'oakoss_session', version: '1' } });
    server.stdin.write('{"method":"initialized"}\n');
    const current = await read();
    const title = titleFor({ ...git, current, lastSet });
    if (title === null) {
      if (lastSet !== undefined && lastSet !== current) rmSync(path, { force: true });
      return;
    }
    mkdirSync(store, { recursive: true, mode: 0o700 });
    // thread/name/set has no expected-title field. Recheck immediately before writing.
    if ((await read()) !== current) return;
    await rpc('thread/name/set', { threadId, name: title });
    if ((await read()) !== title) throw new Error('Unconfirmed title');
    save(threadId, title);
  } finally {
    server.kill();
  }
}

async function run() {
  const e = JSON.parse(readFileSync(0, 'utf8'));
  if (
    typeof e.cwd !== 'string' ||
    !e.cwd ||
    !['SessionStart', 'UserPromptSubmit', 'Stop'].includes(e.hook_event_name) ||
    e.tool_target_is_remote
  )
    return;
  let git;
  try {
    git = branchOf(e.cwd);
  } catch {
    return;
  }
  if (!git) return;
  try {
    await retitle(e.cwd, e.session_id, git);
  } catch {
    if (e.hook_event_name === 'UserPromptSubmit')
      process.stdout.write(JSON.stringify({ systemMessage: `Git branch: ${git.branch}` }));
  }
}
await run();
