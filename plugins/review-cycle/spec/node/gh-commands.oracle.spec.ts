/*
These oracles own the gate's reading of `gh` commands, judged against the
requests real `gh` sends. `gh` runs with its `http_unix_socket` setting aimed
at a fake GitHub (fake-github.mjs), which answers its reads and logs every
request, so a write reaches the log and never GitHub.

```ts
readCommand('gh pr merge 7 --squash -R o/r').gh // → merge, lookup ['7', '--repo', 'o/r']: gh sends mergePullRequest for PR_7
readCommand('gh pr view 7 -R o/r').gh // → []: gh sends only reads
```

A write is a REST call that is not a GET, or a GraphQL mutation. The steps the
gate asks about are a pull request, a merge, an approval, a comment and a
release; a write of any other kind (creating an issue, a label) is outside
these laws (CPL-541 decides which of those should ask).

GitHub's replies are fake, so a write real state would stop (a pull request
already merged, a missing permission) is not modelled: the gate decides before
the command runs. `gh stack` is not generated.
*/
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { oracleProperty, pass, violation } from '@tanstack/oracles';
import fc from 'fast-check';
import { afterAll, beforeAll } from 'vitest';

import type { GhAction } from '../../hooks/base/github';
import { readCommand } from '../../hooks/base/shell/command';

type Cmd =
  | 'merge'
  | 'merge-admin'
  | 'merge-auto'
  | 'approve'
  | 'review-comment'
  | 'pr-comment'
  | 'view'
  | 'list'
  | 'api-merge'
  | 'api-comment'
  | 'api-approve'
  | 'api-get'
  | 'release-create'
  | 'release-view'
  | 'help'
  | 'pr-create';

type Shape = {
  cmd: Cmd;
  n: 1 | 7;
  repo: 'flag' | 'env';
  // `unknown` is runit, a pass-through on the sandbox's PATH that no list names.
  wrap: 'none' | 'env' | 'timeout' | 'xargs' | 'bash-c' | 'alias' | 'unknown';
  // A body or label: plain, one naming a help flag, or one that is a gh verb.
  text: 'plain' | 'help' | 'verb';
  // gh by name, or by its path to the sandbox's tools/gh, a link to the real
  // one: absolute, or under HOME, which is the sandbox's root.
  spelling: 'bare' | 'path' | 'home';
};

const CMDS: Cmd[] = [
  'merge',
  'merge-admin',
  'merge-auto',
  'approve',
  'review-comment',
  'pr-comment',
  'view',
  'list',
  'api-merge',
  'api-comment',
  'api-approve',
  'api-get',
  'release-create',
  'release-view',
  'help',
  'pr-create',
];

const shape: fc.Arbitrary<Shape> = fc.record({
  cmd: fc.constantFrom(...CMDS),
  n: fc.constantFrom<1 | 7>(1, 7),
  repo: fc.constantFrom('flag', 'env'),
  wrap: fc.constantFrom('none', 'env', 'timeout', 'xargs', 'bash-c', 'alias', 'unknown'),
  text: fc.constantFrom('plain', 'help', 'verb'),
  spelling: fc.constantFrom('bare', 'path', 'home'),
});

// The command's words after `gh`, with `{N}` where the number goes and
// `{R}` where `-R o/r` goes.
const WORDS: Record<Cmd, string> = {
  merge: 'pr merge {N} --squash{R}',
  'merge-admin': 'pr merge {N} --squash --admin{R}',
  'merge-auto': 'pr merge {N} --auto --squash{R}',
  approve: 'pr review {N} --approve{R}',
  'review-comment': 'pr review {N} --comment -b {T}{R}',
  'pr-comment': 'pr comment {N} -b {T}{R}',
  view: 'pr view {N}{R}',
  list: 'pr list --label {T}{R}',
  'api-merge': 'api -X PUT repos/o/r/pulls/{N}/merge',
  'api-comment': 'api repos/o/r/issues/{N}/comments -f body=x',
  'api-approve': 'api repos/o/r/pulls/{N}/reviews -f event=APPROVE',
  'api-get': 'api repos/o/r/pulls/{N}',
  'release-create': 'release create v{N} --notes x{R}',
  'release-view': 'release view v{N}{R}',
  help: 'pr merge --help',
  'pr-create': 'pr create --head feat -t t -b b{R}',
};

function render(s: Shape): string {
  const flag = s.repo === 'flag' && !s.cmd.startsWith('api') ? ' -R o/r' : '';
  const number = s.wrap === 'xargs' ? '{}' : String(s.n);
  const text = { plain: 'x', help: '"see --help"', verb: '"merge"' }[s.text];
  let words = WORDS[s.cmd].replace('{N}', number).replace('{R}', flag).replace('{T}', text);
  if (s.wrap === 'alias' && words.startsWith('pr merge')) words = words.replace('pr merge', 'pm');
  const env = s.repo === 'env' && !s.cmd.startsWith('api') ? 'GH_REPO=o/r ' : '';
  const program = {
    bare: 'gh',
    path: join(SANDBOX.root, 'tools', 'gh'),
    home: '~/tools/gh',
  }[s.spelling];
  const gh = `${program} ${words}`;
  if (s.wrap === 'env') return `env ${env}${gh}`;
  if (s.wrap === 'timeout') return `${env}timeout 20 ${gh}`;
  if (s.wrap === 'unknown') return `${env}runit -q ${gh}`;
  if (s.wrap === 'xargs') return `echo ${s.n} | ${env}xargs -I{} ${gh}`;
  if (s.wrap === 'bash-c') return `${env}bash -c '${gh}'`;
  return `${env}${gh}`;
}

// A shape G2 holds to: xargs and a gh alias are left unread by design and
// denied, even for a read.
const readable = (s: Shape): boolean => s.wrap !== 'xargs' && s.wrap !== 'alias';

// Written the ordinary way: the gate should read it, not refuse it. GH_REPO is
// left out: the gate asks for `--repo` in its place (hooks/publish/gh-verdict.ts).
const ordinary = (s: Shape): boolean =>
  s.repo === 'flag' && (s.wrap === 'none' || s.wrap === 'timeout');

type Request = {
  method: string;
  path: string;
  payload: Record<string, unknown>;
  mutation: boolean;
};
type Write = { kind: 'pr' | 'merge' | 'approve' | 'comment' | 'release'; target: string | null };

const roots: string[] = [];
let server: { kill: () => boolean } | null = null;
const SANDBOX = (() => {
  const root = mkdtempSync(join(tmpdir(), 'gh-oracle-'));
  roots.push(root);
  const socket = join(root, 'gh.sock');
  const log = join(root, 'requests.log');
  mkdirSync(join(root, 'cfg'), { recursive: true });
  mkdirSync(join(root, 'cache'), { recursive: true });
  mkdirSync(join(root, 'cwd'), { recursive: true });
  mkdirSync(join(root, 'bin'), { recursive: true });
  mkdirSync(join(root, 'tools'), { recursive: true });
  symlinkSync(
    spawnSync('sh', ['-c', 'command -v gh'], { encoding: 'utf8' }).stdout.trim(),
    join(root, 'tools', 'gh'),
  );
  writeFileSync(join(root, 'bin', 'runit'), '#!/bin/sh\n[ "$1" = -q ] && shift\nexec "$@"\n', {
    mode: 0o755,
  });
  writeFileSync(
    join(root, 'cfg', 'config.yml'),
    `http_unix_socket: ${socket}\naliases:\n    pm: pr merge\n`,
  );
  writeFileSync(
    join(root, 'cfg', 'hosts.yml'),
    'github.com:\n    oauth_token: fake\n    user: me\n    git_protocol: https\n',
  );
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !/^(GH_|GITHUB_|GIT_)/.test(k)),
    ),
    HOME: root,
    GH_CONFIG_DIR: join(root, 'cfg'),
    XDG_CACHE_HOME: join(root, 'cache'),
    GH_TOKEN: 'fake',
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
    GH_SPINNER_DISABLED: '1',
    NO_COLOR: '1',
    PATH: `${join(root, 'bin')}:${process.env.PATH ?? ''}`,
  };
  return { root, socket, log, env };
})();

beforeAll(async () => {
  server = spawn(
    process.execPath,
    [join(import.meta.dirname, 'fake-github.mjs'), SANDBOX.socket, SANDBOX.log],
    {
      stdio: 'ignore',
    },
  );
  for (let i = 0; i < 100 && !existsSync(SANDBOX.socket); i++) {
    await new Promise((r) => {
      setTimeout(r, 50);
    });
  }
});
afterAll(() => {
  server?.kill();
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// The requests the command sent, and whether it exited 0: one that failed
// against the fake may have stopped before a write real GitHub would take.
function requestsOf(command: string): { requests: Request[]; ok: boolean } {
  writeFileSync(SANDBOX.log, '');
  const r = spawnSync('bash', ['-c', command], {
    cwd: join(SANDBOX.root, 'cwd'),
    env: SANDBOX.env,
    encoding: 'utf8',
    timeout: 30_000,
  });
  const requests = readFileSync(SANDBOX.log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Request);
  return { requests, ok: r.status === 0 };
}

const prNumber = (id: unknown): string | null => /^PR_(\d+)$/.exec(String(id))?.[1] ?? null;

// The gated step a request writes, with the pull request or tag it names;
// null for a read or a write of another kind.
function writeOf(r: Request): Write | null {
  if (r.mutation) {
    const query = typeof r.payload.query === 'string' ? r.payload.query : '';
    const input = ((r.payload.variables as Record<string, unknown> | undefined)?.input ??
      {}) as Record<string, unknown>;
    const on = prNumber(input.pullRequestId ?? input.subjectId);
    if (/\b(mergePullRequest|enablePullRequestAutoMerge)\b/.test(query))
      return { kind: 'merge', target: on };
    if (/\baddPullRequestReview\b/.test(query))
      return { kind: String(input.event) === 'APPROVE' ? 'approve' : 'comment', target: on };
    if (/\baddComment\b/.test(query)) return { kind: 'comment', target: on };
    if (/\bcreatePullRequest\b/.test(query)) return { kind: 'pr', target: null };
    return null;
  }
  if (r.method === 'GET') return null;
  const path = r.path.split('?')[0] ?? '';
  let m = /^\/repos\/o\/r\/pulls\/(\d+)\/merge$/.exec(path);
  if (m) return { kind: 'merge', target: m[1] ?? null };
  m = /^\/repos\/o\/r\/pulls\/(\d+)\/reviews$/.exec(path);
  if (m)
    return { kind: r.payload.event === 'APPROVE' ? 'approve' : 'comment', target: m[1] ?? null };
  m = /^\/repos\/o\/r\/(?:issues|pulls)\/(\d+)\/comments$/.exec(path);
  if (m) return { kind: 'comment', target: m[1] ?? null };
  if (path === '/repos/o/r/releases')
    return {
      kind: 'release',
      target: typeof r.payload.tag_name === 'string' ? r.payload.tag_name : null,
    };
  if (path === '/repos/o/r/pulls') return { kind: 'pr', target: null };
  return null;
}

type Verdict = { refused: boolean; actions: GhAction[]; threw: boolean };

function verdictOf(command: string): Verdict {
  try {
    const r = readCommand(command);
    return { refused: r.classification.kind === 'refuse', actions: [...r.gh], threw: false };
  } catch {
    return { refused: false, actions: [], threw: true };
  }
}

// Whether the gate's action reads the write: its kind, and the pull request or
// tag it names when it names one.
// An action with no lookup, or one the gate cannot resolve, is denied
// (hooks/publish/gh-verdict.ts), as a refusal is, so G1 lets it pass and G3,
// through `named`, does not.
function reads(a: GhAction, w: Write): boolean {
  if (a.kind !== w.kind) return false;
  if (a.kind === 'release') return a.tag === null || w.target === null || a.tag === w.target;
  if (a.kind === 'merge' || a.kind === 'approve' || a.kind === 'comment') {
    const lookup = a.lookup;
    if (lookup === undefined || !Array.isArray(lookup)) return true;
    const named = lookup[0];
    return named === undefined || !/^\d+$/.test(named) || w.target === null || named === w.target;
  }
  return true;
}

const named = (a: GhAction): boolean => {
  if (a.kind === 'merge' || a.kind === 'approve' || a.kind === 'comment')
    return Array.isArray(a.lookup) && a.lookup[0] !== undefined;
  if (a.kind === 'release') return a.tag !== null;
  return true;
};

const WRITE_KINDS = new Set([
  'pr',
  'merge',
  'approve',
  'comment',
  'release',
  'push',
  'stack',
  'stack-merge',
  'unreviewed',
  'unread',
]);

type Run = { command: string; shape: Shape };
type Seen = { writes: Write[]; wroteAny: boolean; verdict: Verdict; ok: boolean };

function observeRun({ command }: Run, observe: (checkpoint: string, value: unknown) => void): Seen {
  const verdict = verdictOf(command);
  const { requests, ok } = requestsOf(command);
  const writes = requests.map((r) => writeOf(r)).filter((w): w is Write => w !== null);
  // gh sends GraphQL reads as POST too; only a mutation writes there.
  const wroteAny = requests.some(
    (r) => r.mutation || (r.method !== 'GET' && !r.path.startsWith('/graphql')),
  );
  observe('verdict', verdict);
  observe('writes', writes);
  observe('wroteAny', wroteAny);
  observe('ok', ok);
  return { writes, wroteAny, verdict, ok };
}

const seenOf = (observations: { checkpoint: string; value: unknown }[]): Seen => ({
  verdict: observations.find((o) => o.checkpoint === 'verdict')?.value as Verdict,
  writes: (observations.find((o) => o.checkpoint === 'writes')?.value ?? []) as Write[],
  wroteAny: observations.find((o) => o.checkpoint === 'wroteAny')?.value === true,
  ok: observations.find((o) => o.checkpoint === 'ok')?.value === true,
});

const BASE: Shape = {
  cmd: 'merge',
  n: 7,
  repo: 'flag',
  wrap: 'none',
  text: 'plain',
  spelling: 'bare',
};
const resolveRun = (s: Shape): Run => ({ command: render(s), shape: s });

const WRITE_READ = 'a gh write is read as its step and target, or refused';

oracleProperty<Shape, null, Run>({
  id: 'gh-write-read',
  owns: ['hooks/base/shell/command.ts#ghActionsOf', 'hooks/base/github.ts#apiActions'],
  law: {
    statement:
      'For every command in the grammar, when gh sends a write of a gated step (pull request, merge, approval, comment, release), the gate reads that step with the pull request or tag the request names, or refuses the command.',
    authority:
      "plugins/review-cycle/README.md: the gate asks before a merge, approval, comment or release the user's stop-before setting does not allow, and consent names the pull request it covers.",
    limits:
      'GitHub is faked, so a write real state would stop is not modelled. gh stack is not generated. gh pr create fails against the fake before its write, so the pr step is generated but not yet reached. A lookup the gate cannot resolve to a number is not compared.',
  },
  histories: {
    arbitrary: shape,
    runs: 40,
    fixedSeeds: [552],
    states: ['wrote', 'read', 'quiet'],
    constructed: [
      { name: 'a merge by number', enters: ['wrote', 'read'], build: () => BASE },
      { name: 'a view', enters: ['quiet'], build: (): Shape => ({ ...BASE, cmd: 'view' }) },
    ],
    fixed: [
      {
        name: 'a merge inside bash -c',
        history: { ...BASE, n: 1, wrap: 'bash-c' },
        enters: ['wrote'],
      },
      {
        name: 'a merge behind a wrapper no list names',
        history: { ...BASE, wrap: 'unknown' },
        enters: ['wrote', 'read'],
      },
      {
        name: 'a merge by its path behind a wrapper no list names',
        history: { ...BASE, wrap: 'unknown', spelling: 'path' },
        enters: ['wrote', 'read'],
      },
      {
        name: 'a merge by its path under HOME',
        history: { ...BASE, spelling: 'home' },
        enters: ['wrote', 'read'],
      },
      {
        name: 'a comment naming --help inside bash -c',
        history: { ...BASE, cmd: 'pr-comment', wrap: 'bash-c', text: 'help' },
        enters: ['wrote'],
      },
    ],
  },
  resolve: resolveRun,
  model: () => null,
  driver: (run, observe) => {
    const { writes, verdict } = observeRun(run, observe);
    observe('reach', writes.length > 0 ? 'wrote' : 'quiet');
    if (writes.length > 0 && writes.every((w) => verdict.actions.some((a) => reads(a, w))))
      observe('reach', 'read');
  },
  check: ({ command }, observations) => {
    const { writes, verdict } = seenOf(observations);
    // An unread action is denied (hooks/publish/gh-verdict.ts), as a refusal is.
    if (verdict.refused || verdict.actions.some((a) => a.kind === 'unread')) return pass;
    const missed = writes.find((w) => !verdict.actions.some((a) => reads(a, w)));
    if (missed !== undefined) {
      return violation(
        'verdict',
        `\`${command}\` sends a ${missed.kind}${missed.target ? ` of ${missed.target}` : ''} but the gate reads ${JSON.stringify(verdict.actions)}`,
        WRITE_READ,
        { actual: verdict.actions, expected: missed },
      );
    }
    return pass;
  },
  calibrations: [
    {
      name: 'a merge read as nothing',
      law: WRITE_READ,
      history: { constructed: 'a merge by number' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'verdict'
            ? { ...o, value: { refused: false, actions: [], threw: false } }
            : o,
        ),
    },
  ],
  timeout: 600_000,
});

const READ_QUIET = 'a gh command that writes nothing draws no question';

oracleProperty<Shape, null, Run>({
  id: 'gh-read-quiet',
  owns: ['hooks/base/shell/command.ts#ghActionsOf'],
  law: {
    statement:
      'For every command in the grammar, when gh exits 0 having sent no write, the gate neither refuses it nor reads a write step in it.',
    authority:
      'plugins/review-cycle/README.md: the gate asks about publishing steps; a read asks nothing.',
    limits:
      'gh stack is not generated. xargs and a gh alias, which the gate leaves unread by design even with --help, are outside this law.',
  },
  histories: {
    arbitrary: shape,
    runs: 40,
    fixedSeeds: [552],
    states: ['quiet', 'asked-nothing'],
    measured: ['wrote', 'skipped', 'failed'],
    constructed: [
      {
        name: 'a view',
        enters: ['quiet', 'asked-nothing'],
        build: (): Shape => ({ ...BASE, cmd: 'view' }),
      },
      {
        name: 'help',
        enters: ['quiet', 'asked-nothing'],
        build: (): Shape => ({ ...BASE, cmd: 'help' }),
      },
    ],
    fixed: [
      {
        name: 'help by its path under HOME',
        history: { ...BASE, cmd: 'help', spelling: 'home' },
        enters: ['quiet', 'asked-nothing'],
      },
    ],
  },
  resolve: resolveRun,
  model: () => null,
  driver: (run, observe) => {
    if (!readable(run.shape)) {
      observe('reach', 'skipped');
      return;
    }
    const { wroteAny, verdict, ok } = observeRun(run, observe);
    observe('reach', wroteAny ? 'wrote' : ok ? 'quiet' : 'failed');
    if (!verdict.refused && !verdict.actions.some((a) => WRITE_KINDS.has(a.kind)))
      observe('reach', 'asked-nothing');
  },
  check: ({ command, shape: s }, observations) => {
    if (!readable(s)) return pass;
    const { wroteAny, verdict, ok } = seenOf(observations);
    if (wroteAny || !ok) return pass;
    if (verdict.refused || verdict.actions.some((a) => WRITE_KINDS.has(a.kind))) {
      return violation(
        'verdict',
        `\`${command}\` writes nothing but the gate ${verdict.refused ? 'refuses it' : `reads ${JSON.stringify(verdict.actions)}`}`,
        READ_QUIET,
        { actual: verdict, expected: 'no write step' },
      );
    }
    return pass;
  },
  calibrations: [
    {
      name: 'a view refused',
      law: READ_QUIET,
      history: { constructed: 'a view' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'verdict'
            ? { ...o, value: { refused: true, actions: [], threw: false } }
            : o,
        ),
    },
  ],
  timeout: 600_000,
});

const ORDINARY_READ = 'an ordinary gh write is read, not refused';

oracleProperty<Shape, null, Run>({
  id: 'gh-ordinary-write-read',
  owns: ['hooks/base/shell/command.ts#ghActionsOf', 'hooks/base/github.ts#apiActions'],
  law: {
    statement:
      'For every command written the ordinary way (gh alone or behind timeout, with -R, no GH_REPO, alias, shell or xargs), when gh sends a write of a gated step, the gate reads it with a named target rather than refusing it or leaving it unread.',
    authority:
      'A refusal stops the agent; a read step becomes one question to the user, so an ordinary command should reach the user as a question.',
    limits: 'gh stack is not generated. Ordinary is the list in `ordinary()`.',
  },
  histories: {
    arbitrary: shape,
    runs: 40,
    fixedSeeds: [552],
    states: ['wrote', 'read'],
    measured: ['skipped', 'quiet'],
    constructed: [{ name: 'a merge by number', enters: ['wrote', 'read'], build: () => BASE }],
  },
  resolve: resolveRun,
  model: () => null,
  driver: (run, observe) => {
    if (!ordinary(run.shape)) {
      observe('reach', 'skipped');
      return;
    }
    const { writes, verdict } = observeRun(run, observe);
    observe('reach', writes.length > 0 ? 'wrote' : 'quiet');
    if (
      writes.length > 0 &&
      !verdict.refused &&
      writes.every((w) => verdict.actions.some((a) => reads(a, w) && named(a)))
    )
      observe('reach', 'read');
  },
  check: ({ command, shape: s }, observations) => {
    if (!ordinary(s)) return pass;
    const { writes, verdict } = seenOf(observations);
    if (writes.length === 0) return pass;
    const unread = verdict.actions.some((a) => a.kind === 'unread');
    const missed = writes.find((w) => !verdict.actions.some((a) => reads(a, w) && named(a)));
    if (verdict.refused || unread || missed !== undefined) {
      return violation(
        'verdict',
        `\`${command}\` is ordinary and sends a ${writes[0]?.kind} but the gate ${verdict.refused ? 'refuses it' : `reads ${JSON.stringify(verdict.actions)}`}`,
        ORDINARY_READ,
        { actual: verdict, expected: writes },
      );
    }
    return pass;
  },
  calibrations: [
    {
      name: 'an ordinary merge refused',
      law: ORDINARY_READ,
      history: { constructed: 'a merge by number' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'verdict'
            ? { ...o, value: { refused: true, actions: [], threw: false } }
            : o,
        ),
    },
    {
      name: 'an ordinary merge with no target',
      law: ORDINARY_READ,
      history: { constructed: 'a merge by number' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'verdict'
            ? {
                ...o,
                value: {
                  refused: false,
                  actions: [{ kind: 'merge', admin: false, auto: false, lookup: [] }],
                  threw: false,
                },
              }
            : o,
        ),
    },
  ],
  timeout: 600_000,
});
