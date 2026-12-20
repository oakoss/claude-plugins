import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, test } from 'vitest';

const script = join(import.meta.dirname, '../../session.mjs');
const id = randomUUID();
let cwd = '';
beforeEach(() => {
  cwd = realpathSync(mkdtempSync(join(tmpdir(), 'session titles ')));
  execFileSync('git', ['init', '-q', '-b', 'feat/nested/branch', cwd]);
  writeFileSync(
    join(cwd, 'codex'),
    `#!/usr/bin/env node
const {createInterface}=require('node:readline');
const {appendFileSync}=require('node:fs');
const reads=JSON.parse(process.env.READS);
createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params}=JSON.parse(line);
 if(id===undefined)return;
 let result={};
 if(method==='thread/read')result.thread={id:params.threadId,cwd:process.cwd(),...reads.shift()};
 if(method==='thread/name/set')appendFileSync('writes',params.name+'\\n');
 console.log(JSON.stringify({id,result}));
});
`,
    { mode: 0o700 },
  );
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

function run(...reads: object[]) {
  return execFileSync(process.execPath, [script], {
    cwd,
    encoding: 'utf8',
    stdio: 'pipe',
    env: {
      PATH: `${cwd}:${process.env.PATH}`,
      HOME: cwd,
      CODEX_HOME: cwd,
      READS: JSON.stringify(reads),
    },
    input: JSON.stringify({ cwd, session_id: id, hook_event_name: 'UserPromptSubmit' }),
  });
}
test('a manual rename between reads cancels the write', () => {
  expect(run({ name: null }, { name: 'Manual' })).toBe('');
  expect(existsSync(join(cwd, 'writes'))).toBe(false);
});
test('an unverified title, thread or directory leaves the title alone and reports the branch', () => {
  for (const read of [{}, { name: null, id: randomUUID() }, { name: null, cwd: tmpdir() }]) {
    expect(JSON.parse(run(read, read, read))).toEqual({
      systemMessage: 'Git branch: feat/nested/branch',
    });
  }
  expect(existsSync(join(cwd, 'writes'))).toBe(false);
});
test('a manual title equal to the branch is never claimed, even after switching', () => {
  expect(run({ name: 'nested/branch' })).toBe('');
  execFileSync('git', ['switch', '-qc', 'feat/another'], { cwd });
  expect(run({ name: 'nested/branch' })).toBe('');
  expect(existsSync(join(cwd, 'writes'))).toBe(false);
});
test('only a read-back matching the requested title establishes ownership', () => {
  const saved = join(cwd, 'session-titles', id);
  const empty = { name: null };
  expect(run(empty, empty, { name: 'Manual' })).toContain('Git branch: feat/nested/branch');
  expect(existsSync(saved)).toBe(false);
  expect(run(empty, empty, { name: 'nested/branch' })).toBe('');
  expect(JSON.parse(readFileSync(saved, 'utf8')).title).toBe('nested/branch');
  expect(run({ name: 'Manual' })).toBe('');
  expect(existsSync(saved)).toBe(false);
  expect(readFileSync(join(cwd, 'writes'), 'utf8')).toBe('nested/branch\nnested/branch\n');
});
