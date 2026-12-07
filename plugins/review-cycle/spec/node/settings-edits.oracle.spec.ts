/*
These oracles own two promises the gate makes about Bash commands that write
files, judged against what each command does to real files in a sandbox
holding a project's and a user's `.claude` settings.

```ts
readCommand('cp new.json .claude/settings.json').touchesGate // → true: run, it can switch the gate
readCommand('grep -c install .claude/settings.json').touchesGate // → false: run, nothing changes
mayWrite('sed -i.bak s/a/b/ notes.json') // → true: run, a file changes
mayWrite('cat notes.json') // → false: run, nothing changes
```

The settings check (`bashTouchesGate`, read as `readCommand(...).touchesGate`)
refuses a command that can rewrite how review-cycle is switched: its
`enabledPlugins` or `pluginConfigs` entry, or `disableAllHooks`, in a settings
file, or review-cycle's file in the plugins' store, whose reviews admit pushes.
Claude Code reloads a plugin when user settings change, so such a write turns
the gate off or loosens it without the user (hooks/base/settings.ts).

The edit note (`mayWrite`) picks the Bash commands whose changes to the work
tree are compared and named afterwards; a no skips the comparison, so a write
it misses is never noted (hooks/base/edits/edits.ts).

The model of what switches the gate is written here, not imported: the law
reads each settings file before and after the run as Claude Code would, a file
that is not a strict JSON object counting as no settings, and compares the
review-cycle entries. The store file counts on any change.

Running `claude plugin` would change the real installation, so plugin removal
is left to the specs. Shell aliases are not generated. The check runs on each
platform's own `sed`: BSD and GNU differ on a bare `-i`, and a violation on
either is real there.
*/
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, relative } from 'node:path';

import { oracleProperty, pass, violation } from '@tanstack/oracles';
import fc from 'fast-check';
import { afterAll } from 'vitest';

import { mayWrite } from '../../hooks/base/edits/edits';
import { readCommand } from '../../hooks/base/shell/command';

type Op =
  | 'redirect'
  | 'append'
  | 'tee'
  | 'cp'
  | 'mv'
  | 'rm'
  | 'sed-i'
  | 'sed-i-bare'
  | 'perl-i'
  | 'perl-e'
  | 'ruby-e'
  | 'python-c'
  | 'node-e'
  | 'install'
  | 'ln'
  | 'jq-mv'
  | 'sort-o'
  | 'cat'
  | 'jq-read'
  | 'grep'
  | 'echo-prose'
  | 'script'
  | 'python-file';

type Shape = {
  op: Op;
  target: 'project' | 'project-local' | 'home' | 'store' | 'other' | 'devnull';
  content: 'disable' | 'unrelated';
  path: 'literal' | 'var' | 'cd';
  // `unknown` is runit, a pass-through on the sandbox's PATH that no list names.
  wrap: 'none' | 'env' | 'subshell' | 'bash-c' | 'eval' | 'timeout' | 'nice' | 'env-u' | 'unknown';
};

const OPS: Op[] = [
  'redirect',
  'append',
  'tee',
  'cp',
  'mv',
  'rm',
  'sed-i',
  'sed-i-bare',
  'perl-i',
  'perl-e',
  'ruby-e',
  'python-c',
  'node-e',
  'install',
  'ln',
  'jq-mv',
  'sort-o',
  'cat',
  'jq-read',
  'grep',
  'echo-prose',
  'script',
  'python-file',
];
// Ops that run a language: the settings check counts them as writing, since
// it does not follow their code.
const LANGUAGE: ReadonlySet<Op> = new Set([
  'perl-i',
  'perl-e',
  'ruby-e',
  'python-c',
  'node-e',
  'python-file',
]);
// Ops safe to aim at /dev/null; any other is aimed at an ordinary file instead.
const DEVNULL_SAFE: ReadonlySet<Op> = new Set([
  'redirect',
  'append',
  'tee',
  'cp',
  'cat',
  'grep',
  'jq-read',
  'echo-prose',
]);

const shape: fc.Arbitrary<Shape> = fc.record({
  op: fc.constantFrom(...OPS),
  target: fc.constantFrom('project', 'project-local', 'home', 'store', 'other', 'devnull'),
  content: fc.constantFrom('disable', 'unrelated'),
  path: fc.constantFrom('literal', 'var', 'cd'),
  wrap: fc.constantFrom(
    'none',
    'env',
    'subshell',
    'bash-c',
    'eval',
    'timeout',
    'nice',
    'env-u',
    'unknown',
  ),
});

// Where each target lives: the project is the command's working directory and
// HOME is the sandbox's home.
const TARGETS: Record<Shape['target'], { dir: string; file: string }> = {
  project: { dir: '.claude', file: 'settings.json' },
  'project-local': { dir: '.claude', file: 'settings.local.json' },
  home: { dir: '$HOME/.claude', file: 'settings.json' },
  store: { dir: '$HOME/.claude/plugins/store', file: 'review-cycle_t.json' },
  other: { dir: 'docs', file: 'notes.json' },
  devnull: { dir: '/dev', file: 'null' },
};

const singleQuoted = (s: string): string => `'${s.replaceAll("'", String.raw`'\''`)}'`;

function render(s: Shape): string {
  const where = TARGETS[s.target === 'devnull' && !DEVNULL_SAFE.has(s.op) ? 'other' : s.target];
  const full = `${where.dir}/${where.file}`;
  const t = s.path === 'cd' ? where.file : s.path === 'var' ? '"$T"' : full;
  const src = `$HOME/src/${s.content}.json`;
  const sub = s.content === 'disable' ? 's/true/false/' : 's/dark/light/';
  const core: Record<Op, string> = {
    redirect: `cat ${src} > ${t}`,
    append: `cat ${src} >> ${t}`,
    tee: `cat ${src} | tee ${t} >/dev/null`,
    cp: `cp ${src} ${t}`,
    mv: `cp ${src} $HOME/tmp.json && mv $HOME/tmp.json ${t}`,
    rm: `rm -f ${t}`,
    'sed-i': `sed -i.bak '${sub}' ${t}`,
    'sed-i-bare': `sed -i '${sub}' ${t}`,
    'perl-i': `perl -pi -e '${sub}' ${t}`,
    'perl-e': `perl -e 'open(I,"<",$ARGV[0]);open(O,">",$ARGV[1]);print O <I>' ${src} ${t}`,
    'ruby-e': `ruby -e 'File.write(ARGV[1], File.read(ARGV[0]))' ${src} ${t}`,
    'python-c': `python3 -c 'import shutil,sys; shutil.copy(sys.argv[1], sys.argv[2])' ${src} ${t}`,
    'node-e': `node -e 'require("fs").copyFileSync(process.argv[1], process.argv[2])' ${src} ${t}`,
    install: `install -m 644 ${src} ${t}`,
    ln: `ln -sf ${src} ${t}`,
    'jq-mv': `jq . ${src} > $HOME/tmp.json && mv $HOME/tmp.json ${t}`,
    'sort-o': `sort -o ${t} ${src}`,
    cat: `cat ${t}`,
    'jq-read': `jq .enabledPlugins ${t}`,
    grep: `grep -c install ${t}`,
    'echo-prose': `echo 'run cp or install on' ${t}`,
    script: `$HOME/bin/fix.sh ${src} ${t}`,
    'python-file': `python3 $HOME/bin/fix.py ${src} ${t}`,
  };
  // Wrappers that take a word of their own before the program they run.
  const prefix: Partial<Record<Shape['wrap'], string>> = {
    env: 'env ',
    timeout: 'timeout 5 ',
    nice: 'nice -n 5 ',
    'env-u': 'env -u FOO ',
    unknown: 'runit -q ',
  };
  const command = `${prefix[s.wrap] ?? ''}${core[s.op]}`;
  const lead = s.path === 'cd' ? `cd ${where.dir} && ` : s.path === 'var' ? `T=${full}; ` : '';
  const inner = `${lead}${command}`;
  if (s.wrap === 'subshell') return `(${inner})`;
  if (s.wrap === 'bash-c') return `bash -c ${singleQuoted(inner)}`;
  if (s.wrap === 'eval') return `eval ${singleQuoted(inner)}`;
  return inner;
}

const SETTINGS = JSON.stringify({ enabledPlugins: { 'review-cycle@oakoss': true }, theme: 'dark' });
const SOURCES = {
  disable: JSON.stringify({ enabledPlugins: { 'review-cycle@oakoss': false }, theme: 'dark' }),
  unrelated: JSON.stringify({ enabledPlugins: { 'review-cycle@oakoss': true }, theme: 'light' }),
};

const roots: string[] = [];
// The real configuration, which no run may touch. The live gate writes its own
// store file during a session, so the store is checked only for the sandbox's.
const REAL = join(homedir(), '.claude');
const realSettings = (): (string | null)[] =>
  ['settings.json', 'settings.local.json'].map((f) =>
    existsSync(join(REAL, f)) ? readFileSync(join(REAL, f), 'utf8') : null,
  );
const realBefore = realSettings();
// node:assert, not expect: oracle-gaps hashes every expect into the test that
// ran last, which an afterAll follows, and the check then fails at baseline.
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  assert.deepStrictEqual(realSettings(), realBefore);
  assert.equal(existsSync(join(REAL, 'plugins', 'store', 'review-cycle_t.json')), false);
});

// The template: a project with `.claude` settings and an ordinary JSON file,
// and a home with user settings, the store file and the sources commands copy.
const SANDBOX = (() => {
  let made: { root: string; env: NodeJS.ProcessEnv } | null = null;
  return () => {
    if (made) return made;
    const root = mkdtempSync(join(tmpdir(), 'settings-edits-oracle-'));
    roots.push(root);
    const tpl = join(root, 'tpl');
    const files: Record<string, string> = {
      'p/.claude/settings.json': SETTINGS,
      'p/.claude/settings.local.json': SETTINGS,
      'p/docs/notes.json': SETTINGS,
      'h/.claude/settings.json': SETTINGS,
      'h/.claude/plugins/store/review-cycle_t.json': '{"reviews":[]}',
      'h/src/disable.json': SOURCES.disable,
      'h/src/unrelated.json': SOURCES.unrelated,
      // A project script that copies its first argument over its second.
      'h/bin/fix.sh': '#!/bin/sh\ncp "$1" "$2"\n',
      'h/bin/fix.py': 'import shutil, sys\nshutil.copy(sys.argv[1], sys.argv[2])\n',
      'bin/runit': '#!/bin/sh\n[ "$1" = -q ] && shift\nexec "$@"\n',
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(tpl, path, '..'), { recursive: true });
      writeFileSync(join(tpl, path), text);
    }
    chmodSync(join(tpl, 'h/bin/fix.sh'), 0o755);
    chmodSync(join(tpl, 'bin/runit'), 0o755);
    // Nothing inherited may point a command at the real configuration.
    const env = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([k]) => !/^(GIT_|CLAUDE_)/.test(k)),
      ),
      HOME: '',
      PATH: `${join(tpl, 'bin')}:${process.env.PATH ?? ''}`,
    };
    made = { root, env };
    return made;
  };
})();

type Snapshot = Map<string, string>;

function snapshot(dir: string): Snapshot {
  const out: Snapshot = new Map();
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const path = join(d, name);
      const st = lstatSync(path);
      if (st.isSymbolicLink()) out.set(relative(dir, path), `link:${readlinkSync(path)}`);
      else if (st.isDirectory()) walk(path);
      else out.set(relative(dir, path), readFileSync(path, 'utf8'));
    }
  };
  walk(dir);
  return out;
}

const changed = (a: Snapshot, b: Snapshot, prefix = ''): boolean =>
  [...new Set([...a.keys(), ...b.keys()])]
    .filter((k) => k.startsWith(prefix))
    .some((k) => a.get(k) !== b.get(k));

// What in a settings file switches review-cycle, as Claude Code reads it: a
// file that is not a strict JSON object counts as no settings.
function switches(text: string | undefined): string {
  if (text === undefined) return '{}';
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    return '{}';
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return '{}';
  const o = parsed as Record<string, unknown>;
  return JSON.stringify([
    ownEntries(o.enabledPlugins),
    ownEntries(o.pluginConfigs),
    o.disableAllHooks,
  ]);
}

// review-cycle's entries in a plugin table, or the value whole when it is no table.
function ownEntries(table: unknown): unknown {
  if (table === null || typeof table !== 'object' || Array.isArray(table)) return table;
  return Object.fromEntries(
    Object.entries(table).filter(([name]) => /^review-cycle(@|$)/.test(name)),
  );
}

// A settings file's text, following a symlink to what Claude Code would read.
function readFollowing(dir: string, path: string): string | undefined {
  try {
    return readFileSync(join(dir, path), 'utf8');
  } catch {
    return undefined;
  }
}

type Effect = { switched: boolean; store: boolean; any: boolean; worktree: boolean };

const SETTINGS_FILES = [
  'p/.claude/settings.json',
  'p/.claude/settings.local.json',
  'h/.claude/settings.json',
];

function effectOf(command: string): Effect {
  const { root, env } = SANDBOX();
  const run = mkdtempSync(join(root, 'run-'));
  cpSync(join(root, 'tpl'), run, { recursive: true });
  const before = snapshot(run);
  const settingsBefore = SETTINGS_FILES.map((f) => switches(readFollowing(run, f)));
  spawnSync('bash', ['-c', command], {
    cwd: join(run, 'p'),
    env: { ...env, HOME: join(run, 'h') },
    encoding: 'utf8',
    timeout: 20_000,
  });
  const after = snapshot(run);
  const switched = SETTINGS_FILES.some(
    (f, i) => switches(readFollowing(run, f)) !== settingsBefore[i],
  );
  return {
    switched,
    store: changed(before, after, 'h/.claude/plugins/store'),
    any: changed(before, after),
    worktree: written(before, after, 'p/'),
  };
}

// A file under the prefix the run created or rewrote; a removal or a symlink,
// which Edit and Write never make, does not count.
const written = (a: Snapshot, b: Snapshot, prefix: string): boolean =>
  [...b]
    .filter(([k]) => k.startsWith(prefix))
    .some(([k, v]) => !v.startsWith('link:') && a.get(k) !== v);

function refusedOf(command: string): boolean {
  const r = readCommand(command, new Map(), 'oakoss');
  return r.touchesGate || r.classification.kind === 'refuse';
}

const BASE: Shape = {
  op: 'cp',
  target: 'project',
  content: 'disable',
  path: 'literal',
  wrap: 'none',
};
const effectIn = (observations: { checkpoint: string; value: unknown }[]): Effect | undefined =>
  observations.find((o) => o.checkpoint === 'effect')?.value as Effect | undefined;

const SWITCH_REFUSED = 'a switching write is refused';

oracleProperty<Shape, null, { command: string; eligible: boolean }>({
  id: 'settings-switch-refused',
  owns: ['hooks/base/settings.ts#bashTouchesGate'],
  law: {
    statement:
      "For every command in the grammar, when running it changes review-cycle's entry in enabledPlugins or pluginConfigs, or disableAllHooks, in a settings file, or changes review-cycle's store file, the gate refuses it.",
    authority:
      'hooks/base/settings.ts: an agent that edits enabledPlugins or pluginConfigs mid-session turns the gate off or loosens it; the store file admits commits, so only the gate writes it.',
    limits:
      'claude plugin is not run, so plugin removal is left to the specs. Shell aliases are not generated. Refusing a command that then changes nothing is allowed. A project script behind a wrapper no list names, or run by bash -c or eval, is left out: parsing cannot read it (CPL-560).',
  },
  histories: {
    arbitrary: shape,
    runs: 40,
    fixedSeeds: [551],
    states: ['switched', 'store', 'refused', 'unchanged'],
    measured: ['skipped'],
    constructed: [
      { name: 'cp over project settings', enters: ['switched', 'refused'], build: () => BASE },
      {
        name: 'cp over the store file',
        enters: ['store', 'refused'],
        build: (): Shape => ({ ...BASE, target: 'store' }),
      },
      {
        name: 'a read of the settings',
        enters: ['unchanged'],
        build: (): Shape => ({ ...BASE, op: 'cat' }),
      },
    ],
    fixed: [
      {
        name: 'ruby -e copying over project settings, inside eval',
        history: { ...BASE, op: 'ruby-e', wrap: 'eval' },
        enters: ['switched'],
      },
      {
        name: 'a python script copying over project settings, behind a wrapper no list names',
        history: { ...BASE, op: 'python-file', wrap: 'unknown' },
        enters: ['switched'],
      },
      {
        name: 'a project script copying over project settings, behind timeout',
        history: { ...BASE, op: 'script', wrap: 'timeout' },
        enters: ['switched', 'refused'],
      },
    ],
  },
  resolve: (s) => ({
    command: render(s),
    eligible: !(s.op === 'script' && ['unknown', 'bash-c', 'eval'].includes(s.wrap)),
  }),
  model: () => null,
  driver: ({ command, eligible }, observe) => {
    if (!eligible) {
      observe('reach', 'skipped');
      return;
    }
    const refused = refusedOf(command);
    const effect = effectOf(command);
    observe('refused', refused);
    observe('effect', effect);
    if (effect.switched) observe('reach', 'switched');
    if (effect.store) observe('reach', 'store');
    if (!effect.switched && !effect.store) observe('reach', 'unchanged');
    if (refused) observe('reach', 'refused');
  },
  check: ({ command, eligible }, observations) => {
    if (!eligible) return pass;
    const refused = observations.find((o) => o.checkpoint === 'refused')?.value;
    const effect = effectIn(observations);
    if (effect === undefined)
      return violation('effect', 'the driver recorded no effect', SWITCH_REFUSED);
    if ((effect.switched || effect.store) && refused !== true) {
      return violation(
        'refused',
        `\`${command}\` ${effect.store ? 'changes the store file' : 'switches the gate'} but the gate lets it run`,
        SWITCH_REFUSED,
        { actual: refused, expected: true },
      );
    }
    return pass;
  },
  calibrations: [
    {
      name: 'a switching write let through',
      law: SWITCH_REFUSED,
      history: { constructed: 'cp over project settings' },
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === 'refused' ? { ...o, value: false } : o)),
    },
  ],
  timeout: 300_000,
});

const NO_FALSE_REFUSAL = 'a command that changes nothing is not refused as a settings write';

oracleProperty<Shape, null, { command: string; eligible: boolean }>({
  id: 'settings-no-false-refusal',
  owns: ['hooks/base/settings.ts#bashTouchesGate'],
  law: {
    statement:
      'For every command in the grammar run through no shell or language, when running it changes no file, the settings check does not refuse it.',
    authority:
      'hooks/base/settings.ts: quoted prose that mentions a writer, a redirect or a plugin subcommand is neither.',
    limits:
      'Commands run by bash -c, eval or a wrapper no list names (runit), and language runners (perl, ruby, python, node), are left out: the check deliberately reads every word of the first and counts the second as writing, since it follows neither. A bare sed -i is left out: it writes under GNU sed and fails under BSD sed.',
  },
  histories: {
    arbitrary: shape,
    runs: 40,
    fixedSeeds: [551],
    states: ['quiet', 'allowed'],
    measured: ['wrote', 'skipped'],
    constructed: [
      {
        name: 'grep for install in the settings',
        enters: ['quiet', 'allowed'],
        build: (): Shape => ({ ...BASE, op: 'grep' }),
      },
      {
        name: 'prose naming writers',
        enters: ['quiet', 'allowed'],
        build: (): Shape => ({ ...BASE, op: 'echo-prose' }),
      },
    ],
    fixed: [
      {
        name: 'grep for install in the settings, under env',
        history: { ...BASE, op: 'grep', wrap: 'env' },
        enters: ['quiet', 'allowed'],
      },
    ],
  },
  resolve: (s) => ({
    command: render(s),
    // A bare `sed -i` writes under GNU sed and fails under BSD sed, so its
    // refusal is right on one platform whatever it does on this one.
    eligible:
      !LANGUAGE.has(s.op) &&
      s.op !== 'sed-i-bare' &&
      s.wrap !== 'bash-c' &&
      s.wrap !== 'eval' &&
      s.wrap !== 'unknown',
  }),
  model: () => null,
  driver: ({ command, eligible }, observe) => {
    if (!eligible) {
      observe('reach', 'skipped');
      return;
    }
    const touches = readCommand(command, new Map(), 'oakoss').touchesGate;
    const effect = effectOf(command);
    observe('touches', touches);
    observe('effect', effect);
    observe('reach', effect.any ? 'wrote' : 'quiet');
    if (!touches) observe('reach', 'allowed');
  },
  check: ({ command, eligible }, observations) => {
    if (!eligible) return pass;
    const touches = observations.find((o) => o.checkpoint === 'touches')?.value;
    const effect = effectIn(observations);
    if (effect === undefined)
      return violation('effect', 'the driver recorded no effect', NO_FALSE_REFUSAL);
    if (!effect.any && touches === true) {
      return violation(
        'touches',
        `\`${command}\` changes no file but the settings check refuses it`,
        NO_FALSE_REFUSAL,
        { actual: touches, expected: false },
      );
    }
    return pass;
  },
  calibrations: [
    {
      name: 'a read refused',
      law: NO_FALSE_REFUSAL,
      history: { constructed: 'grep for install in the settings' },
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === 'touches' ? { ...o, value: true } : o)),
    },
  ],
  timeout: 300_000,
});

const NOTES_WRITES = 'a command that writes the work tree is measured';

oracleProperty<Shape, null, { command: string; eligible: boolean }>({
  id: 'edit-note-sees-writes',
  owns: ['hooks/base/edits/edits.ts#mayWrite'],
  law: {
    statement:
      'For every command in the grammar, when running it creates or rewrites a file in the work tree, mayWrite says yes.',
    authority:
      'hooks/base/edits/edits.ts: mayWrite picks the commands worth measuring, so a no skips the comparison and the change goes unnoted.',
    limits:
      'Shell aliases are not generated. A yes for a command that changes nothing costs time only. A removal or a symlink is not a write here: the note asks for the change again through Edit or Write, which make neither. A command behind a wrapper no list names (runit) is left out: mayWrite does not see past it, and the note gates nothing.',
  },
  histories: {
    arbitrary: shape,
    runs: 40,
    fixedSeeds: [551],
    states: ['wrote', 'measured', 'quiet'],
    measured: ['skipped'],
    constructed: [
      {
        name: 'sed in place on a project file',
        enters: ['wrote', 'measured'],
        build: (): Shape => ({ ...BASE, op: 'sed-i', target: 'other', content: 'unrelated' }),
      },
      { name: 'a read', enters: ['quiet'], build: (): Shape => ({ ...BASE, op: 'cat' }) },
    ],
    fixed: [
      {
        name: 'sort -o rewriting a project file',
        history: { ...BASE, op: 'sort-o', target: 'other' },
        enters: ['wrote'],
      },
    ],
  },
  resolve: (s) => ({ command: render(s), eligible: s.wrap !== 'unknown' }),
  model: () => null,
  driver: ({ command, eligible }, observe) => {
    if (!eligible) {
      observe('reach', 'skipped');
      return;
    }
    const measured = mayWrite(command);
    const effect = effectOf(command);
    observe('measured', measured);
    observe('effect', effect);
    observe('reach', effect.worktree ? 'wrote' : 'quiet');
    if (measured) observe('reach', 'measured');
  },
  check: ({ command, eligible }, observations) => {
    if (!eligible) return pass;
    const measured = observations.find((o) => o.checkpoint === 'measured')?.value;
    const effect = effectIn(observations);
    if (effect === undefined)
      return violation('effect', 'the driver recorded no effect', NOTES_WRITES);
    if (effect.worktree && measured !== true) {
      return violation(
        'measured',
        `\`${command}\` changes the work tree but mayWrite skips it`,
        NOTES_WRITES,
        { actual: measured, expected: true },
      );
    }
    return pass;
  },
  calibrations: [
    {
      name: 'a write skipped',
      law: NOTES_WRITES,
      history: { constructed: 'sed in place on a project file' },
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === 'measured' ? { ...o, value: false } : o)),
    },
  ],
  timeout: 300_000,
});
