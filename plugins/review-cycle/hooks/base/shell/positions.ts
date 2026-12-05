// Where a statement's program runs, past the wrappers that start it. Pure.
//
// The checks that refuse keep scanning every word, since an unknown wrapper
// (`caffeinate -i git push`) still runs what follows it; this is for the checks
// that narrow a decision to the program run, where an option value (`timeout
// 5`, `sudo -u bob`) or a wrapper's own word (`uv run`) is no program.

import { programName } from './programs';
import { assignmentName, type Word } from './shell';

type Wrapper = {
  // Options whose value is the next word.
  values: ReadonlySet<string>;
  // Words after the options that are the wrapper's own (`timeout`'s duration).
  own: number;
  // A subcommand that must come first (`uv run`, `pnpm exec`); absent, the
  // wrapper runs nothing the gate reads here.
  sub?: ReadonlySet<string>;
};

const NONE: ReadonlySet<string> = new Set();
const WRAPPERS: Record<string, Wrapper> = {
  sudo: {
    values: new Set([
      '-u',
      '-g',
      '-C',
      '-D',
      '-h',
      '-p',
      '-r',
      '-t',
      '-U',
      '--user',
      '--group',
      '--close-from',
      '--chdir',
      '--host',
      '--prompt',
      '--role',
      '--type',
      '--other-user',
    ]),
    own: 0,
  },
  doas: { values: new Set(['-u', '-C']), own: 0 },
  timeout: { values: new Set(['-s', '-k', '--signal', '--kill-after']), own: 1 },
  gtimeout: { values: new Set(['-s', '-k', '--signal', '--kill-after']), own: 1 },
  env: { values: new Set(['-u', '-C', '--unset', '--chdir']), own: 0 },
  nice: { values: new Set(['-n', '--adjustment']), own: 0 },
  nohup: { values: NONE, own: 0 },
  time: { values: NONE, own: 0 },
  command: { values: NONE, own: 0 },
  exec: { values: new Set(['-a']), own: 0 },
  // GNU's `--replace`, `--eof` and `--max-lines` take a value only joined (`--eof=X`).
  xargs: {
    values: new Set([
      '-I',
      '-n',
      '-P',
      '-L',
      '-d',
      '-s',
      '-E',
      '-a',
      '--max-args',
      '--max-procs',
      '--delimiter',
      '--max-chars',
      '--arg-file',
    ]),
    own: 0,
  },
  npx: { values: new Set(['-p', '--package']), own: 0 },
  bunx: { values: new Set(['-p', '--package']), own: 0 },
  uvx: { values: new Set(['--from', '--with', '--python', '-p']), own: 0 },
  uv: {
    values: new Set(['--with', '--python', '-p', '--project', '--directory', '--package']),
    own: 0,
    sub: new Set(['run']),
  },
  pnpm: {
    values: new Set(['-C', '--dir', '--filter', '-F']),
    own: 0,
    sub: new Set(['exec', 'dlx']),
  },
};

const RESERVED: ReadonlySet<string> = new Set([
  '!',
  '{',
  'if',
  'then',
  'else',
  'elif',
  'do',
  'while',
  'until',
]);

// The index of the program the statement runs, or null when there is none to
// read (a wrapper with no program after it, or one this does not know how to
// pass, such as `mise exec`, whose `-c` runs shell code).
export function programAt(words: readonly Word[]): number | null {
  let i = 0;
  while (i < words.length && (assignmentName(words[i]!) !== null || RESERVED.has(words[i]!.text)))
    i++;
  for (;;) {
    const word = words[i];
    if (word === undefined) return null;
    const name = programName(word.text);
    const wrapper = Object.hasOwn(WRAPPERS, name) ? WRAPPERS[name] : undefined;
    if (word.dynamic || wrapper === undefined) return i;
    i++;
    if (wrapper.sub !== undefined) {
      while (words[i]?.text.startsWith('-')) i += wrapper.values.has(words[i]!.text) ? 2 : 1;
      if (!wrapper.sub.has(words[i]?.text ?? '')) return null;
      i++;
    }
    let own = wrapper.own;
    for (let w = words[i]; w !== undefined; w = words[i]) {
      if (w.text === '--') {
        i++;
        break;
      }
      // A lone `-` is env's `-i`.
      if (w.text.startsWith('-') && (w.text.length > 1 || name === 'env'))
        i += wrapper.values.has(w.text) ? 2 : 1;
      else if (name === 'env' && assignmentName(w) !== null) i++;
      else if (own > 0) {
        own--;
        i++;
      } else break;
    }
  }
}
