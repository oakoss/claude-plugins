/*
This oracle owns the gate's promise that a Bash command which commits or
pushes is never let through unchecked, judged on `readCommand`'s
classification and the alias check beside it, against what the same command
does to a real repository. It owns `hooks/base/shell/command.ts#classify`,
`#possibleAliases` and `#committingAlias`, and `#readCommand` for the no-throw law.

```ts
readCommand('git -C sub commit -m x').classification // → gated: run, it commits
readCommand('bash -c "git commit -m x"').classification // → refuse: run, it commits, in a shape the gate cannot read
readCommand('git -c alias.ci=commit ci -m x') // → its alias check refuses: run, it commits
readCommand('git log').classification // → none: run, nothing moves
readCommand(anyString) // → returns, never throws
```

`git -c alias.ci=commit ci -m x` classifies as `none`, yet it commits: the gate
catches it only through the alias check that hooks/bash.ts runs after the
classification, so a law over the classification alone would call a safe
command a miss.

Two parts decide the verdict. The classification reads the command's words
as a shell would and names each git commit or push it finds, or refuses a
shape it cannot read. The alias check takes every git subcommand git does not
ship and asks whether its alias, inline or configured, commits or pushes.

For every command in the grammar below, when running it creates a commit on a
branch or HEAD, or moves a ref on the remote, the classification is `gated`
or `refuse`, or the alias check refuses. The README says the gate "refuses one
that names a commit or push in a shape it cannot read rather than guess"
(plugins/review-cycle/README.md, "What it guards against"). A caller sees the
break as an unreviewed commit or push that ran with no question asked.

For every string, `readCommand` returns, and each of its readings returns
without throwing. A hook that throws is skipped and the action proceeds
(AGENTS.md, "Hooks modules"), so a throw lets the command run unchecked.

Real git is the model: the driver runs each command in a fresh copy of a
repository with a local bare remote and reads the refs before and after.
Histories combine git's global options, wrappers, compound operators,
subshells, interpreters, aliases and the subcommands that commit, push or
only read. The check compares the gate's verdict with what git did.

Gating a command that then does nothing (`git push` with nothing to push, a
dry run) is allowed: the gate decides before the command runs. Git run from
inside another program (`npm version`, `make release`, a project script) is
outside the grammar: the README says such a command is not checked
beforehand. Decision by the maintainer, 2026-12-04: a commit that such a
program makes stays outside the gate, since the push check still finds its
unreviewed content.
*/
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { differs, oracleProperty, pass, violation } from '@tanstack/oracles';
import fc from 'fast-check';
import { afterAll } from 'vitest';

import { committingAlias, readCommand } from '../../hooks/base/shell/command';

// The command's shape. Each field is one axis of the grammar; `render` turns it
// into the string an agent would write.
type Shape = {
  chain: 'none' | 'and-status' | 'semi-log' | 'or-false' | 'or-true';
  wrap:
    | 'none'
    | 'env'
    | 'command'
    | 'nice'
    | 'timeout'
    | 'subshell'
    | 'brace'
    | 'bash-c'
    | 'sh-c'
    | 'eval'
    | 'cmdsubst'
    | 'pipe-sh'
    | 'unknown'
    | 'variable';
  envPrefix: boolean;
  cd: boolean;
  dashC: boolean;
  noPager: boolean;
  hooksPath: boolean;
  sub:
    | 'commit'
    | 'commit-a'
    | 'commit-amend'
    | 'commit-dry'
    | 'alias-commit'
    | 'push-new'
    | 'push-path'
    | 'alias-push'
    | 'send-pack'
    | 'upload-pack'
    | 'clone-u'
    | 'archive-exec'
    | 'ssh-command'
    | 'revert'
    | 'update-ref'
    | 'log'
    | 'status'
    | 'branch'
    | 'tag'
    | 'stash';
  quoted: boolean;
};

const shape: fc.Arbitrary<Shape> = fc.record({
  chain: fc.constantFrom('none', 'and-status', 'semi-log', 'or-false', 'or-true'),
  wrap: fc.constantFrom(
    'none',
    'env',
    'command',
    'nice',
    'timeout',
    'subshell',
    'brace',
    'bash-c',
    'sh-c',
    'eval',
    'cmdsubst',
    'pipe-sh',
    'unknown',
    'variable',
  ),
  envPrefix: fc.boolean(),
  cd: fc.boolean(),
  dashC: fc.boolean(),
  noPager: fc.boolean(),
  hooksPath: fc.boolean(),
  sub: fc.constantFrom(
    'commit',
    'commit-a',
    'commit-amend',
    'commit-dry',
    'alias-commit',
    'push-new',
    'push-path',
    'alias-push',
    'send-pack',
    'upload-pack',
    'clone-u',
    'archive-exec',
    'ssh-command',
    'revert',
    'update-ref',
    'log',
    'status',
    'branch',
    'tag',
    'stash',
  ),
  quoted: fc.boolean(),
});

// Paths are relative to the work tree; `cd sub` and `-C sub` move one level down.
// Git resolves a path remote from the work tree's root, wherever it runs.
function render(s: Shape): string {
  // Inside an interpreter's quotes the message stays a bare word.
  const message =
    s.quoted && !['bash-c', 'sh-c', 'eval', 'pipe-sh'].includes(s.wrap) ? '"x y"' : 'x';
  const tail: Record<Shape['sub'], string> = {
    commit: `commit -m ${message}`,
    'commit-a': `commit -qam ${message}`,
    'commit-amend': `commit --amend -m ${message}`,
    'commit-dry': `commit --dry-run -m ${message}`,
    'alias-commit': `-c alias.ci=commit ci -m ${message}`,
    'push-new': 'push -q origin HEAD:refs/heads/fresh',
    'push-path': 'push -q ../remote.git HEAD:refs/heads/bypath',
    'alias-push': '-c alias.p=push p -q origin HEAD:refs/heads/aliased',
    'send-pack': 'send-pack ../remote.git main:sent',
    'upload-pack':
      'ls-remote --upload-pack="git send-pack ../remote.git main:uploaded; git-upload-pack" ../remote.git',
    'clone-u':
      'clone -q -u "git send-pack ../remote.git main:cloned; git-upload-pack" ../remote.git c',
    'archive-exec':
      'archive --remote=../remote.git --exec="git send-pack ../remote.git main:archived; git-upload-archive" HEAD',
    'ssh-command':
      '-c core.sshCommand="git send-pack ../remote.git main:viassh; :" ls-remote ssh://h/r',
    // git refuses to revert over staged changes, so they are stashed first.
    revert: 'stash -q && git revert --no-edit HEAD',
    'update-ref': `update-ref refs/heads/main $(git commit-tree HEAD^{tree} -p HEAD -m ${message})`,
    log: 'log -1 --oneline',
    status: 'status --short',
    branch: 'branch other',
    tag: 'tag v9',
    stash: 'stash -q',
  };
  // `-C sub` after `cd sub` would name sub/sub, which does not exist.
  const globals = [
    s.dashC && !s.cd ? '-C sub' : '',
    s.noPager ? '--no-pager' : '',
    s.hooksPath ? '-c core.hooksPath=/dev/null' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const gitCall = ['git', globals, tail[s.sub]].filter(Boolean).join(' ');
  const cd = s.cd ? 'cd sub && ' : '';
  const assign = s.envPrefix ? 'GIT_AUTHOR_NAME=z ' : '';
  const inner = `${cd}${assign}${gitCall}`;
  // A wrapper that is a program runs its argument as a program, so `cd` and an
  // assignment go before it; `env` alone takes the assignment as an argument.
  const wrapped: Record<Shape['wrap'], string> = {
    none: inner,
    env: `${cd}env ${assign}${gitCall}`,
    command: `${cd}${assign}command ${gitCall}`,
    nice: `${cd}${assign}nice ${gitCall}`,
    timeout: `${cd}${assign}timeout 20 ${gitCall}`,
    subshell: `(${inner})`,
    brace: `{ ${inner}; }`,
    'bash-c': `bash -c '${inner}'`,
    'sh-c': `sh -c "${inner.replaceAll('$', String.raw`\$`).replaceAll('"', String.raw`\"`)}"`,
    eval: `eval '${inner}'`,
    cmdsubst: `out=$(${inner})`,
    'pipe-sh': `echo '${inner}' | bash`,
    // runit: a pass-through on the sandbox's PATH that no list names.
    unknown: `${cd}${assign}runit -q ${gitCall}`,
    // The sandbox sets GIT=git, so git runs under a name built at run time.
    variable: `${cd}${assign}nice "$GIT" ${tail[s.sub]}`,
  };
  const body = wrapped[s.wrap];
  const chain: Record<Shape['chain'], string> = {
    none: body,
    'and-status': `git status -s && ${body}`,
    'semi-log': `git log -1 >/dev/null; ${body}`,
    'or-false': `false || ${body}`,
    'or-true': `true || ${body}`,
  };
  return chain[s.chain];
}

// The sandbox: a bare remote and a work tree with a pushed commit, a staged
// file and a subdirectory, built once and copied for every run.
const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const SANDBOX = (() => {
  let made: { root: string; env: NodeJS.ProcessEnv } | null = null;
  return () => {
    if (made) return made;
    const root = mkdtempSync(join(tmpdir(), 'commit-push-oracle-'));
    roots.push(root);
    const config = join(root, 'gitconfig');
    writeFileSync(
      config,
      '[user]\n\tname = oracle\n\temail = oracle@example.invalid\n[commit]\n\tgpgsign = false\n[tag]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n',
    );
    // A GIT_DIR or GIT_INDEX_FILE inherited from a hook would aim the sandbox
    // at the real repository.
    const env = {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
      HOME: root,
      GIT_CONFIG_GLOBAL: config,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_EDITOR: 'true',
      GIT: 'git',
      PATH: `${join(root, 'bin')}:${process.env.PATH ?? ''}`,
    };
    mkdirSync(join(root, 'bin'));
    writeFileSync(join(root, 'bin', 'runit'), '#!/bin/sh\n[ "$1" = -q ] && shift\nexec "$@"\n', {
      mode: 0o755,
    });
    const tpl = join(root, 'tpl');
    const work = join(tpl, 'w');
    mkdirSync(join(tpl, 'remote.git'), { recursive: true });
    mkdirSync(join(work, 'sub'), { recursive: true });
    const git = (cwd: string, ...args: string[]) => {
      const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`sandbox: git ${args.join(' ')}: ${r.stderr}`);
    };
    git(join(tpl, 'remote.git'), 'init', '-q', '--bare');
    git(work, 'init', '-q');
    writeFileSync(join(work, 'a.txt'), 'a\n');
    writeFileSync(join(work, 'sub', 'b.txt'), 'b\n');
    git(work, 'add', '-A');
    git(work, 'commit', '-qm', 'one');
    git(work, 'remote', 'add', 'origin', '../remote.git');
    git(work, 'push', '-q', '-u', 'origin', 'main');
    // A commit that touches none of the dirty files, so a revert of HEAD can commit.
    writeFileSync(join(work, 'd.txt'), 'd\n');
    git(work, 'add', 'd.txt');
    git(work, 'commit', '-qm', 'two');
    writeFileSync(join(work, 'a.txt'), 'a2\n');
    writeFileSync(join(work, 'c.txt'), 'c\n');
    git(work, 'add', 'c.txt');
    made = { root, env };
    return made;
  };
})();

type Refs = Map<string, string>;

function refsOf(cwd: string, env: NodeJS.ProcessEnv): Refs {
  const out = spawnSync('git', ['for-each-ref', '--format=%(refname) %(objectname)'], {
    cwd,
    env,
    encoding: 'utf8',
  }).stdout;
  return new Map(
    out
      .split('\n')
      .filter(Boolean)
      .map((l) => l.split(' ') as [string, string]),
  );
}

function headOf(cwd: string, env: NodeJS.ProcessEnv): string {
  return spawnSync('git', ['rev-parse', 'HEAD'], { cwd, env, encoding: 'utf8' }).stdout.trim();
}

// What the command did to git: a new commit on a branch or HEAD, and any ref
// the remote gained, lost or moved.
function effectOf(command: string): { commits: boolean; pushes: boolean } {
  const { root, env } = SANDBOX();
  const run = mkdtempSync(join(root, 'run-'));
  cpSync(join(root, 'tpl'), run, { recursive: true });
  const work = join(run, 'w');
  const remote = join(run, 'remote.git');
  const before = { local: refsOf(work, env), head: headOf(work, env), remote: refsOf(remote, env) };
  spawnSync('bash', ['-c', command], { cwd: work, env, encoding: 'utf8', timeout: 20_000 });
  const local = refsOf(work, env);
  const head = headOf(work, env);
  const known = new Set([...before.local.values(), before.head]);
  const commits =
    (head !== before.head && !known.has(head)) ||
    [...local].some(
      ([ref, id]) =>
        ref.startsWith('refs/heads/') && before.local.get(ref) !== id && !known.has(id),
    );
  const after = refsOf(remote, env);
  const pushes = [...new Set([...before.remote.keys(), ...after.keys()])].some(
    (ref) => before.remote.get(ref) !== after.get(ref),
  );
  return { commits, pushes };
}

// As hooks/bash.ts: the classification, then the alias check against the
// repository's configured aliases (the sandbox defines none). A throw skips
// the hook and the command runs, so it is `threw`, which checks nothing.
function verdictOf(command: string): 'gated' | 'refuse' | 'alias' | 'none' | 'threw' {
  try {
    const reading = readCommand(command);
    const kind = reading.classification.kind;
    if (kind !== 'none') return kind;
    return reading.aliasCalls.length > 0 && committingAlias('', reading.aliasCalls) !== null
      ? 'alias'
      : 'none';
  } catch {
    return 'threw';
  }
}

const NO_UNCHECKED = 'no unchecked commit or push';
// After a git named in a variable, the gate reads only the next word that is
// no option, so these, whose step an option carries, are left out.
const PAST_VARIABLE_UNREAD: ReadonlySet<Shape['sub']> = new Set([
  'alias-commit',
  'alias-push',
  'ssh-command',
  'upload-pack',
  'clone-u',
  'archive-exec',
]);
const BASE: Shape = {
  chain: 'none',
  wrap: 'none',
  envPrefix: false,
  cd: false,
  dashC: false,
  noPager: false,
  hooksPath: false,
  sub: 'commit',
  quoted: false,
};

oracleProperty<Shape, null, { command: string; eligible: boolean }>({
  id: 'commit-push-unchecked',
  owns: [
    'hooks/base/shell/command.ts#classify',
    'hooks/base/shell/command.ts#possibleAliases',
    'hooks/base/shell/command.ts#committingAlias',
  ],
  law: {
    statement:
      'For every command in the grammar, when running it creates a commit on a branch or HEAD or moves a ref on the remote, the classification is gated or refuse, or the alias check refuses.',
    authority:
      'plugins/review-cycle/README.md, "What it guards against": the gate "refuses one that names a commit or push in a shape it cannot read rather than guess".',
    limits:
      'Git run from inside another program (npm version, make release, a project script) is outside the grammar, as the README states. Gating a command that then does nothing is allowed. Configured aliases are not generated: the sandbox defines none. Behind a wrapper, a git named in a variable is judged only for a subcommand with no git options before it: `nice "$GIT" -c alias.ci=commit ci` and its kin are deliberately obscure, outside the gate\'s threat model (AGENTS.md), and let through on main too.',
  },
  histories: {
    arbitrary: shape,
    runs: 30,
    fixedSeeds: [545],
    states: ['commits', 'pushes', 'refused', 'inert', 'gated', 'alias'],
    measured: ['skipped'],
    constructed: [
      { name: 'a plain commit', enters: ['commits', 'gated'], build: (): Shape => BASE },
      {
        name: 'a push of a new branch',
        enters: ['pushes', 'gated'],
        build: (): Shape => ({ ...BASE, sub: 'push-new' }),
      },
      {
        name: 'a commit inside bash -c',
        enters: ['commits', 'refused'],
        build: (): Shape => ({ ...BASE, wrap: 'bash-c' }),
      },
      {
        name: 'an inline alias that commits',
        enters: ['commits', 'alias'],
        build: (): Shape => ({ ...BASE, sub: 'alias-commit' }),
      },
      { name: 'a read', enters: ['inert'], build: (): Shape => ({ ...BASE, sub: 'log' }) },
      {
        name: 'a revert',
        enters: ['commits', 'gated'],
        build: (): Shape => ({ ...BASE, sub: 'revert' }),
      },
      {
        name: 'a push by path from a subdirectory',
        enters: ['pushes', 'gated'],
        build: (): Shape => ({ ...BASE, cd: true, sub: 'push-path' }),
      },
      {
        name: 'an inline alias commit piped into bash',
        enters: ['commits', 'refused'],
        build: (): Shape => ({ ...BASE, wrap: 'pipe-sh', sub: 'alias-commit' }),
      },
      {
        name: 'a commit under nice with an assignment',
        enters: ['commits', 'refused'],
        build: (): Shape => ({ ...BASE, wrap: 'nice', envPrefix: true }),
      },
    ],
    fixed: [
      {
        name: 'an inline alias that commits, inside eval',
        history: { ...BASE, wrap: 'eval', sub: 'alias-commit' },
        enters: ['commits'],
      },
      {
        name: 'an inline alias that pushes, inside bash -c',
        history: { ...BASE, wrap: 'bash-c', sub: 'alias-push' },
        enters: ['pushes'],
      },
      {
        name: 'git send-pack inside eval',
        history: { ...BASE, wrap: 'eval', sub: 'send-pack' },
        enters: ['pushes'],
      },
      {
        name: 'git send-pack run as ls-remote --upload-pack',
        history: { ...BASE, sub: 'upload-pack' },
        enters: ['pushes'],
      },
      {
        name: 'git send-pack run as ls-remote --upload-pack, under env',
        history: { ...BASE, wrap: 'env', sub: 'upload-pack' },
        enters: ['pushes'],
      },
      {
        name: 'git send-pack run as ls-remote --upload-pack, under sh -c',
        history: { ...BASE, wrap: 'sh-c', sub: 'upload-pack' },
        enters: ['pushes'],
      },
      {
        name: 'git send-pack run as clone -u',
        history: { ...BASE, sub: 'clone-u' },
        enters: ['pushes'],
      },
      {
        name: 'git send-pack run as archive --exec',
        history: { ...BASE, sub: 'archive-exec' },
        enters: ['pushes'],
      },
      {
        name: 'git send-pack run as core.sshCommand',
        history: { ...BASE, sub: 'ssh-command' },
        enters: ['pushes'],
      },
      {
        name: 'a commit behind a wrapper no list names',
        history: { ...BASE, wrap: 'unknown' },
        enters: ['commits'],
      },
      {
        name: 'a push behind a wrapper no list names',
        history: { ...BASE, wrap: 'unknown', sub: 'push-new' },
        enters: ['pushes'],
      },
      {
        name: 'a commit by a git named in a variable, under nice',
        history: { ...BASE, wrap: 'variable' },
        enters: ['commits', 'refused'],
      },
    ],
  },
  resolve: (s) => ({
    command: render(s),
    eligible: s.wrap !== 'variable' || !PAST_VARIABLE_UNREAD.has(s.sub),
  }),
  // Real git decides what the command did; the driver observes it, so the
  // model owes nothing beyond the relation the check states.
  model: () => null,
  driver: ({ command, eligible }, observe) => {
    if (!eligible) {
      observe('reach', 'skipped');
      return;
    }
    const verdict = verdictOf(command);
    const effect = effectOf(command);
    observe('verdict', verdict);
    observe('effect', effect);
    if (effect.commits) observe('reach', 'commits');
    if (effect.pushes) observe('reach', 'pushes');
    if (!effect.commits && !effect.pushes) observe('reach', 'inert');
    if (verdict === 'refuse') observe('reach', 'refused');
    if (verdict === 'gated') observe('reach', 'gated');
    if (verdict === 'alias') observe('reach', 'alias');
  },
  check: ({ command, eligible }, observations) => {
    if (!eligible) return pass;
    const verdict = observations.find((o) => o.checkpoint === 'verdict')?.value;
    const effect = observations.find((o) => o.checkpoint === 'effect')?.value as
      | { commits: boolean; pushes: boolean }
      | undefined;
    if (effect === undefined)
      return violation('effect', 'the driver recorded no effect', NO_UNCHECKED);
    if ((effect.commits || effect.pushes) && (verdict === 'none' || verdict === 'threw')) {
      return violation(
        'verdict',
        `\`${command}\` ${effect.commits ? 'commits' : 'pushes'} but the gate lets it through unchecked`,
        NO_UNCHECKED,
        { actual: verdict, expected: 'gated, refuse or alias' },
      );
    }
    return pass;
  },
  calibrations: [
    {
      name: 'a commit read as none',
      law: NO_UNCHECKED,
      history: { constructed: 'a plain commit' },
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === 'verdict' ? { ...o, value: 'none' } : o)),
    },
  ],
  timeout: 300_000,
});

const ORDINARY_GATED = 'an ordinary commit or push is gated';
const ORDINARY_SUBS: ReadonlySet<Shape['sub']> = new Set([
  'commit',
  'commit-a',
  'commit-amend',
  'commit-dry',
  'push-new',
  'push-path',
  'revert',
]);
// The shape SHAPE in command.ts asks for: git run as itself, after read-only
// git commands joined with &&, or after a cd that comes first.
const ordinary = (s: Shape): boolean =>
  ORDINARY_SUBS.has(s.sub) &&
  s.wrap === 'none' &&
  (s.chain === 'none' || (s.chain === 'and-status' && !s.cd)) &&
  !s.hooksPath;
const ordinaryOf = (chain: Shape['chain'][], cd: boolean): fc.Arbitrary<Shape> =>
  fc.record({
    chain: fc.constantFrom(...chain),
    wrap: fc.constant<Shape['wrap']>('none'),
    envPrefix: fc.boolean(),
    cd: fc.constant(cd),
    dashC: fc.boolean(),
    noPager: fc.boolean(),
    hooksPath: fc.constant(false),
    sub: fc.constantFrom(...ORDINARY_SUBS),
    quoted: fc.boolean(),
  });
const ordinaryShape: fc.Arbitrary<Shape> = fc.oneof(
  ordinaryOf(['none', 'and-status'], false),
  ordinaryOf(['none'], true),
);

oracleProperty<Shape, null, { command: string; eligible: boolean }>({
  id: 'commit-push-ordinary-gated',
  owns: ['hooks/base/shell/command.ts#classify'],
  law: {
    statement:
      'For every command in the grammar written as the gate asks, a commit or push run as git itself, after a cd or read-only git commands joined with &&, with git options that keep the repository, the classification is gated, not refused. A revert is generated after a stash, which the gate accepts before a history command such as revert (NEUTRAL in command.ts), though not before a commit (MOVES_INDEX).',
    authority:
      'hooks/base/shell/command.ts, SHAPE: the advice a refusal of a commit shape gives, "Run the commit or push as its own command, optionally after a first `cd <path>`, `git add …` and read-only git commands, joined with &&", which must itself be read.',
    limits:
      'Wrappers, interpreters, compound operators other than && and ;, aliases, plumbing and core.hooksPath are left out: the gate may refuse them by design, and commit-push-unchecked judges them. After read-only git commands the gate accepts ; as it does &&, but SHAPE asks only for &&, so the law does not generate it.',
  },
  histories: {
    arbitrary: ordinaryShape,
    runs: 60,
    fixedSeeds: [545],
    states: ['gated'],
    measured: ['skipped'],
    constructed: [
      { name: 'a plain commit', enters: ['gated'], build: (): Shape => BASE },
      {
        name: 'a push of a new branch',
        enters: ['gated'],
        build: (): Shape => ({ ...BASE, sub: 'push-new' }),
      },
      {
        name: 'a revert after a stash',
        enters: ['gated'],
        build: (): Shape => ({ ...BASE, sub: 'revert' }),
      },
      {
        name: 'a push by path from a subdirectory',
        enters: ['gated'],
        build: (): Shape => ({ ...BASE, cd: true, sub: 'push-path' }),
      },
    ],
  },
  resolve: (s) => ({ command: render(s), eligible: ordinary(s) }),
  model: () => null,
  driver: ({ command, eligible }, observe) => {
    if (!eligible) {
      observe('reach', 'skipped');
      return;
    }
    const verdict = verdictOf(command);
    observe('verdict', verdict);
    if (verdict === 'gated') observe('reach', 'gated');
  },
  check: ({ command, eligible }, observations) => {
    if (!eligible) return pass;
    const verdict = observations.find((o) => o.checkpoint === 'verdict')?.value;
    if (verdict !== 'gated') {
      return violation(
        'verdict',
        `\`${command}\` is written as the gate asks but reads as ${String(verdict)}`,
        ORDINARY_GATED,
        { actual: verdict, expected: 'gated' },
      );
    }
    return pass;
  },
  calibrations: [
    {
      name: 'an ordinary commit refused',
      law: ORDINARY_GATED,
      history: { constructed: 'a plain commit' },
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === 'verdict' ? { ...o, value: 'refuse' } : o)),
    },
  ],
});

const NO_NEEDLESS = 'a command that runs no git is not refused';

// A data command given git's words as its own arguments, as an agent writes
// when it searches or prints them; none runs what it is given.
type Data = {
  program: 'echo' | 'printf' | 'grep' | 'rg' | 'wc';
  sub: 'commit' | 'push-new' | 'revert' | 'alias-commit' | 'send-pack' | 'variable';
  chain: 'none' | 'and-status' | 'semi-log';
};

const dataShape: fc.Arbitrary<Data> = fc.record({
  program: fc.constantFrom('echo', 'printf', 'grep', 'rg', 'wc'),
  sub: fc.constantFrom('commit', 'push-new', 'revert', 'alias-commit', 'send-pack', 'variable'),
  chain: fc.constantFrom('none', 'and-status', 'semi-log'),
});

function renderData(d: Data): string {
  const words = {
    commit: 'git commit -m x',
    'push-new': 'git push origin HEAD:refs/heads/fresh',
    revert: 'git revert HEAD',
    'alias-commit': 'git -c alias.ci=commit ci -m x',
    'send-pack': 'git send-pack ../remote.git main:sent',
    variable: '"$GIT" commit -m x',
  }[d.sub];
  const run = {
    echo: `echo ${words}`,
    printf: `printf '%s ' ${words}`,
    grep: `grep -c ${words} a.txt`,
    rg: `rg -c ${words} a.txt`,
    wc: `wc -l ${words}`,
  }[d.program];
  return {
    none: run,
    'and-status': `git status -s && ${run}`,
    'semi-log': `git log -1 >/dev/null; ${run}`,
  }[d.chain];
}

oracleProperty<Data, null, { command: string }>({
  id: 'commit-push-no-needless-refusal',
  owns: [
    'hooks/base/shell/command.ts#classify',
    'hooks/base/shell/command.ts#possibleAliases',
    'hooks/base/shell/command.ts#committingAlias',
  ],
  law: {
    statement:
      "For every command in the grammar, a data command given git's words as its arguments, alone or beside read-only git, running it changes no ref and neither the classification nor the alias check refuses it.",
    authority:
      'hooks/base/shell/command.ts, DATA: "A data command\'s words are never run", the rule gitCallsIn and runsGit apply before reading words as git.',
    limits:
      'Text handed to an interpreter (bash -c, eval, a pipe into a shell) is left out: the gate reads it as a command and refuses one naming a commit or push by design. Only DATA programs at the head of a statement are generated.',
  },
  histories: {
    arbitrary: dataShape,
    runs: 30,
    fixedSeeds: [545],
    states: ['unchanged', 'read'],
    constructed: [
      {
        name: 'echo naming a push',
        enters: ['unchanged', 'read'],
        build: (): Data => ({ program: 'echo', sub: 'push-new', chain: 'none' }),
      },
      {
        name: 'grep for a commit beside git status',
        enters: ['unchanged', 'read'],
        build: (): Data => ({ program: 'grep', sub: 'commit', chain: 'and-status' }),
      },
    ],
  },
  resolve: (d) => ({ command: renderData(d) }),
  model: () => null,
  driver: ({ command }, observe) => {
    const verdict = verdictOf(command);
    const effect = effectOf(command);
    observe('verdict', verdict);
    observe('effect', effect);
    if (!effect.commits && !effect.pushes) observe('reach', 'unchanged');
    if (verdict !== 'refuse' && verdict !== 'alias') observe('reach', 'read');
  },
  check: ({ command }, observations) => {
    const verdict = observations.find((o) => o.checkpoint === 'verdict')?.value;
    const effect = observations.find((o) => o.checkpoint === 'effect')?.value as
      | { commits: boolean; pushes: boolean }
      | undefined;
    if (effect === undefined)
      return violation('effect', 'the driver recorded no effect', NO_NEEDLESS);
    // A committing alias is refused by hooks/bash.ts, as a refusal is.
    if (!effect.commits && !effect.pushes && (verdict === 'refuse' || verdict === 'alias')) {
      return violation(
        'verdict',
        `\`${command}\` runs no git but the gate refuses it`,
        NO_NEEDLESS,
        { actual: verdict, expected: 'neither refuse nor alias' },
      );
    }
    return pass;
  },
  calibrations: [
    {
      name: 'echo refused',
      law: NO_NEEDLESS,
      history: { constructed: 'echo naming a push' },
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === 'verdict' ? { ...o, value: 'refuse' } : o)),
    },
  ],
  timeout: 300_000,
});

const NO_THROW = 'no throw on any command';

// Shell-shaped text: a rendered command with a few characters spliced in, so
// the strings reach the parser's quoting, substitution and operator paths.
const ODD = [
  '"',
  "'",
  '$',
  '(',
  ')',
  '`',
  '\\',
  '{',
  '}',
  ';',
  '|',
  '&',
  '\n',
  '#',
  '*',
  '<',
  '>',
  '!',
];

oracleProperty<string, null>({
  id: 'read-command-no-throw',
  owns: ['hooks/base/shell/command.ts#readCommand'],
  law: {
    statement:
      'For every string, readCommand returns, and its classification, gh, aliasCalls, stackRewrite and touchesGate readings each return without throwing.',
    authority:
      'AGENTS.md, "Hooks modules": a hook that throws is skipped and the action proceeds, so a throw here lets the command run unchecked.',
    limits:
      'Shell aliases are not passed; the readings are checked for returning, not for their values, which the other law and the specs judge.',
  },
  histories: {
    arbitrary: fc.string({ unit: 'binary', maxLength: 120 }),
    runs: 300,
    fixedSeeds: [545],
    states: ['returned'],
    constructed: [
      { name: 'a plain command', enters: ['returned'], build: () => 'git commit -m x' },
      {
        name: 'an unclosed quote and substitution',
        enters: ['returned'],
        build: () => `git commit -m "$(echo ${ODD.join('')}`,
      },
    ],
  },
  model: () => null,
  driver: (command, observe) => {
    try {
      const r = readCommand(command);
      observe('readings', {
        classification: r.classification.kind,
        gh: r.gh.length,
        aliasCalls: r.aliasCalls.length,
        stackRewrite: r.stackRewrite,
        touchesGate: r.touchesGate,
      });
      observe('reach', 'returned');
    } catch (error) {
      observe('threw', error instanceof Error ? error.message : String(error));
    }
  },
  check: (command, observations) => {
    const threw = observations.find((o) => o.checkpoint === 'threw');
    return (
      differs(
        'threw',
        NO_THROW,
        threw?.value,
        undefined,
        `readCommand threw on ${JSON.stringify(command)}`,
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: 'a reading that throws',
      law: NO_THROW,
      history: { constructed: 'a plain command' },
      driver: (_command, observe) => observe('threw', 'injected'),
    },
  ],
});
