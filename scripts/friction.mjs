#!/usr/bin/env node
// What review-cycle's gate said in this repository's Claude Code sessions:
// refusals, notes added to the agent's context, and notices shown to the user,
// per user turn and by cause, with subagents' counted apart. Read-only; it
// reads this machine's transcripts, which Claude Code deletes after
// cleanupPeriodDays unused (30 by default). Before 2026-09-23 the gate was a
// Stop hook whose messages this does not read, so use --since past that.
//
//   node scripts/friction.mjs                    every session kept
//   node scripts/friction.mjs --since 2026-12-03 entries from that date on
//   node scripts/friction.mjs --top 5            the 5 most common causes of each
//   node scripts/friction.mjs --json             the counts as JSON
import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { frictionOf, sessionOf } from './friction/count.mjs';

const { values } = parseArgs({
  options: {
    since: { type: 'string' },
    top: { type: 'string', default: '10' },
    dir: { type: 'string' },
    json: { type: 'boolean', default: false },
  },
});

const since = values.since === undefined ? 0 : Date.parse(values.since);
const top = Number(values.top);
if (Number.isNaN(since) || !Number.isInteger(top) || top < 1) {
  console.error('friction: --since takes a date (2026-12-03), --top a whole number above 0');
  process.exit(2);
}

// Claude Code names a project's directory for its path with each character
// other than a letter or digit as - (seen for / and .; the rest inferred).
const dir =
  values.dir ??
  join(homedir(), '.claude', 'projects', process.cwd().replaceAll(/[^a-zA-Z0-9]/g, '-'));
let files;
try {
  files = readdirSync(dir).filter((f) => f.endsWith('.jsonl'));
} catch {
  console.error(`friction: no transcripts at ${dir}; pass --dir`);
  process.exit(2);
}

// A line a session was still writing may be cut short; it counts as nothing.
const parsed = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};
const read = (path, trim = true) =>
  sessionOf(
    readFileSync(path, 'utf8')
      .split('\n')
      .map((line) => parsed(line))
      .filter((e) => e !== null),
    since,
    trim,
  );
// A session's subagents, such as review legs, write their own transcripts
// beside it: they meet the gate too, but no user turn of their own.
const subagentFiles = files.flatMap((f) => {
  const sub = join(dir, f.replace(/\.jsonl$/, ''), 'subagents');
  try {
    return readdirSync(sub)
      .filter((s) => s.endsWith('.jsonl'))
      .map((s) => join(sub, s));
  } catch {
    return [];
  }
});
const r = frictionOf(files.map((f) => read(join(dir, f))));
const {
  turns: _t,
  refusedTurns: _r,
  ...sub
} = frictionOf(
  subagentFiles.map((f) => read(f, false)),
  true,
);

if (values.json) {
  console.log(JSON.stringify({ ...r, subagents: sub }, null, 2));
} else {
  const per = (n) => (r.turns === 0 ? '0' : (n / r.turns).toFixed(2));
  console.log(`sessions: ${r.sessions}, user turns: ${r.turns}`);
  console.log(
    `refusals: ${r.refusals} (${per(r.refusals)} per turn; ${r.refusedTurns} turns met one, ${per(r.refusedTurns)})`,
  );
  console.log(`notes to the agent: ${r.notes} (${per(r.notes)} per turn)`);
  console.log(`notices to the user: ${r.notices} (${per(r.notices)} per turn)`);
  console.log(
    `subagents: ${sub.refusals} refusals, ${sub.notes} notes (prompted by their parent, so no rate)`,
  );
  for (const [title, list] of [
    ['refusals', r.byRefusal],
    ['notes to the agent', r.byNote],
    ['notices to the user', r.byNotice],
    ['subagent refusals', sub.byRefusal],
  ]) {
    if (list.length === 0) continue;
    console.log(`\n${title}, by cause:`);
    for (const { cause, count } of list.slice(0, top)) console.log(`  ${count}  ${cause}`);
  }
}
