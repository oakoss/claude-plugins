import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { Task } from './hooks/review/receipt';

export const schema = {
  type: 'object',
  additionalProperties: false,
  required: ['findings'],
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['path', 'line', 'severity', 'description', 'evidence', 'recommendation'],
        properties: {
          path: { type: ['string', 'null'] },
          line: { type: ['integer', 'null'] },
          severity: { enum: ['critical', 'important', 'minor', 'suggestion'] },
          description: { type: 'string' },
          evidence: { type: 'string' },
          recommendation: { type: 'string' },
        },
      },
    },
  },
};

function git(repo: string, args: string[], input?: string) {
  const result = spawnSync('git', ['--no-replace-objects', ...args], {
    cwd: repo,
    input,
    maxBuffer: 64 * 1024 * 1024,
    timeout: 15_000,
  });
  if (result.status !== 0 || result.error) throw new Error('Cannot read pinned review snapshot');
  return result.stdout;
}

// Read blobs directly. A checkout can run filters, follow links or substitute local edits.
export function copyTree(repo: string, tree: string, root: string, directories: Set<string>) {
  directories.add(root);
  const entries = git(repo, ['ls-tree', '-rz', tree]).toString().split('\0').filter(Boolean);
  const files = entries.map((entry) => {
    const match = /^(100644|100755) blob ([a-f0-9]+)\t(.+)$/s.exec(entry);
    if (
      !match?.[2] ||
      !match[3] ||
      match[3].split('/').some((part) => !part || part === '.' || part === '..' || part === '.git')
    )
      throw new Error('Cannot safely copy a link, submodule or invalid path');
    return { path: join(root, match[3]), oid: match[2] };
  });
  const blobs = git(repo, ['cat-file', '--batch'], files.map(({ oid }) => `${oid}\n`).join(''));
  let offset = 0;
  const originals = new Map<string, Buffer>();
  for (const { path, oid } of files) {
    const end = blobs.indexOf(10, offset);
    const [id, type, size] = blobs.toString('ascii', offset, end).split(' ');
    if (end === -1 || id !== oid || type !== 'blob' || !size || !/^\d+$/.test(size))
      throw new Error('Missing review blob');
    offset = end + 1 + Number(size);
    if (blobs[offset] !== 10) throw new Error('Truncated review blob');
    const data = blobs.subarray(end + 1, offset++);
    originals.set(path, data);
    mkdirSync(dirname(path), { recursive: true });
    for (let dir = dirname(path); !directories.has(dir); dir = dirname(dir)) directories.add(dir);
    writeFileSync(path, data, { flag: 'wx', mode: 0o400 });
  }
  for (const dir of directories) chmodSync(dir, 0o500);
  return () => {
    const current = readdirSync(root, { recursive: true, withFileTypes: true });
    if (current.length !== originals.size + directories.size - 1)
      throw new Error('Review copy changed');
    for (const entry of current) {
      const path = join(entry.parentPath, entry.name);
      if (entry.isDirectory() && directories.has(path)) continue;
      if (!entry.isFile() || !originals.get(path)?.equals(readFileSync(path)))
        throw new Error('Review copy changed');
    }
    return tree;
  };
}

export function prompt(repo: string, task: Task): string {
  const diff = git(repo, [
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--binary',
    task.base,
    task.tree,
    '--',
  ]);
  if (createHash('sha256').update(diff).digest('hex') !== task.diffDigest)
    throw new Error('Review diff does not match the request');
  return JSON.stringify({
    intent: task.intent,
    question: task.leg.question,
    tier: task.tier,
    pass: task.pass,
    paths: task.paths,
    diff: diff.toString(),
  });
}

export function reviewDirectory() {
  const root = mkdtempSync(join(tmpdir(), 'review-'));
  const directories = new Set<string>();
  function dispose() {
    for (const dir of directories) chmodSync(dir, 0o700);
    rmSync(root, { recursive: true, force: true });
  }
  return { root, directories, dispose };
}
