import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, test } from 'vitest';

const script = join(import.meta.dirname, '../../comment-check.mjs');
let home = '';
let cwd = '';
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'comment check ')));
  cwd = join(home, 'repo');
  execFileSync('git', ['init', '-q', cwd]);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
const patch = '*** Begin Patch\n*** Update File: a.ts\n@@\n-1\n+2\n*** End Patch';
function hook(name: string, command = patch, extra: Record<string, unknown> = {}) {
  const result = execFileSync(process.execPath, [script], {
    cwd,
    stdio: 'pipe',
    env: { HOME: home, CODEX_HOME: home, PATH: process.env.PATH },
    encoding: 'utf8',
    input: JSON.stringify({
      cwd,
      session_id: 'session',
      turn_id: 'turn',
      tool_use_id: 'call',
      tool_name: 'apply_patch',
      tool_input: { command },
      tool_response: 'Exit code: 0\n',
      hook_event_name: name,
      ...extra,
    }),
  });
  return result ? JSON.parse(result).hookSpecificOutput.additionalContext : '';
}
function snapshots() {
  return readdirSync(home, { recursive: true, withFileTypes: true }).filter(
    (e) => e.isFile() && e.parentPath.startsWith(join(home, 'comment-check')),
  );
}
test('moves, multiple hunks and new files use final line numbers without replaying old comments', () => {
  const command = `*** Begin Patch
*** Update File: a.ts
*** Move to: new file.ts
@@
-1
+// Note: first
@@
-2
+// Note: second
*** Add File: b.ts
+// TODO: fix
*** End Patch`;
  const before = '// Note: old\n1\nx\ny\nz\n2\n';
  writeFileSync(join(cwd, 'a.ts'), before);
  expect(hook('PreToolUse', command)).toBe('');
  expect(snapshots()).toHaveLength(2);
  renameSync(join(cwd, 'a.ts'), join(cwd, 'new file.ts'));
  writeFileSync(
    join(cwd, 'new file.ts'),
    before.replace('1', '// Note: first').replace('2', '// Note: second'),
  );
  writeFileSync(join(cwd, 'b.ts'), '// TODO: fix\n');
  const note = hook('PostToolUse', command);
  for (const match of [
    'new file.ts',
    '2:// Note: first',
    '6:// Note: second',
    'b.ts',
    '1:// TODO: fix',
    'follow-up apply_patch',
  ])
    expect(note).toContain(match);
  expect(note).not.toContain('Note: old');
  expect(snapshots()).toHaveLength(0);
  expect(hook('PostToolUse', command)).toBe('');
});

test('an edit counts added comments only and preserves config and header exemptions', () => {
  const command = '*** Update File: a.ts\n*** Update File: file.yml\n*** Add File: new.ts';
  const comments = '# one\n# two\n# three\n# four\n';
  for (const name of ['a.ts', 'file.yml']) writeFileSync(join(cwd, name), 'code\n'.repeat(30));
  hook('PreToolUse', command);
  for (const name of ['a.ts', 'file.yml', 'new.ts'])
    writeFileSync(join(cwd, name), comments + 'code\n'.repeat(30));
  const note = hook('PostToolUse', command);
  expect(note).toContain('4 of 4');
  expect(note).not.toMatch(/file.yml|new.ts/);
});

test('skips generated, prose, oversized, binary, symlink, deleted, remote and out-of-repository paths', () => {
  writeFileSync(join(cwd, 'big.ts'), 'a'.repeat(1_048_577));
  writeFileSync(join(cwd, 'data'), 'x\0');
  writeFileSync(join(home, 'outside'), '// Note: outside');
  symlinkSync(join(home, 'outside'), join(cwd, 'link.ts'));
  const command = ['big.ts', 'data', 'dist/out.js', 'notes.md', '../outside', 'link.ts']
    .map((f) => `*** Update File: ${f}`)
    .join('\n');
  hook('PreToolUse', `${command}\n*** Delete File: a.ts`);
  expect(snapshots()).toHaveLength(0);
  hook('PreToolUse', patch, { tool_target_is_remote: true });
  expect(snapshots()).toHaveLength(0);
  mkdirSync(join(home, 'other'));
  hook('PreToolUse', patch, { cwd: join(home, 'other') });
  expect(snapshots()).toHaveLength(0);
});

test('failed edits discard only their own state, even when identifiers repeat across workspaces', () => {
  writeFileSync(join(cwd, 'a.ts'), '1');
  const sibling = join(cwd, 'sub');
  mkdirSync(sibling);
  for (const fields of [
    {},
    { tool_use_id: 'second' },
    { cwd: sibling },
    { turn_id: 'later' },
    { session_id: 'other' },
  ])
    hook('PreToolUse', patch, fields);
  expect(snapshots()).toHaveLength(5);
  writeFileSync(join(cwd, 'a.ts'), '// Note: failed');
  expect(hook('PostToolUse', patch, { tool_response: 'Exit code: 1\n' })).toBe('');
  expect(snapshots()).toHaveLength(4);
  hook('Interrupt');
  expect(snapshots()).toHaveLength(3);
  hook('Stop', patch, { cwd: sibling });
  expect(snapshots()).toHaveLength(2);
  hook('SessionEnd', patch, { turn_id: null });
  expect(snapshots()).toHaveLength(1);
  hook('Stop', patch, { session_id: 'other' });
  expect(snapshots()).toHaveLength(0);
});
