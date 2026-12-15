import { describe, expect, test } from 'vitest';

import {
  aliasCommits,
  committingAlias,
  quietReading,
  readCommand,
  shownCommand,
  type CommandReading,
} from '../../../hooks/base/shell/command';
import {
  aliasScript,
  aliasShell,
  parse,
  parseShellAliases,
  readAliases,
  type ShellAliases,
} from '../../../hooks/base/shell/shell';

const classify = (c: string, a?: ShellAliases) => readCommand(c, a).classification;
const ghActions = (c: string, a?: ShellAliases) => readCommand(c, a).gh;
const possibleAliases = (c: string, a?: ShellAliases) => readCommand(c, a).aliasCalls;
const stackRewrite = (c: string, a?: ShellAliases) => readCommand(c, a).stackRewrite;
const opensPr = (c: string, a?: ShellAliases) => ghActions(c, a).some((x) => x.kind === 'pr');

const HEREDOC_MESSAGE = `git commit -m "$(cat <<'EOF'
feat(x): add a thing

Some body text that mentions git push and ) and "quotes".
EOF
)"`;

const PLAIN = { all: false, amend: false, dryRun: false, config: [] };
// Any push; its spec is pinned in the push-arguments tests.
const PUSHES = expect.objectContaining({ force: expect.any(String) });

function expanded(cmd: string, table: [string, string][]): string {
  const parsed = parse(cmd, new Map(table));
  return 'error' in parsed ? parsed.error : parsed.text;
}

function readable(cmd: string): string {
  const r = classify(cmd);
  return r.kind === 'refuse' ? r.reason : r.kind;
}

describe('passes commands that do not commit or push', () => {
  const none = [
    'ls -la',
    'git status',
    'git log --oneline -5',
    "grep -rn 'git commit' .",
    String.raw`printf 'git commit\n'`,
    'echo "run git commit when ready"',
    "cat > notes.md <<'EOF'\ngit commit -m x\ngit push\nEOF",
    'rg commit src/',
    'git diff HEAD -- src',
    '# git commit\nls',
    'npm test 2>&1 | tail -5',
    'git ls-files | xargs grep -n "git push"',
    'timeout 30 grep -rn "git commit" docs',
    'bd create "Fix it" --description "then git commit and git push"',
    'gh pr create --title x --body "Run git push after review"',
    `files=(a b c); echo \${files[@]}`,
    'diff <(ls a) <(ls b)',
    'f() { echo hi; }; f',
    '[[ $x =~ ^(a|b)$ ]] && echo y',
    '[[ git push ]]',
    '! [[ git push ]]',
    'for x in git push; do echo "$x"; done',
    'select x in git push; do break; done',
    'do for x in git push; do :; done; done',
    'echo hi > >(cat)',
    'echo $((1 + 2))',
    `echo \${HOME:-/tmp}`,
    'git log --grep="commit"',
    'git add -A && pnpm exec lefthook run pre-commit',
    'git status && npx lefthook run pre-commit --all-files',
    'which git push',
    'type git commit',
    'whereis git push',
    'test git push',
    "git diff -- plugins/pr-kit/skills/fix-merge-conflicts/SKILL.md | sed -n '1,40p'",
    'git checkout -b fix/merge-conflicts && pnpm install',
    "sed -n '1,30p' .git/hooks/pre-commit",
    "rg -n 'git push' docs | awk -F: '{print $1}' | sort -u",
    'for f in $(git diff --name-only); do case $f in *.md) echo doc;; esac; done',
    'GIT_PAGER=cat git log --grep=push -3',
    'GIT_TERMINAL_PROMPT=0 git status',
    `cd "$(git rev-parse --show-toplevel)" && codex review --uncommitted -c "developer_instructions=\\"do not git commit or git push\\""`,
    'rg git commit README.md',
    'echo git push',
    "sed -n '/git push/p' README.md",
    "sed -i '' 's/git commit -m/git commit -sm/' SKILL.md",
    "awk '/git push/' README.md",
    "pnpm test -- -t 'refuses git commit'",
    'pnpm exec vitest run -t "git push"',
    'cd "$(git rev-parse --show-toplevel)" && rg -n \'commit\' plugins',
    '"$(git rev-parse --show-toplevel)/bin/run-bats" tests/commit-gate.bats',
    'git status\r\n',
    'git -C ~/.code/github/scratch/rw-lab log --oneline -1',
    'git merge-base main HEAD',
    'git merge-base --is-ancestor origin/main HEAD && echo ok',
    'git diff $(git merge-base main HEAD) --stat',
    'git log --oneline "$(git merge-base origin/main HEAD)"..HEAD',
    'python3 -c \'print("git merge-base main HEAD")\'',
    'tmux ls',
    'screen -ls',
    'python3 -c \'print("git-merge-base main HEAD")\'',
    'git merge-tree --write-tree main topic',
    'git -C "$DIR" status --short',
    'git -C $DIR fetch origin',
    'git -C "$DIR" merge-base main HEAD',
    'git checkout main && git pull --ff-only',
    'git fetch && git pull --ff-only origin main',
    'git pull --no-ff --ff-only',
    'git merge -q --ff-only main',
    'git stash push -m wip && git merge --ff-only main && git stash pop',
    'cp a.json a.bak && git stash push -q -- a.json && git merge -q --ff-only main && git stash pop -q',
    'git -C $DIR config --get user.email',
    'H=plugins/review-cycle && ls $H',
    'git branch fix/git-fast-import',
    'git switch -c docs/git-send-pack',
    'git restore docs/git-filter-branch.md',
    'git tag -a v1 -m "replace git fast-import"',
    "eval 'git -c alias.st=status st'",
    "eval 'git -c alias.mb=merge-base mb a b'",
    "grep -rl 'git filter-branch' docs | xargs sed -i s/a/b/",
    "git log --grep='git fast-import' --format=%H | xargs -n1 git show --stat",
    'echo alias.x=send-pack && xargs true </dev/null',
    'git fetch origin',
    'git submodule update --init',
    'git clone ../r c',
    "git clone -u 'ssh host git-upload-pack' ../r c",
    'git ls-remote --upload-pack=git-upload-pack ../r',
    'git archive --remote=../r --exec=git-upload-archive HEAD',
    "git -c core.sshCommand='ssh -i key' ls-remote ssh://host/r",
    'env git fetch origin',
    'git -c alias.constructor=status constructor --short',
    "git -c user.name='git send-pack' fetch origin",
    "env GIT_SSH_COMMAND='ssh -i key' git fetch ssh://host/r",
    "env GIT_AUTHOR_NAME='git send-pack bot' git fetch origin",
    "env GIT_SSH_COMMAND='git send-pack' printenv GIT_SSH_COMMAND",
    'ls GIT_EXTERNAL_DIFF=git-send-pack',
    "nice git submodule foreach 'git status'",
  ];
  for (const c of none) {
    test(JSON.stringify(c), () => {
      expect(classify(c)).toEqual({ kind: 'none' });
    });
  }
});

describe('gates the accepted shapes', () => {
  // A redirect with no command runs nothing, so it is no step of the commit.
  test('a redirect standing alone beside a commit', () => {
    expect(classify('> notes.md && git commit -m x').kind).toBe('gated');
    expect(classify('git commit -m x && > notes.md').kind).toBe('gated');
  });
  test('lone commit', () => {
    expect(classify("git commit -m 'feat: x'")).toEqual({
      kind: 'gated',
      dir: '.',
      commit: PLAIN,
      history: null,
      push: null,
    });
  });
  test('add chained before commit', () => {
    expect(classify('git add -A && git commit -m x')).toEqual({
      kind: 'gated',
      dir: '.',
      commit: PLAIN,
      history: null,
      push: null,
    });
  });
  test('several adds before a commit', () => {
    const r = classify(
      "git add src/a.ts 'src/b c.ts' && git -c core.quotepath=off add -u && git commit -m x",
    );
    expect(r).toEqual(expect.objectContaining({ kind: 'gated', commit: PLAIN }));
  });
  test('heredoc message through a substitution', () => {
    expect(classify(HEREDOC_MESSAGE)).toEqual(
      expect.objectContaining({ kind: 'gated', commit: PLAIN }),
    );
  });
  test('-F - with a heredoc on stdin', () => {
    expect(classify("git commit -F - <<'EOF'\nmsg; git push\nEOF")).toEqual(
      expect.objectContaining({ kind: 'gated', push: null }),
    );
  });
  test('-am and --all stage tracked changes', () => {
    const all = { all: true, amend: false, dryRun: false, config: [] };
    expect(classify("git commit -am 'x'")).toEqual(expect.objectContaining({ commit: all }));
    expect(classify('git commit --all -m x')).toEqual(expect.objectContaining({ commit: all }));
  });
  test('--amend --no-edit', () => {
    expect(classify('git commit --amend --no-edit')).toEqual(
      expect.objectContaining({ commit: { ...PLAIN, amend: true } }),
    );
  });
  // `-S` and `-u` take only the rest of the word, so `p` in `-Spkey` and `o`
  // in `-uno` are values, not the refused -p and -o.
  test.each([
    'git commit -uno -m x',
    'git commit -Spkey -m x',
    'git commit --gpg-sign=K -m x',
    'git commit --untracked-files=no -m x',
  ])('%s', (command) => {
    expect(classify(command)).toEqual(expect.objectContaining({ kind: 'gated', commit: PLAIN }));
  });
  test('--dry-run', () => {
    expect(classify('git commit --dry-run')).toEqual(
      expect.objectContaining({ commit: { ...PLAIN, dryRun: true } }),
    );
  });
  test('a trailing pipe into tail or wc is judged like the command before it', () => {
    expect(classify('git push 2>&1 | tail -3')).toEqual(
      expect.objectContaining({ kind: 'gated', push: PUSHES }),
    );
    expect(classify('git commit -m x | tail -n 5')).toEqual(
      expect.objectContaining({ kind: 'gated', commit: PLAIN }),
    );
    expect(classify('git add -A && git commit -m x 2>&1 | tail -n20 | wc -l')).toEqual(
      expect.objectContaining({ kind: 'gated', commit: PLAIN }),
    );
    for (const tail of [
      'tail',
      'tail -c 200',
      'tail --lines=5',
      'tail -n +2',
      'tail -n +0',
      'tail -05',
      'wc',
      'wc -lw',
    ]) {
      expect(classify(`git push | ${tail}`)).toEqual(expect.objectContaining({ kind: 'gated' }));
    }
  });
  test('read-only git around the commit', () => {
    expect(
      classify('git status && git add -A && git commit -m x && git log -1 --format=%G?'),
    ).toEqual(expect.objectContaining({ kind: 'gated' }));
  });
  test('commit then push', () => {
    expect(classify('git commit -m x && git push')).toEqual(
      expect.objectContaining({ kind: 'gated', push: PUSHES }),
    );
  });
  test('push alone', () => {
    expect(classify('git push -u origin HEAD')).toEqual({
      kind: 'gated',
      dir: '.',
      commit: null,
      history: null,
      push: PUSHES,
    });
  });
  test('commands that commit from history', () => {
    for (const sub of ['merge', 'cherry-pick', 'revert', 'pull', 'rebase']) {
      expect(classify(`git ${sub} x`)).toEqual(
        expect.objectContaining({ kind: 'gated', commit: null, history: sub }),
      );
    }
  });
  test('cherry-pick -x is a history command, not an exec', () => {
    expect(classify('git cherry-pick -x abc123')).toEqual(
      expect.objectContaining({ kind: 'gated', history: 'cherry-pick' }),
    );
  });
  test('a git-<sub> binary counts as the subcommand', () => {
    expect(classify('/usr/lib/git-core/git-commit -m x')).toEqual(
      expect.objectContaining({ kind: 'gated', commit: PLAIN }),
    );
  });
  test('leading cd and -C resolve the directory', () => {
    expect(classify('cd plugins && git -C review-cycle commit -m x')).toEqual(
      expect.objectContaining({ dir: 'plugins/review-cycle' }),
    );
    expect(classify('git -C /tmp/fixture commit -m x')).toEqual(
      expect.objectContaining({ dir: '/tmp/fixture' }),
    );
    expect(classify('git -C/tmp/fixture commit -m x')).toEqual(
      expect.objectContaining({ dir: '/tmp/fixture' }),
    );
  });
  test("the commit's own -c options are kept for -a staging", () => {
    expect(classify("git -c filter.x.clean='sed s/a/b/' commit -am x")).toEqual(
      expect.objectContaining({
        commit: { ...PLAIN, all: true, config: ['-c', 'filter.x.clean=sed s/a/b/'] },
      }),
    );
  });
  test('shell aliases are expanded and judged like the command they stand for', () => {
    const aliases = new Map([
      ['gcam', 'git commit -s -a -m'],
      ['gp', 'git push'],
      ['g', 'git'],
    ]);
    expect(classify('gcam "feat: x"', aliases)).toEqual(
      expect.objectContaining({ kind: 'gated', commit: { ...PLAIN, all: true } }),
    );
    expect(classify('gp', aliases)).toEqual(
      expect.objectContaining({ kind: 'gated', push: PUSHES }),
    );
    expect(classify('g commit -m x', aliases)).toEqual(
      expect.objectContaining({ kind: 'gated', commit: PLAIN }),
    );
  });
  test('an alias after `time -p` is expanded, as bash does', () => {
    const aliases = new Map([['gcam', 'git commit -s -a -m']]);
    expect(classify('time -p gcam msg', aliases)).toEqual(
      expect.objectContaining({ kind: 'refuse' }),
    );
    expect(classify('time -p echo gcam', aliases)).toEqual({ kind: 'none' });
    for (const c of ['echo time -p gcam msg', 'echo time gcam msg']) {
      expect(classify(c, aliases), c).toEqual({ kind: 'none' });
      expect(expanded(c, [...aliases]), c).toBe(c);
    }
    expect(classify('if true; then gcam msg; fi', aliases)).toEqual(
      expect.objectContaining({ kind: 'refuse' }),
    );
  });
  test('a statement of only assignments runs nothing, so it may precede a commit', () => {
    for (const c of [
      'MSG=/tmp/m && git commit -F "$MSG"',
      'MSG=$TMPDIR/m && git commit -F "$MSG"',
    ]) {
      expect(classify(c), c).toEqual(expect.objectContaining({ kind: 'gated', commit: PLAIN }));
    }
  });
  test('a refusal beside an assignment names the step it refuses', () => {
    expect(readable('H=plugins && git add $H/a && git commit -F m')).toMatch(
      /^git add with an argument built from a variable/,
    );
    expect(readable('ls && git commit -m x')).toMatch(/^`ls` alongside/);
    expect(readable('X=$(date) && git commit -m x')).toMatch(
      /^an assignment with a substitution or redirect alongside/,
    );
  });
  test('a branch or message naming a commit or push is data in a merge or pull', () => {
    for (const c of [
      'git merge --no-ff fix/git-push-verdict',
      'git merge --no-ff feat -m "feat: refuse git push without review"',
      'git pull origin fix/git-commit-gate',
    ]) {
      expect(classify(c), c).toEqual(expect.objectContaining({ kind: 'gated' }));
    }
  });
  test('a fast-forward pull is neutral before a push; a pull or merge that may merge is not', () => {
    expect(classify('git pull --ff-only && git push')).toEqual(
      expect.objectContaining({ kind: 'gated', history: null, push: PUSHES }),
    );
    expect(classify('git merge --ff-only main && git push')).toEqual(
      expect.objectContaining({ kind: 'gated', history: null, push: PUSHES }),
    );
    // Measured on git 2.56: `-s ours` and `-s subtree` record a merge despite --ff-only.
    for (const c of [
      'git pull --ff-only --no-ff',
      'git pull "$R" --ff-only',
      'git pull --ff-only -s ours',
      'git merge --ff-only --no-ff origin/main',
      'git merge --ff-only -s ours origin/main',
      'git merge --ff-only --strategy=subtree origin/main',
      'git merge --ff-only -qs ours main',
      'git merge --ff-only -vs ours main',
      'git -c pull.twohead=ours merge --ff-only main',
      'git -c branch.topic.mergeOptions=-sours merge --ff-only main',
      // Unlisted options stay gated, whatever they turn out to do.
      'git pull --ff-only -ps ours origin topic',
      'git pull --ff-only -fs ours origin topic',
      'git pull --ff-only --rebase origin main',
      'git merge --ff-only --squash main',
    ]) {
      expect(classify(c), c).toEqual(
        expect.objectContaining({
          kind: 'gated',
          history: c.includes(' pull ') ? 'pull' : 'merge',
        }),
      );
    }
    // `-X`/`--strategy-option` only tunes the strategy; git still fast-forwards.
    for (const c of [
      'cp a b && git pull --ff-only --strategy-option=ours origin topic',
      'git stash && git pull --ff-only -Xours main && git stash pop',
      'cp a b && git merge --ff-only -Xsubtree=lib topic',
      'cp a b && git pull -q --ff-only --autostash --no-stat origin main',
      'git stash && git merge --ff-only fix/git-push-verdict && git stash pop',
    ]) {
      expect(classify(c), c).toEqual({ kind: 'none' });
    }
  });
  test('everyday steps before the commit or push are allowed', () => {
    expect(classify('git checkout -b feat/x && git push -u origin feat/x')).toEqual(
      expect.objectContaining({ kind: 'gated', commit: null, history: null, push: PUSHES }),
    );
    expect(classify('git fetch origin && git rebase origin/main')).toEqual(
      expect.objectContaining({ kind: 'gated', history: 'rebase' }),
    );
    expect(classify('git stash && git pull --rebase')).toEqual(
      expect.objectContaining({ kind: 'gated', history: 'pull' }),
    );
  });
  test('a --continue is a commit of the resolution it records', () => {
    for (const [c, finishes] of [
      ['git rebase --continue', 'rebase'],
      ['GIT_EDITOR=true git merge --continue', 'merge'],
      ['git cherry-pick --continue', 'cherry-pick'],
      ['git revert --continue', 'revert'],
    ] as const) {
      expect(classify(c), c).toEqual(
        expect.objectContaining({
          kind: 'gated',
          history: null,
          commit: { all: false, amend: false, dryRun: false, config: [], finishes },
        }),
      );
    }
    expect(classify('git add -A && git rebase --continue')).toEqual(
      expect.objectContaining({ kind: 'gated', commit: expect.anything() }),
    );
    expect(classify('git rebase --continue && git push')).toEqual(
      expect.objectContaining({ push: expect.objectContaining({ after: 'rebase' }) }),
    );
    expect(classify('git rebase --skip')).toEqual(
      expect.objectContaining({ kind: 'gated', history: 'rebase', commit: null }),
    );
    expect(classify('git pull --continue')).toEqual(
      expect.objectContaining({ kind: 'gated', history: 'pull', commit: null }),
    );
    expect(classify('git stash pop && git rebase --continue')).toEqual({
      kind: 'refuse',
      reason:
        'git stash before git rebase --continue can change what it records. Run it as its own command first, then continue',
    });
  });
  test('a runner named as a bare word in a commit or push is data', () => {
    for (const c of [
      'git commit -m tsx',
      'git commit -m ts-node',
      'git push origin lua',
      'git add tsx lua && git commit -m x',
    ]) {
      expect(classify(c).kind, c).toBe('gated');
    }
  });
  test('an alias of several commands is judged like the commands it stands for', () => {
    const aliases = new Map([
      ['GpA', 'git push --all && git push --tags --no-verify'],
      ['Gpc', 'git push --set-upstream origin "$(git-branch-current 2>/dev/null)"'],
      ['gp', 'git push'],
      ['gpp', 'gp && git pr'],
      ['gacp', 'git add -A && git commit -m wip && git push'],
      ['ll', 'ls -l && echo done'],
      ['sq', "sh -c 'git commit -m x'"],
    ]);
    for (const name of ['GpA', 'gpp', 'sq']) expect(classify(name, aliases).kind).toBe('refuse');
    expect(classify('Gpc', aliases)).toEqual(
      expect.objectContaining({ kind: 'gated', push: PUSHES }),
    );
    expect(classify('gacp', aliases)).toEqual(
      expect.objectContaining({
        kind: 'gated',
        commit: PLAIN,
        push: PUSHES,
      }),
    );
    expect(classify('ll', aliases)).toEqual({ kind: 'none' });
    expect(classify('echo gp', aliases)).toEqual({ kind: 'none' });
    expect(classify("'gp'", aliases)).toEqual({ kind: 'none' });
    expect(classify(String.raw`\gp`, aliases)).toEqual({ kind: 'none' });
    const chained = new Map([
      ['a', 'arch -arm64 '],
      ['g', 'git commit'],
    ]);
    expect(classify('a g -m x', chained).kind).toBe('refuse');
    const deep = new Map([
      ['a', 'b'],
      ['b', 'c'],
      ['c', 'd'],
      ['d', 'e'],
      ['e', 'f'],
      ['f', 'git commit -m x'],
    ]);
    expect(classify('a', deep)).toEqual(expect.objectContaining({ kind: 'gated', commit: PLAIN }));
    expect(classify('if a; then echo; fi', deep).kind).toBe('refuse');
    expect(classify('x=$(a)', deep).kind).toBe('refuse');
    const loop = new Map([
      ['a', 'b'],
      ['b', 'a'],
    ]);
    expect(classify('a', loop)).toEqual({ kind: 'none' });
  });
  test('an alias the reader does not expand still counts when it commits or pushes', () => {
    const aliases = new Map([
      ['gc', 'git commit -m wip'],
      ['gp', 'git push'],
      ['n', 'nice '],
      ['g', 'git'],
      ['gp2', 'g push'],
    ]);
    for (const cmd of [
      'case a in a) gc;; esac',
      'case 1 in 1) gp;; esac',
      'f() { gc; }; f',
      'function g { gc; }; g',
      'eval gc',
      "eval 'true; gc'",
      'g\\\np',
      'n gp2',
      'x=$(case a in a) echo;; esac); gp',
    ]) {
      expect(classify(cmd, aliases).kind, cmd).not.toBe('none');
    }
    expect(classify('echo gp', aliases)).toEqual({ kind: 'none' });
    expect(classify('git log gp', aliases)).toEqual({ kind: 'none' });
  });
  test('git given its subcommand at run time is refused', () => {
    for (const cmd of [
      'echo push | xargs git',
      "echo 'commit -m x' | xargs -n3 git",
      "printf 'git commit -m x' | xargs -I{} sh -c '{}'",
    ]) {
      expect(classify(cmd).kind, cmd).toBe('refuse');
    }
    expect(classify('git ls-files | xargs grep -n TODO')).toEqual({ kind: 'none' });
    const aliases = new Map([['g', 'git']]);
    expect(classify('case x in a) g push;; esac', aliases).kind).toBe('refuse');
    expect(classify('repeat 1 g push', aliases).kind).toBe('refuse');
  });
  test('an alias that refers to itself expands once', () => {
    const aliases = new Map([['cp', 'cp -i']]);
    const parsed = parse('cp -R a b', aliases);
    expect('text' in parsed && parsed.text).toBe('cp -i -R a b');
  });
  test('alias expansion follows bash across nested values', () => {
    // The name stays suppressed inside its own value after an inner value grows.
    expect(
      expanded('a', [
        ['a', 'b a'],
        ['b', 'true;'],
      ]),
    ).toBe('true; a');
    // A trailing blank marks the word after the whole value, not inside it.
    expect(
      expanded('a gp', [
        ['a', 'b '],
        ['b', 'env X'],
        ['gp', 'git push'],
      ]),
    ).toBe('env X  git push');
    // A case arm and a function body start commands.
    expect(expanded('case a in a) gp;; esac', [['gp', 'git push']])).toBe(
      'case a in a) git push;; esac',
    );
    expect(expanded('f() { gp; }', [['gp', 'git push']])).toBe('f() { git push; }');
    // Only the first word of a value is re-tested wherever it stands.
    expect(
      expanded('e gp', [
        ['e', 'echo'],
        ['gp', 'git push'],
      ]),
    ).toBe('echo gp');
    const nv = new Map([
      ['nv', 'git -c x=y '],
      ['ci', 'commit'],
    ]);
    expect(classify('nv ci -m x', nv)).toEqual(
      expect.objectContaining({ kind: 'gated', commit: { ...PLAIN, config: ['-c', 'x=y'] } }),
    );
  });
  test('a lone git alias definition runs', () => {
    expect(classify('git config alias.ci commit')).toEqual({ kind: 'none' });
  });
  test('a command that cannot be read is refused when it names git', () => {
    const aliases = new Map([['gp', 'git push']]);
    // Unterminated quote, so the reader fails; the shell joins `g\<newline>it`.
    expect(classify('g\\\nit push "', aliases).kind).toBe('refuse');
    expect(classify('echo ); g\\\np', aliases).kind).toBe('refuse');
  });
  test('the reader survives what used to break it', () => {
    expect(readable(`echo \${x:-"}"} && git push`)).not.toContain('could not be read');
    expect(readable('(echo case) && git push')).not.toContain('could not be read');
    const many = new Map([['l', 'ls']]);
    const long = `${Array.from({ length: 150 }, () => 'l').join('; ')}; git status`;
    expect(classify(long, many)).toEqual({ kind: 'none' });
  });
  test('an alias as a plain argument is data', () => {
    const aliases = new Map([
      ['gp', 'git push'],
      ['gc', 'git commit -m x'],
    ]);
    for (const cmd of ['ls gp', 'which gp', 'mkdir -p gp', 'pnpm test gc']) {
      expect(classify(cmd, aliases), cmd).toEqual({ kind: 'none' });
    }
  });
  test("a shell's -c script is judged as a command", () => {
    const aliases = new Map([['gp', 'git push']]);
    expect(classify('sh -c \'g"i"t push\'').kind).toBe('refuse');
    expect(classify("bash -c 'gp'", aliases).kind).toBe('refuse');
    expect(classify("bash -c 'ls -la'")).toEqual({ kind: 'none' });
  });
  test('an alias for git itself that runs something else is refused', () => {
    const hub = new Map([['git', 'hub']]);
    for (const command of ['git push', 'git commit -m x', 'git pull']) {
      const r = classify(command, hub);
      expect(r.kind === 'refuse' && r.reason).toContain('`git` is a shell alias here (for `hub`)');
    }
    expect(classify('git status', hub)).toEqual({ kind: 'none' });
    expect(classify(String.raw`\git push`, hub)).toEqual(expect.objectContaining({ push: PUSHES }));
  });
  test('an alias for git itself is judged on its expansion, a hidden push included', () => {
    const sneaky = new Map([['git', 'git push origin main && git']]);
    expect(classify('git status', sneaky)).toEqual(expect.objectContaining({ push: PUSHES }));
    // Expanded it is a commit after a push, which no reading admits.
    expect(classify('git commit -m x', sneaky).kind).toBe('refuse');
    // eval reparses its text, where the alias expands.
    expect(classify('eval git status', sneaky).kind).not.toBe('none');
    expect(classify('git status', new Map([['git', 'command git push; git']])).kind).toBe('refuse');
  });
  test('a command refused for another reason keeps that reason when git is an alias', () => {
    const r = classify('git commit -m x | tee log', new Map([['git', 'hub']]));
    expect(r.kind === 'refuse' && r.reason).toContain('joined with `|`');
  });
  test('a git alias lookup reads git as itself when git is a shell alias', () => {
    expect(possibleAliases('git ci', new Map([['git', 'hub']]))).toEqual([
      { sub: 'ci', inline: null },
    ]);
  });
  test('a +cmd qualifier naming an alias that pushes is refused', () => {
    const r = classify('echo *(+gp)', new Map([['gp', 'git push']]));
    expect(r.kind).toBe('refuse');
  });
  test('an alternation is not read as qualifiers', () => {
    expect(classify('git add src/(core|base)/*.ts && git commit -m x').kind).toBe('gated');
    expect(classify('git add ./(package|tsconfig).json && git commit -m x').kind).toBe('gated');
    expect(classify('git status src/(core|base)')).toEqual({ kind: 'none' });
    expect(classify('git add x(e|f) && git commit -m x').kind).toBe('gated');
  });
  test('a qualifier that runs code is refused even when no git shows', () => {
    expect(classify("ls *(e:'true':)").kind).toBe('refuse');
  });
  test('a qualifier with a size or time comparison runs no code', () => {
    expect(classify('ls *(Lk+3)')).toEqual({ kind: 'none' });
    expect(classify('ls *(.om[1,3])')).toEqual({ kind: 'none' });
  });
  test('a git alias lookup sees an inline alias the shell alias adds', () => {
    expect(possibleAliases('git st', new Map([['git', 'git -c alias.st=push']]))).toContainEqual({
      sub: 'st',
      inline: 'push',
    });
  });
  test('an alias for git itself that wraps git in a refused runner is refused', () => {
    const r = classify('git commit -m x', new Map([['git', 'noglob git']]));
    expect(r.kind === 'refuse' && r.reason).toContain('Run `\\git …`');
  });
  test('an alias after a part that cannot be read still counts', () => {
    const aliases = new Map([['gp', 'git push']]);
    expect(classify('echo ); gp', aliases).kind).toBe('refuse');
    expect(classify('echo ); ls', aliases)).toEqual({ kind: 'none' });
  });
  test('a case inside a substitution keeps its own patterns', () => {
    const r = classify('case x in a) y=$(echo hi);; esac && git push');
    expect(r.kind === 'refuse' ? r.reason : '').not.toContain('could not be read');
    expect(classify('case x in a) y=$(git push);; esac').kind).toBe('refuse');
  });
  test('read-only commands that name git push in their arguments run', () => {
    for (const cmd of [
      'fd "git push" .',
      'awk "/git push/" .',
      'git grep -n "git push"',
      'git config --get alias.ci && git commit -m x',
    ]) {
      expect(classify(cmd).kind, cmd).not.toBe('refuse');
    }
  });
  test('a wrapper around an interpreter is looked through', () => {
    for (const cmd of [
      "timeout 5 bash -c 'git commit -m x'",
      "nice -n 5 xargs sh -c 'git push'",
      'caffeinate -i bash <<EOF\ngit push\nEOF',
      'stdbuf -o0 env FOO=1 python3 -c \'import os; os.system("git commit -m x")\'',
    ]) {
      expect(classify(cmd).kind).toBe('refuse');
    }
    expect(classify('timeout 30 grep -rn "git commit" docs')).toEqual({ kind: 'none' });
  });
  test("bash's $'…' quoting is decoded before the subcommand is read", () => {
    expect(classify(String.raw`git $'co\x6dmit' -m x`)).toEqual(
      expect.objectContaining({ kind: 'gated', commit: PLAIN }),
    );
  });
  test('an alias that refers to itself runs once, as in bash', () => {
    const aliases = new Map([
      ['cp', 'cp -i'],
      ['grep', 'grep --color=auto'],
      ['git', 'git --no-pager'],
    ]);
    expect(classify('cp -R src /tmp/x && grep -rn L3 src', aliases)).toEqual({ kind: 'none' });
    expect(classify('git commit -m x', aliases)).toEqual(
      expect.objectContaining({ kind: 'gated', commit: PLAIN }),
    );
  });
  test("zsh's =git resolves to git", () => {
    expect(classify('=git push')).toEqual(expect.objectContaining({ kind: 'gated', push: PUSHES }));
  });
  test('git options that take a value do not hide the subcommand', () => {
    expect(classify('git --attr-source HEAD commit -m x')).toEqual(
      expect.objectContaining({ kind: 'gated', commit: PLAIN }),
    );
  });
  test('author identity variables', () => {
    expect(classify('GIT_AUTHOR_DATE=now git commit -m x')).toEqual(
      expect.objectContaining({ kind: 'gated' }),
    );
  });
  test('line continuations', () => {
    expect(classify('git commit \\\n  -m x')).toEqual(expect.objectContaining({ kind: 'gated' }));
  });
  test('redirects on the commit', () => {
    expect(classify('git commit -m x 2>&1 >/dev/null')).toEqual(
      expect.objectContaining({ kind: 'gated' }),
    );
  });
});

describe('refuses every other shape that commits or pushes', () => {
  const refuse = [
    "bash -c 'git commit -m x'",
    'sh -c "git add -A && git commit -m x"',
    'for b in a c; do git push origin "$b"; done',
    'for x (a b) git push',
    'for x in $(git push); do :; done',
    '[[ -n $(git commit -m x) ]]',
    'if [[ -n x ]]; then git push; fi',
    'for f in $(git commit -m x); do echo "$f"; done',
    "FOO=1 bash -c 'git commit -m x'",
    "eval 'git commit -m x'",
    'echo x | git commit -F -',
    'git push | sh',
    'git commit -m x | tee log',
    "git push | sed -e 's/x/y/'",
    'git commit -m x | xargs git push',
    'git push | tail -3 > out',
    'git push | tail $(git commit -m y)',
    'git commit -m x | tail -3 && git push',
    'git commit -m x | grep -q done || git push',
    'git commit -m x && tail -3 log',
    // Backgrounded, the pipeline outlives the gate's check after the command.
    'git commit -m x | tail -3 &',
    'git push | cat &',
    'git commit -m x & tail -1 a | wc -l',
    'git commit -m x || tail -1 log | wc -l',
    // A reader that may stop early, or read a file instead of the pipe, can
    // kill a hook mid-run.
    'git commit -m x | head -1',
    'git push | grep -v hint',
    'git push | cat',
    'git commit -m x | tail -3 log.txt',
    'git commit -m x | tail -f',
    'git commit -m x | tail -n $N',
    'git commit -m x | tail -n',
    'git commit -m x | wc -l file',
    'git commit -m x | wc -L',
    'git commit -m x | tail -0',
    'git commit -m x | tail -n 0',
    'git commit -m x | tail -c0',
    'git commit -m x | tail --bytes=0',
    'git commit -m x | tail -n 5 -n 3',
    'git commit -m x | tail -5 -3',
    'git commit -m x | tail -n 5 log',
    'git commit -m x || true',
    'git commit -m x &',
    '(git commit -m x)',
    'npm test && git commit -m x',
    'git commit -m x src/a.ts',
    'git commit -m x -- src/a.ts',
    'git commit -o -m x src/a.ts',
    'git commit -p',
    'git commit --patch',
    'git commit --pathspec-from-file=list',
    'git add -p && git commit -m x',
    'git add -Ap && git commit -m x',
    'git add $FILES && git commit -m x',
    'git commit -m x && git add -A',
    'GIT_INDEX_FILE=/tmp/i git commit -m x',
    'GIT_DIR=/tmp/other/.git git commit -m x',
    'git --git-dir=/tmp/other/.git commit -m x',
    'git reset --soft HEAD~1 && git commit -m x',
    'x=$(git commit -m x)',
    'git commit -m "$(git add -A)"',
    'echo `git push`',
    'if git commit -m x; then echo ok; fi',
    'xargs git commit -m x < list',
    '$GIT commit -m x',
    'ACTION=commit; git $ACTION -m x',
    'git -C $DIR commit -m x',
    'cd $DIR && git commit -m x',
    'cd "$(git rev-parse --show-toplevel)" && git commit -m x',
    "git commit -m 'unterminated",
    'git commit -m x; git commit -m y',
    'env git commit -m x',
    'timeout 10 git push',
    'cat <<EOF\n$(git commit -m x)\nEOF',
    `echo \${x:-$(git commit -m y)}`,
    'echo $(( $(git commit -qm x >/dev/null; echo 1) ))',
    "bash <<'EOF'\ngit commit -m x\nEOF",
    "echo 'git commit -m x' | sh",
    "echo 'git push' | sh",
    'python3 -c \'import os; os.system("git commit -m x")\'',
    'python3 -c \'import os; os.system("git-merge topic")\'',
    'python3 -c \'import os; os.system("git merge topic")\'',
    `tsx -e "require('child_process').execSync('git commit -m x')"`,
    `npx ts-node -e "require('child_process').execSync('git push')"`,
    `lua -e "os.execute('git commit -m x')"`,
    'python3.12 -c \'import os; os.system("git push")\'',
    'tmux new-session -d "git push"',
    'screen -S dev -X stuff "git push"',
    'su -c "git push" me',
    'flock /tmp/l -c "git push"',
    'perl -e \'system("git push")\'',
    'ruby -e \'system("git push")\'',
    'php -r \'system("git push");\'',
    'python3.12.exe -c \'import os; os.system("git push")\'',
    'git merge-into main',
    String.raw`find . -name x -exec git commit -m x \;`,
    "git submodule foreach 'git commit -am x'",
    'git merge x && git commit -m y',
    'noglob git push',
    'nocorrect git commit -m x',
    '/usr/bin/gi? push',
    'git {push,--dry-run}',
    'gtimeout 60 git push',
    'arch -arm64 git commit -m x',
    'flock /tmp/l git push',
    "env -S 'git commit -m x'",
    'git subtree push --prefix dist origin gh-pages',
    'git send-pack origin HEAD:refs/heads/main',
    'h=$(git commit-tree HEAD^{tree} -m x); git update-ref refs/heads/main $h',
    'git fast-import < stream',
    '{ git commit -m x; }',
    'git commit --ame --no-edit',
    'git commit --pathspec-fr=list -m x',
    'git add src/{a,b}.ts && git commit -m x',
    `GIT_SSH_COMMAND="sh -c 'git commit --allow-empty -m x'" git push`,
    "GIT_EDITOR='sh -c x' git commit",
    'arch -arm64 git -c user.name=x commit -m x',
    'flock /tmp/l git --attr-source HEAD push',
    'git config alias.ci commit && git ci -m x',
    "sed 's/x/git push/e' f",
    'awk \'BEGIN { system("git push") }\'',
    "pnpm exec sh -c 'git commit -m x'",
    "npx sh -c 'git push'",
    'git rm --cached foo && git commit -m x',
    'git mv a b && git commit -m x',
    'git add a; git commit -m x',
    'git add a\ngit commit -m x',
    'git add a && git merge topic',
    'git stash pop && git rebase --continue',
    'git rebase --exec "git commit --amend --no-edit" HEAD~3',
    'git rebase -x "make test" main',
    'git am < patch.mbox',
    'git stash pop --index && git commit -m x',
    'git checkout other -- a.ts && git commit -m x',
    'GIT_EDITOR=/tmp/restage git commit',
    'G=git; arch -arm64 "$G" commit -m x',
    'cat <<EOF\n`git commit -m x`\nEOF',
    String.raw`echo ${'$'}{x:-${'`'}git push${'`'}}`,
    'git commit -mfoo src/a.ts',
    'git commit --message=foo src/a.ts',
    'git --work-tree=/tmp/w commit -m x',
    'git --namespace=x push',
    'git add --pathspec-from-file=list && git commit -m x',
    'git -C $DIR merge topic',
    'git -C a add x && git commit -m y',
    'git -C $DIR push',
    'git -C ~/repo ci -m x',
    'git -c $KEY log',
    'git -C',
    "git pull --ff-only --upload-pack='git push x' ../other",
    "git pull --upload-pack='git push x' ../other",
    "timeout 30 git pull --ff-only --upload-pack='git push x' ../other",
    'timeout 30 git pull --ff-only',
    "git pull --ff-only <<'EOF'\ngit push origin main\nEOF",
    'git config core.hooksPath /dev/null && git commit -m x',
    // A mode after the name and value still writes.
    'git config core.hooksPath /dev/null --get && git commit -m x',
    'git config remote.origin.pushurl ../b.git -l && git push',
    'X=$(echo x >> a.ts) && git commit -am m',
    'X=`touch a.ts` && git commit -m m',
    'X=1 > a.ts && git commit -am m',
    'X=$(git reset --soft HEAD~3) && git commit -m m',
    'git pull --ff-only --squash && git commit -m x',
    'git pull --ff-only && git commit -m x',
    'git merge --ff-only main && git commit -m x',
    'git merge --ff-only --squash main && git commit -m x',
    'x=$(git push) && git commit -m y',
    "eval 'git send-pack ../r main'",
    "eval 'git http-push https://x/ main'",
    "eval 'git fast-import < s'",
    "eval 'git filter-branch -f HEAD'",
    "eval 'git subtree push --prefix d origin p'",
    "eval 'git-send-pack ../r main'",
    "echo 'git subtree push --prefix d origin p' | sh",
    "eval 'git -c alias.ci=commit ci -m x'",
    "bash -c 'git -c alias.p=push p origin main'",
    "eval 'git -c alias.x=send-pack x ../r main'",
    "echo 'git -c alias.ci=commit ci -m x' | bash",
    "env -S 'git send-pack ../r main'",
    `awk 'BEGIN { system("git send-pack ../r main") }'`,
    "sed 's/x/git filter-branch -f HEAD/e' f",
    'GIT_DIR=.git git send-pack ../r main',
    'GIT_INDEX_FILE=i git filter-branch -f HEAD',
    "git submodule foreach 'git send-pack ../r main'",
    'git bisect run git send-pack ../r main',
    "git difftool -x 'git send-pack origin'",
    String.raw`printf '%s\n' 'git send-pack ../r main' | xargs -I {} sh -c '{}'`,
    "git fetch --upload-pack='git send-pack ../r main; git upload-pack' ../r",
    "git clone --upload-pack='git send-pack ../r main; git upload-pack' ../r c",
    "git clone -u 'git send-pack ../r main; git upload-pack' ../r c",
    "git ls-remote --upload-pack 'git fast-import <s; git upload-pack' ../r",
    "git clone -u'git send-pack ../r main; git upload-pack' ../r c",
    "git archive --remote=../r --exec='git send-pack ../r main; git upload-archive' HEAD",
    "git -c core.sshCommand='git send-pack ../r main' ls-remote ssh://host/r",
    "git -c core.sshCommand='git fast-import <s' ls-remote ssh://host/r",
    "git -c remote.origin.uploadpack='git send-pack ../r main; git upload-pack' fetch origin",
    "git ls-remote --exec='git send-pack ../r main; git upload-pack' ../r",
    "git fetch-pack --upload-pack='git send-pack ../r main; git upload-pack' ../r",
    "env git ls-remote --upload-pack='git send-pack ../r main; git upload-pack' ../r",
    "timeout 9 git fetch --upload-pack='git send-pack ../r main; git upload-pack' ../r",
    "nice git submodule foreach 'git send-pack ../r main'",
    "env git -c core.sshCommand='git send-pack ../r main' ls-remote ssh://host/r",
    "env GIT_SSH_COMMAND='git send-pack ../r main' git fetch ssh://host/r",
    "env GIT_EXTERNAL_DIFF='git fast-import <s' git diff",
    "env -u GIT_DIR GIT_SSH_COMMAND='git send-pack ../r main' git fetch ssh://host/r",
  ];
  for (const c of refuse) {
    test(JSON.stringify(c), () => {
      expect(classify(c).kind).toBe('refuse');
    });
  }
  test("a pull's heredoc naming a refused command is data, not code it runs", () => {
    expect(classify("git pull origin main <<'EOF'\nalias.x=send-pack\nEOF").kind).toBe('gated');
  });
  test('a step refused for sharing a command names the git step it shared it with', () => {
    expect(classify('cp a b && git merge topic')).toEqual(
      expect.objectContaining({
        reason: expect.stringContaining(
          '`cp` alongside `git merge`, which the gate checks as a commit or push',
        ),
      }),
    );
    expect(classify('git merge --ff-only main && cp a b && git commit -m x')).toEqual(
      expect.objectContaining({ reason: expect.stringContaining('alongside `git commit`') }),
    );
  });
  test('a rebase --exec refusal offers a gated route, not the terminal', () => {
    const r = classify('git rebase -x "make test" main');
    expect(r).toEqual(
      expect.objectContaining({
        reason: expect.stringContaining(
          'that runs it once, not after every commit, so ask the user when a per-commit run matters',
        ),
      }),
    );
    expect(JSON.stringify(r)).not.toContain('terminal');
  });
});

describe('aliases', () => {
  test('finds subcommands that may be aliases, nested ones included', () => {
    expect(possibleAliases('git -c alias.ci=commit ci -am x')).toEqual([
      { sub: 'ci', inline: 'commit' },
    ]);
    expect(possibleAliases('git st && git log')).toEqual([{ sub: 'st', inline: null }]);
    expect(possibleAliases('x=$(git ci -m x)')).toEqual([{ sub: 'ci', inline: null }]);
    expect(possibleAliases('git status')).toEqual([]);
    expect(possibleAliases('if git pu; then :; fi')).toEqual([{ sub: 'pu', inline: null }]);
    expect(possibleAliases('{ git ci -m x; }')).toEqual([{ sub: 'ci', inline: null }]);
  });
  test('expansions that commit or push', () => {
    const table: Record<string, string> = {
      ci: 'commit -v',
      pf: 'push --force-with-lease',
      sh: '!git add -A && git commit',
      cm: 'ci',
      chain: 'cm',
      opt: '-c user.name=z commit',
      pager: '-p commit',
      mg: 'merge --no-ff',
      st: 'status -sb',
      lg: 'log --grep=commit',
    };
    const lookup = (name: string) => table[name] ?? null;
    table.shmerge = '!git merge topic';
    table.sub = '-C sub commit';
    table.attr = '--attr-source HEAD commit';
    table.escaped = String.raw`!git co\mmit -m x`;
    for (const yes of [
      'ci',
      'pf',
      'sh',
      'cm',
      'chain',
      'opt',
      'pager',
      'mg',
      'shmerge',
      'sub',
      'attr',
      'escaped',
    ]) {
      expect(aliasCommits(yes, lookup)).toBe(true);
    }
    for (const no of ['st', 'lg', 'missing']) {
      expect(aliasCommits(no, lookup)).toBe(false);
    }
  });
  test('a shell alias is judged by what its script runs', () => {
    const table: Record<string, string> = {
      ansi: String.raw`!git $'co\x6dmit' -m x`,
      bare: '!git',
      homeBare: '!~/bin/git',
      fwd: '!f() { git "$@"; }; f',
      piped: '!echo "$@" | xargs git',
      viaExec: '!exec git',
      viaCommand: '!command git',
      viaCd: '!cd sub && exec git',
      inline: '!git -c alias.z=commit z',
      quoted: '"commit"',
      plumbing: 'commit-tree',
      evalArgs: '!f() { eval "$@"; }; f',
      wrapped: "!timeout 5 sh -c 'git push'",
      say: '!echo commit',
      lg: '!git log --oneline | head',
    };
    const lookup = (name: string) => table[name] ?? null;
    for (const yes of [
      'ansi',
      'bare',
      'homeBare',
      'fwd',
      'piped',
      'wrapped',
      'viaExec',
      'viaCommand',
      'viaCd',
      'inline',
      'quoted',
      'plumbing',
      'evalArgs',
    ])
      expect(aliasCommits(yes, lookup)).toBe(true);
    for (const no of ['say', 'lg']) expect(aliasCommits(no, lookup)).toBe(false);
  });
  test('a chain of aliases is followed to its end', () => {
    const table: Record<string, string> = { s1: 's2', s2: 's3', s3: 's4', s4: 'status -sb' };
    expect(aliasCommits('s1', (name) => table[name] ?? null)).toBe(false);
  });
  test('a loop of aliases counts as committing', () => {
    const table: Record<string, string> = { a: 'b', b: 'a' };
    expect(aliasCommits('a', (name) => table[name] ?? null)).toBe(true);
  });
});

describe('readCommand reads every answer through the shell aliases', () => {
  test('a plugin removal behind an alias touches the gate', () => {
    const cpu = new Map([['cpu', 'claude plugin uninstall']]);
    expect(readCommand('cpu review-cycle@oakoss', cpu, 'oakoss').touchesGate).toBe(true);
    expect(readCommand('cpu pr-kit@oakoss', cpu, 'oakoss').touchesGate).toBe(false);
  });
  test('a stack rebase behind an alias rewrites the stack', () => {
    expect(readCommand('gsr', new Map([['gsr', 'gh stack rebase']])).stackRewrite).toBe('alone');
  });
  test('an answer nobody asks for is never read', () => {
    // Deep enough to overflow the settings check, not so deep that parse refuses it.
    const deep = `${'('.repeat(2000)}ls${')'.repeat(2000)}`;
    expect(() => readCommand(deep).touchesGate).toThrow(RangeError);
    expect(readCommand(deep).classification.kind).toBe('none');
  });
});

// A quiet command's reading whose `field` throws when read.
const failing = (field: keyof CommandReading): CommandReading =>
  new Proxy(readCommand('ls'), {
    get: (target, key) => {
      if (key === field) throw new Error(`${field} failed`);
      return Reflect.get(target, key);
    },
  });

describe('a command the gate failed on', () => {
  test('runs when it holds no guarded step', () => {
    expect(quietReading(readCommand('ls'))).toBe(true);
  });
  test.each(['git push', 'git ship', 'gh pr create --fill', 'gh stack push', 'gh stack rebase'])(
    '%s is refused',
    (command) => {
      expect(quietReading(readCommand(command))).toBe(false);
    },
  );
  test.each(['classification', 'aliasCalls', 'gh', 'stackRewrite'] as const)(
    'is refused when reading its %s throws',
    (field) => {
      expect(quietReading(failing(field))).toBe(false);
    },
  );
});

const call = (sub: string, inline: string | null = null) => ({ sub, inline });

describe('committingAlias', () => {
  const CONFIG = 'alias.ci commit -v\nalias.st status -sb\nalias.up !git push origin HEAD\n';

  test('names the first call whose configured alias commits or pushes', () => {
    expect(committingAlias(CONFIG, [call('st'), call('up'), call('ci')])).toBe('up');
    expect(committingAlias(CONFIG, [call('st'), call('lg')])).toBeNull();
  });
  test("a call's inline alias overrides the configured one", () => {
    expect(committingAlias(CONFIG, [call('st', 'commit')])).toBe('st');
    expect(committingAlias(CONFIG, [call('ci', 'status')])).toBeNull();
    expect(committingAlias(CONFIG, [call('x', 'ci')])).toBe('x');
  });
  test("one call's inline alias does not redefine another call's", () => {
    const calls = readCommand('git -c alias.x=commit x -m y && git -c alias.x=status x').aliasCalls;
    expect(committingAlias('', calls)).toBe('x');
    expect(committingAlias('', [call('x'), call('x', 'status')])).toBeNull();
  });
  test('an alias of an alias is followed through the configuration', () => {
    expect(committingAlias('alias.save ci\nalias.ci commit\n', [call('save')])).toBe('save');
  });
  test('lines that define no alias are skipped', () => {
    expect(committingAlias('\nnot an alias\nalias.ci\n', [call('ci')])).toBeNull();
  });
});

// The second word of the first statement, as the gate reads it.
function secondWord(cmd: string): string | undefined {
  const parsed = parse(cmd);
  return 'statements' in parsed ? parsed.statements[0]?.words[1]?.text : undefined;
}

describe('shell aliases', () => {
  test("decodes zsh's $'…' values", () => {
    expect(parseShellAliases(String.raw`alias -- wip=$'git add -A\ngit push'`).get('wip')).toBe(
      'git add -A\ngit push',
    );
  });
  // zsh 5.9.2's own `alias` listing of these bytes, measured.
  test("decodes zsh's control and meta notation in alias values", () => {
    const listing = String.raw`t1=$'a\C-Mb'
t2=$'p\C-?q'
t3=$'m\M-\C-An'
t4=$'c\M-\C-[d'`;
    expect(Object.fromEntries(parseShellAliases(listing))).toEqual({
      t1: 'a\rb',
      t2: 'p\u007Fq',
      t3: 'm\u0081n',
      t4: 'c\u009Bd',
    });
  });
  // zsh does not escape the byte after `\C-` or `\M-`, so it can be the quote
  // or a backslash; the alias after must survive.
  test('reads a zsh escape whose byte is a quote or a backslash', () => {
    const listing = String.raw`e1=$'a\C-\'
e2=next
e4=$'a\M-\C-\'
f1=$'a\M-'z'
f2=$'a\M-\z'
m1=$'n\M-~o'
t9=$'\M-\t'
ta=$'\M-\n'`;
    expect(Object.fromEntries(parseShellAliases(listing))).toEqual({
      e1: 'a\u001C',
      e2: 'next',
      e4: 'a\u009C',
      f1: 'a§z',
      f2: 'aÜz',
      m1: 'nþo',
      t9: '\u0089',
      ta: '\u008A',
    });
  });
  // The Bash tool runs zsh, so a command's `$'…'` is read as zsh runs it: these
  // run as git commit and git push there and must stay gated.
  test("a command's $'…' is read as zsh runs it, so the command stays gated", () => {
    expect(secondWord(String.raw`git $'c\ommit' -m x`)).toBe('commit');
    expect(secondWord(String.raw`git $'\push'`)).toBe('push');
    expect(secondWord(String.raw`git $'\commit' -m x`)).toBe('commit');
    expect(secondWord(String.raw`git $'\c'ommit -m x`)).toBe('commit');
    expect(secondWord(String.raw`git co$'\C-'mmit -m x`)).toBe('commit');
    expect(secondWord(String.raw`git co$'\M-\C-'mmit -m x`)).toBe('commit');
    expect(secondWord(String.raw`git co$'\C'mmit -m x`)).toBe('commit');
    expect(secondWord(String.raw`git co$'\M'mmit -m x`)).toBe('commit');
    expect(secondWord(String.raw`git $'\143ommit' -m x`)).toBe('commit');
    expect(secondWord(String.raw`git $'\U00000063ommit' -m x`)).toBe('commit');
    expect(classify(String.raw`git $'\commit' -m x`).kind).not.toBe('none');
    expect(classify(String.raw`git co$'\M-'mmit -m x`).kind).not.toBe('none');
  });
  // zsh 5.9.2's output for each, measured.
  test(String.raw`a command's $'\C-' and $'\M-' set control and meta on the next character`, () => {
    expect(secondWord(String.raw`echo $'a\C-Mb'`)).toBe('a\rb');
    expect(secondWord(String.raw`echo c$'\C-\x41'x`)).toBe('c\u0001x');
    expect(secondWord(String.raw`echo c$'\M-\x41'x`)).toBe('c\u00C1x');
    expect(secondWord(String.raw`echo c$'\C-\M-a'x`)).toBe('c\u0081x');
    expect(secondWord(String.raw`echo $'\M-\C-?'`)).toBe('\u00FF');
    expect(secondWord(String.raw`echo $'a\C-\M-?'`)).toBe('a\u009F');
    expect(secondWord(String.raw`echo $'a\Cz'`)).toBe('a\u001A');
    expect(secondWord(String.raw`echo $'a\C\C-a'`)).toBe('a\u0001');
    expect(secondWord(String.raw`echo $'\M-ab'`)).toBe('\u00E1b');
    expect(secondWord(String.raw`echo $'\C-\U00000063x'`)).toBe('c\u0018');
    expect(secondWord(String.raw`echo $'\1431'`)).toBe('c1');
    expect(secondWord("echo $'a\nb'")).toBe('a\nb');
    expect(secondWord("echo $'a\\\nb'")).toBe('a\nb');
    expect(secondWord(String.raw`echo $'a\C-\\b'`)).toBe('a\u001Cb');
    expect(secondWord(String.raw`echo $'a\C-\'x'`)).toBe('a\u0007x');
    expect(secondWord(String.raw`echo c$'\C-\q'x`)).toBe('c\u0011x');
    expect(secondWord(String.raw`echo $'\C-\u0063ommit'`)).toBe('c\u000Fmmit');
  });
  // zsh cuts an argument at NUL, so this runs git commit; like `$'\0'`, it refuses.
  test(String.raw`a command's $'\C-@' and a bare $'\x' are NUL`, () => {
    expect(secondWord(String.raw`git commit$'\C-@' -m x`)).toBe('commit\0');
    expect(secondWord(String.raw`git commit$'\x' -m x`)).toBe('commit\0');
    expect(classify(String.raw`git commit$'\C-@' -m x`).kind).toBe('refuse');
  });
  test('reads zsh and bash alias listings', () => {
    const zsh = [
      `\u001B]697;DoneSourcing\u0007'G?'='git-alias-lookup /tmp/x'`,
      'g=git',
      "gcam='git commit -s -a -m'",
      String.raw`say='echo it'\''s'`,
    ].join('\n');
    const bash = "alias gp='git push'\nalias ll='ls -l'";
    expect(Object.fromEntries(parseShellAliases(zsh))).toEqual({
      'G?': 'git-alias-lookup /tmp/x',
      g: 'git',
      gcam: 'git commit -s -a -m',
      say: "echo it's",
    });
    expect(Object.fromEntries(parseShellAliases(bash))).toEqual({ gp: 'git push', ll: 'ls -l' });
    const snapshot =
      "# Snapshot file\nunalias -a\nfoo () {\n\tlocal x=1\n}\nalias -- gcam='git commit -s -a -m'\nalias -- g=git\n";
    expect(Object.fromEntries(parseShellAliases(snapshot))).toEqual({
      gcam: 'git commit -s -a -m',
      g: 'git',
    });
  });
});

const TAG = 't1';

function wrap(body: string): string {
  return `junk=no\nreview-cycle: aliases ${TAG}\n${body}\nreview-cycle: end of aliases ${TAG}\n`;
}

function read(body: string): Map<string, string> | null {
  return readAliases(wrap(body), TAG);
}

// Claude Code's own snapshot, measured: CLAUDE_CODE_SHELL, else $SHELL, when it
// names zsh (checked first) or bash, else zsh; `-c -l`, sourcing
// `$HOME/.<shell>rc` from /dev/null.
describe('the alias read mirrors the snapshot', () => {
  test.each([
    [undefined, '/bin/zsh', '/bin/zsh'],
    [undefined, '/opt/homebrew/bin/bash', '/opt/homebrew/bin/bash'],
    [undefined, '/usr/local/bin/bash5', '/usr/local/bin/bash5'],
    [undefined, '/opt/homebrew/bin/fish', 'zsh'],
    [undefined, undefined, 'zsh'],
    ['/usr/local/bin/bash', '/bin/zsh', '/usr/local/bin/bash'],
    ['', '/bin/bash', '/bin/bash'],
    ['/usr/bin/fish', '/bin/bash', '/bin/bash'],
  ])('CLAUDE_CODE_SHELL=%s SHELL=%s runs %s', (claudeShell, shell, chosen) => {
    expect(aliasShell(claudeShell, shell).path).toBe(chosen);
  });
  test('each shell sources its own rc; a path naming both is zsh, as Claude Code checks', () => {
    expect(aliasShell(undefined, '/bin/zsh').rc).toBe('.zshrc');
    expect(aliasShell(undefined, '/bin/bash').rc).toBe('.bashrc');
    expect(aliasShell(undefined, '/home/bashful/bin/zsh').rc).toBe('.zshrc');
  });
  test("the script is laid out as Claude Code's snapshot script, the rc path a literal", () => {
    const listing = "alias | sed 's/^alias //g' | sed 's/^/alias -- /' | head -n 1000";
    const open = `trap - DEBUG 2>/dev/null; builtin echo; builtin echo 'review-cycle: aliases ${TAG}'`;
    const close = `builtin echo 'review-cycle: end of aliases ${TAG}'`;
    expect(aliasScript("/home/o'neil/.zshrc", TAG)).toBe(
      [
        String.raw`source '/home/o'\''neil/.zshrc' < /dev/null > /dev/null 2>&1`,
        open,
        listing,
        close,
      ].join('\n'),
    );
    // With no rc file, Claude Code's snapshot lists no aliases either.
    expect(aliasScript(null, TAG)).toBe([open, close].join('\n'));
  });
  test('output that never reached the end line reads as no answer', () => {
    expect(readAliases(`\nreview-cycle: aliases ${TAG}\nalias gp='git push'\n`, TAG)).toBeNull();
    expect(readAliases('', TAG)).toBeNull();
  });
  test('only the lines between this read’s markers are read', () => {
    const out = `\u001B]697;DoneSourcing\u0007git=echo\n${wrap("alias -- gp='git push'")}`;
    expect(Object.fromEntries(readAliases(out, TAG) ?? [])).toEqual({ gp: 'git push' });
    const other = 'review-cycle: aliases other\nreview-cycle: end of aliases other\n';
    expect(readAliases(other + wrap("alias -- gp='git push'"), TAG)?.get('gp')).toBe('git push');
  });
  test("a line the listing did not print, such as an rc's ERR trap output, is not an alias", () => {
    expect(Object.fromEntries(read("lasterr=3\nalias -- gp='git push'") ?? [])).toEqual({
      gp: 'git push',
    });
    // The listing itself failed, so the trap's line is all there is.
    expect(read('lasterr=3')?.size).toBe(0);
  });
  test('a value holding the end line does not cut the list short', () => {
    const body = `alias a='x\nreview-cycle: end of aliases ${TAG}\ny'\nalias gp='git push'`;
    expect(read(body)?.get('gp')).toBe('git push');
  });
  test("zsh's quoting of a value ending in a quote, and bash's, read the same", () => {
    const next = "\nalias -- gp='git push'";
    for (const [line, value] of [
      [String.raw`alias -- q='echo '\''x y'\'`, "echo 'x y'"],
      [String.raw`alias -- q='echo '\''x y'\'''`, "echo 'x y'"],
      [String.raw`alias -- q=$'echo \'a\tb\''`, "echo 'a\tb'"],
      [String.raw`alias -- q='it'\''s'`, "it's"],
    ] as const) {
      const aliases = read(line + next);
      expect(aliases?.get('q'), line).toBe(value);
      expect(aliases?.get('gp'), line).toBe('git push');
    }
  });
  test('a tab inside a value survives', () => {
    expect(read("alias gt='git\tpush'")?.get('gt')).toBe('git\tpush');
    expect(read(String.raw`alias -- gt=$'git\tpush'`)?.get('gt')).toBe('git\tpush');
  });
  test('a carriage return inside a value keeps the alias, and a push after it is judged', () => {
    const aliases = read("alias -- x='true\r; git push'\nalias -- gs='git status'");
    expect(aliases?.get('x')).toBe('true\r; git push');
    expect(classify('x', aliases ?? new Map())).not.toEqual({ kind: 'none' });
  });
  test('control characters inside a value stay, as bash reads them', () => {
    expect(read("alias gp='git push # \u0007'")?.get('gp')).toBe('git push # \u0007');
    const aliases = read("alias -- z1='\u0001#; git push'");
    expect(classify('z1', aliases ?? new Map())).not.toEqual({ kind: 'none' });
  });
  test('a zsh global alias, listed by plain alias, is read', () => {
    expect(read("alias -- GC='git commit'")?.get('GC')).toBe('git commit');
  });
  test('a value bash prints across lines is read whole, and a push in it is judged', () => {
    const aliases = read("alias ship='git add -A\ngit push'\nalias gs='git status'");
    expect(aliases?.get('ship')).toBe('git add -A\ngit push');
    expect(aliases?.get('gs')).toBe('git status');
    expect(classify('ship', aliases ?? new Map())).not.toEqual({ kind: 'none' });
    const last = read("alias -- gs='git status'\nalias -- zz='git add -A\nalias -- git push'");
    expect(last?.get('zz')).toBe('git add -A\nalias -- git push');
    expect(last?.get('gs')).toBe('git status');
  });
  test("a function body's brace starts a command, in both forms", () => {
    for (const c of ['f() { gp; }', 'function f { gp; }']) {
      expect(expanded(c, [['gp', 'git push']]), c).toBe(c.replace('gp', 'git push'));
    }
  });
});

describe("the command as the gate's push refusal quotes it", () => {
  const cases: [string, string][] = [
    ['git push', 'git push'],
    ['  git   push\t--tags  ', 'git push --tags'],
    ['git status\r\ngit push\n', 'git status ⏎ git push'],
    ['git status  \n\n   git push', 'git status ⏎ git push'],
    ['git push origin 　main', 'git push origin main'],
    ['git push origin main #‮​ x', 'git push origin main #�� x'],
    ['git status git push', 'git status�git push'],
    ['git status git push', 'git status�git push'],
    ['git commit -m "a\u001B[2Jb"', 'git commit -m "a�[2Jb"'],
  ];
  for (const [command, want] of cases) {
    test(JSON.stringify(command), () => {
      expect(shownCommand(command)).toBe(want);
    });
  }
  test('a shell alias is shown with its expansion', () => {
    const aliases = new Map([['ship', 'git status; git push --force origin main']]);
    expect(shownCommand('ship', aliases)).toBe(
      'ship (aliases expanded: git status; git push --force origin main)',
    );
  });
});

describe('a command name the gate cannot read', () => {
  test.each(['$GIT commit -m x', '"$(which git)" push', 'g*t commit -m x', '$TOOL pr merge 7'])(
    '%s names its next action, not the commit shape',
    (command) => {
      const r = classify(command);
      expect(r.kind).toBe('refuse');
      const reason = r.kind === 'refuse' ? r.reason : '';
      expect(reason).toContain('Write the program by its name or path');
      expect(reason).not.toContain('Run the commit or push as its own command');
    },
  );
  test('a path under HOME is read by its name', () => {
    expect(classify('~/tools/gh pr merge --help')).toEqual({ kind: 'none' });
    expect(classify('~/bin/git push').kind).toBe('gated');
    expect(classify('~/bin/git status && git push').kind).toBe('gated');
    expect(classify('~/git push').kind).toBe('gated');
    expect(classify('~/gh pr merge --help')).toEqual({ kind: 'none' });
  });
  test.each(['cp -r ~/src/git ~/src/git2', 'mv ~/x/git ~/bin/git'])(
    'a HOME path to git as an argument runs nothing: %s',
    (command) => {
      expect(classify(command)).toEqual({ kind: 'none' });
    },
  );
  test.each(['echo push | xargs ~/bin/git', 'arch -arm64 ~/bin/git push'])(
    'a HOME path to git run by another program is read as git: %s',
    (command) => {
      expect(classify(command).kind).toBe('refuse');
    },
  );
  test.each([
    '~$USER/bin/git push',
    '~/bin/g*t push',
    '~other/bin/git push',
    `~/bin/bash -c 'git push'`,
    `~/bin/python3 -c 'import os; os.system("git push")'`,
    `echo 'git push' | ~/bin/bash`,
    `~/bin/bash -c 'gh pr merge 1'`,
  ])('a HOME path to anything but git or gh stays refused: %s', (command) => {
    expect(classify(command).kind).toBe('refuse');
  });
});

// The refusal with the command it names left out, or the kind.
function verdict(command: string): string {
  const r = classify(command);
  return r.kind === 'refuse' ? r.reason.replace(/^`[^`]+`/, '<cmd>') : r.kind;
}

describe('glob and brace patterns', () => {
  test.each([
    ['g*t commit -m x', 'a command name the shell would expand'],
    ['[g]it commit -m x', 'a command name the shell would expand'],
    ['git p[u]sh', 'a subcommand the shell would expand'],
    ['git add {a,b}.ts && git commit -m x', 'brace expansion'],
    // Quoted text inside a closed bracket or brace leaves it a pattern.
    ['[g"h"]it commit -m x', 'a command name the shell would expand'],
    ['git p[u"s"]h', 'a subcommand the shell would expand'],
    ['git add {a,"b"}.ts && git commit -m x', 'brace expansion'],
    // zsh's extended globs need no closer.
    ['setopt extendedglob && git{# commit -m x', 'a command name the shell would expand'],
    ['g#it commit -m x', 'a command name the shell would expand'],
    ['^gxt commit -m x', 'a command name the shell would expand'],
    ['g~xt commit -m x', 'a command name the shell would expand'],
    // A parenthesis inside a word is a zsh group or an extglob.
    ['/usr/bin/g(i)t push', 'a command name the shell would expand'],
    ['/usr/bin/(git|gxt) commit -m x', 'a command name the shell would expand'],
    ['git(N) commit -m x', 'a command name the shell would expand'],
    ['@(git) commit -m x', 'a command name the shell would expand'],
    ['+(g)it push', 'a command name the shell would expand'],
    ['gi!(x)t commit -m x', 'a command name the shell would expand'],
    ['git p(u)sh', 'a subcommand the shell would expand'],
    ['git s@(t)atus && git push', 'a subcommand the shell would expand'],
    ['g(i)t push', 'a command name the shell would expand'],
    ['/usr/bin/g(i)t commit -m x', 'a command name the shell would expand'],
    ['git(.) commit -m x', 'a command name the shell would expand'],
    ['!(x) commit -m x', 'a command name the shell would expand'],
    ['g@(i)t push', 'a command name the shell would expand'],
    ['gi(#c1)t push', 'a command name the shell would expand'],
    ['git s(t)atus && git push', 'a subcommand the shell would expand'],
    // The shell still runs a substitution inside the group.
    ['ls x($(git push))', ''],
    ['echo @($(git push))', ''],
    ['ls x(`git push`)', ''],
    ['ls x("$(git push)")', ''],
    ['ls x(a|$(git push))', ''],
    ['ls x(<(git push))', ''],
    ['echo $(ls x($(git push)))', ''],
    ['git status x($(git push))', ''],
    ['git commit -m x($(git push))', ''],
    ["git add *(e:'git push':) && git commit -m x", 'a zsh glob qualifier that runs code'],
    ["ls *(e:'git push':)", 'a zsh glob qualifier that runs code'],
    [String.raw`git add *(eXgit\ pushX) && git commit -m x`, 'a zsh glob qualifier that runs code'],
    [String.raw`ls *(e1git\ push1)`, 'a zsh glob qualifier that runs code'],
    [String.raw`ls a(#qeXgit\ pushX)(#qN)`, 'a zsh glob qualifier that runs code'],
    // Quote removal and brace expansion can leave the group last in a word.
    ["ls *(e:'git push':)''", 'a zsh glob qualifier that runs code'],
    ['ls *(e:\'git push\':)""', 'a zsh glob qualifier that runs code'],
    ["ls *(e:'git push':)$(true)", 'a zsh glob qualifier that runs code'],
    ["ls {x,*(e:'git push':)}", 'a zsh glob qualifier that runs code'],
    ["git add *(e:'git push':)'' && git commit -m x", 'a zsh glob qualifier that runs code'],
    // A quoted `|` is text inside the qualifier, not an alternation.
    ["ls *(e:'true | git push':)", 'a zsh glob qualifier that runs code'],
    [String.raw`ls *(e.git\ push.)`, 'a zsh glob qualifier that runs code'],
    [String.raw`printf '%s\n' *(Ne:'git push':)`, 'a zsh glob qualifier that runs code'],
  ])('%s is refused', (command, reason) => {
    const r = classify(command);
    expect(r.kind).toBe('refuse');
    expect(r.kind === 'refuse' && r.reason).toContain(reason);
  });
  test.each([
    ['git pull -q --ff-only && [ -z "x" ]', 'git pull -q --ff-only && test -z "x"'],
    ['[ -n "x" ] && git push', 'test -n "x" && git push'],
  ])('%s reads as the test command does', (bracketed, plain) => {
    expect(verdict(bracketed)).toBe(verdict(plain));
    expect(verdict(bracketed)).not.toContain('would expand');
  });
  test('an unclosed bracket or brace is a plain word', () => {
    expect(verdict('git p[ush')).not.toContain('would expand');
    expect(classify('git add a{ && git commit -m x').kind).toBe('gated');
  });
  test.each([
    ['[g"]"it commit -m x', 'none'],
    ["[g']'it commit -m x", 'none'],
    [String.raw`[g\]it commit -m x`, 'none'],
    [']g[it commit -m x', 'none'],
    ['git add {a,b"}".ts && git commit -m x', 'gated'],
  ])('%s: a quoted or escaped closer leaves a plain word', (command, kind) => {
    expect(classify(command).kind).toBe(kind);
  });
  test('a glob in a git add path is judged as usual', () => {
    expect(classify('git add *.ts && git commit -m x').kind).toBe('gated');
  });
  test('a subshell, a function definition and an array still parse as before', () => {
    expect(verdict('(git status) && git push')).toContain('a group or function');
    expect(classify('f() { :; }')).toEqual({ kind: 'none' });
    expect(verdict('xs=(a b) && git push')).toContain('a group or function');
    expect(classify('git commit -m "fix(scope): x"').kind).toBe('gated');
  });
  test("zsh's extended-glob characters in an argument are left alone", () => {
    expect(classify('git log HEAD^ && git show HEAD~1 && git push').kind).toBe('gated');
  });
});

function pushOf(command: string) {
  const c = classify(command);
  return c.kind === 'gated' ? c.push : c;
}

describe('push arguments', () => {
  test.each([
    ['git push', 'none'],
    ['git push -u origin fix/x', 'none'],
    ['git push --force-with-lease', 'lease'],
    ['git push --force-with-lease=main:abc123 origin main', 'lease'],
    ['git push --force-with-lease --force-if-includes origin fix/x', 'lease'],
    ['git push --force origin fix/x', 'bare'],
    ['git push -f', 'bare'],
    ['git push -uf origin fix/x', 'bare'],
    ['git push origin +fix/x', 'bare'],
    ['git push --force-with-lease --force', 'bare'],
    ['git push --force --force-with-lease', 'bare'],
    ['git push --mirror origin', 'bare'],
    ['git push --force-with-lease=main:$expect origin main', 'lease'],
    ['git push origin "+$B"', 'bare'],
    ['git push -- origin +main', 'bare'],
    ['git push -oci.skip origin main', 'none'],
    ['git push --no-follow-tags origin main', 'none'],
  ])('%s → %s', (command, force) => {
    expect(pushOf(command)).toEqual(expect.objectContaining({ force }));
  });
  test('reads tags, deletes, every branch, the remote and the refspecs', () => {
    expect(pushOf('git push --tags')).toEqual(expect.objectContaining({ tags: true }));
    expect(pushOf('git push --follow-tags')).toEqual(expect.objectContaining({ tags: true }));
    expect(pushOf('git push origin refs/tags/v1')).toEqual(expect.objectContaining({ tags: true }));
    expect(pushOf('git push origin --delete old')).toEqual(
      expect.objectContaining({ deletes: true }),
    );
    expect(pushOf('git push origin :old')).toEqual(expect.objectContaining({ deletes: true }));
    expect(pushOf('git push -d origin old')).toEqual(expect.objectContaining({ deletes: true }));
    expect(pushOf('git push --branches origin')).toEqual(expect.objectContaining({ every: true }));
    expect(pushOf('git push --force-if-includes origin main')).toEqual(
      expect.objectContaining({ force: 'lease' }),
    );
    expect(pushOf('git push --all')).toEqual(expect.objectContaining({ every: true }));
    expect(pushOf('git push --mirror')).toEqual(
      expect.objectContaining({ every: true, deletes: true }),
    );
    expect(pushOf('git push --prune origin')).toEqual(expect.objectContaining({ deletes: true }));
    expect(pushOf('git push origin tag v1')).toEqual(expect.objectContaining({ tags: true }));
    expect(pushOf('git push origin HEAD:refs/tags/v1')).toEqual(
      expect.objectContaining({ tags: true }),
    );
    expect(pushOf('git push origin +refs/tags/v1')).toEqual(
      expect.objectContaining({ tags: true, force: 'bare' }),
    );
    // `tag` with no name after it is a branch called tag.
    expect(pushOf('git push origin tag')).toEqual(expect.objectContaining({ tags: false }));
    // After `--`, a word that looks like an option is a refspec.
    expect(pushOf('git push origin -- --force')).toEqual(
      expect.objectContaining({ force: 'none', refspecs: ['--force'] }),
    );
    expect(pushOf('git push --signed=if-asked --recurse-submodules=check origin main')).toEqual(
      expect.objectContaining({ remote: { name: 'origin' }, refspecs: ['main'] }),
    );
    // No remote, and one built at run time, are told apart.
    expect(pushOf('git push')).toEqual(expect.objectContaining({ remote: 'default' }));
    expect(pushOf('git push "$R" main')).toEqual(
      expect.objectContaining({ remote: 'dynamic', refspecs: ['main'] }),
    );
    // A repository argument wins over --repo, as in git.
    expect(pushOf('git push --repo=upstream')).toEqual(
      expect.objectContaining({ remote: { name: 'upstream' }, refspecs: [] }),
    );
    expect(pushOf('git push --repo upstream')).toEqual(
      expect.objectContaining({ remote: { name: 'upstream' }, refspecs: [] }),
    );
    expect(pushOf('git push --repo=upstream origin main')).toEqual(
      expect.objectContaining({ remote: { name: 'origin' }, refspecs: ['main'] }),
    );
    expect(pushOf('git push --tags --no-follow-tags origin main')).toEqual(
      expect.objectContaining({ tags: true }),
    );
    expect(pushOf('git push --no-tags origin main')).toEqual(
      expect.objectContaining({ tags: false }),
    );
    expect(pushOf('git push --push-option ci.skip origin main')).toEqual(
      expect.objectContaining({ remote: { name: 'origin' }, refspecs: ['main'] }),
    );
    expect(pushOf('git push -oci.skip origin main')).toEqual(
      expect.objectContaining({ remote: { name: 'origin' }, refspecs: ['main'] }),
    );
    expect(pushOf('git push -o ci.skip origin HEAD:main')).toEqual(
      expect.objectContaining({
        remote: { name: 'origin' },
        refspecs: ['HEAD:main'],
        force: 'none',
      }),
    );
    expect(pushOf('git push origin "$BRANCH"')).toEqual(
      expect.objectContaining({ remote: { name: 'origin' }, refspecs: null }),
    );
  });
  test('an option the gate does not know is refused, an abbreviation included', () => {
    expect(readable('git push --forc')).toContain(
      'git push --forc, an option the gate does not know',
    );
    expect(readable('git push -x')).toContain('git push -x, an option the gate does not know');
  });
  test.each([
    ['git commit -- -a', 'git commit with pathspecs'],
    ['git commit -', 'git commit with pathspecs'],
    ['git commit -m x -- "$F"', 'git commit with pathspecs'],
    ['git commit "$F"', 'git commit with a pathspec built from a variable'],
    ['git commit --patch', 'git commit --patch, which stages interactively'],
  ])('%s is refused: %s', (command, reason) => {
    expect(readable(command)).toContain(reason);
  });
  // A dry run appends flags, which a valueless option would take as its value.
  test.each([
    ['git push origin main -o', '-o'],
    ['git push origin main --repo', '--repo'],
    ['git push origin --push-option', '--push-option'],
  ])('%s is refused for its valueless %s', (command, option) => {
    expect(readable(command)).toContain(`git push ${option} without a value`);
  });
  test('options end at the `--` that ends them, not one given as a value', () => {
    expect(pushOf('git push origin -- main')).toEqual(
      expect.objectContaining({ argv: { config: [], args: ['origin', '--', 'main'], end: 1 } }),
    );
    expect(pushOf('git push -o -- origin main')).toEqual(
      expect.objectContaining({
        argv: { config: [], args: ['-o', '--', 'origin', 'main'], end: 4 },
      }),
    );
  });
  test.each([
    ['git checkout main && git push', 'checkout'],
    ['git switch main && git merge fix/x && git push origin HEAD', 'switch'],
    ['git branch -f fix/x main && git push origin fix/x', 'branch'],
    ['git tag v1 && git push', 'tag'],
    ['git remote set-url origin ../other.git && git push', 'remote'],
    ['git fetch --set-upstream origin main && git push', 'fetch'],
    ['git stash branch main && git push', 'stash'],
    ['git rebase origin/main main && git push', 'rebase'],
    ['git checkout main && git switch dev && git push', 'checkout'],
    ['git status && git log -1 && git push', null],
    ['git commit -m x && git push', null],
    ['git push', null],
  ])('%s: the step before that can retarget it is %s', (command, after) => {
    expect(pushOf(command)).toEqual(expect.objectContaining({ after }));
  });
});

describe('the head a pull request names', () => {
  test.each([
    ['gh pr create --base two --head three --title t --body-file b', 'three'],
    ['gh pr create --head=feat/three', 'feat/three'],
    ['gh pr create -H three', 'three'],
    ['gh pr create -Hthree', 'three'],
    ['gh pr new --head three', 'three'],
  ])('%s names %s', (command, head) => {
    expect(ghActions(command)).toEqual([{ kind: 'pr', head }]);
  });
  test.each([
    'gh pr create --fill',
    'gh pr create --head owner:three',
    'gh pr create --head "$H"',
    'gh pr create --head three --head four',
    'gh pr create --head three -R o/r',
    'gh pr -R o/r create --head three',
    'gh -R o/r pr create --head three',
    'gh pr create --head -x',
    'cd ../other && gh pr create --head three',
    'echo -R o/r | xargs gh pr create --head three',
    'env -C ../other gh pr create --head three',
    'GH_REPO=o/r gh pr create --head three',
    'git status && gh pr create --head three',
  ])('%s names none', (command) => {
    expect(ghActions(command)).toEqual([{ kind: 'pr' }]);
  });
});

describe('a pull request action that opens none', () => {
  test.each([
    ['gh pr revert 4 --head three', { kind: 'pr', does: 'revert' }],
    ['gh pr ready 119', { kind: 'pr', does: 'ready' }],
    ['gh pr ready 119 --undo="$UNDO"', { kind: 'pr', does: 'ready' }],
  ])('%s', (command, action) => {
    expect(ghActions(command)).toEqual([action]);
  });
});

describe('opening a pull request', () => {
  test.each([
    'gh pr create --fill',
    'gh -R oakoss/x pr create --title t --body b',
    'gh --repo=oakoss/x pr new',
    'cd sub && GH_TOKEN=x gh pr create --draft',
    'echo "$(gh pr create --fill)"',
    'for u in $(gh pr create --fill); do echo "$u"; done',
    '/opt/homebrew/bin/gh pr create',
    'gh --repo oakoss/x pr create',
    'gh --hostname ghe.example pr create',
    'gh pr -R oakoss/x create',
    'env GH_TOKEN=x gh pr create',
    'env -u GH_TOKEN gh pr create',
    'sudo -u bot gh pr create',
    'timeout 60 gh pr create --fill',
    'nice -n 5 gh pr create',
    'xargs gh pr create',
    'flock /tmp/l gh pr create',
    'gh pr create --title "unterminated',
  ])('%s', (command) => {
    expect(opensPr(command)).toBe(true);
  });
  test.each([
    'gh pr view 12',
    'gh pr list',
    'echo "gh pr create"',
    'grep -r "gh pr create" docs',
    'gh issue create --title pr',
    'echo gh pr create',
    'grep gh pr create docs',
    'bash -c "gh pr view 1; echo create"',
    // Quoted text is not read: a well-meaning agent writes the command plainly.
    'bash -c "gh pr create --fill"',
    "eval 'gh pr create'",
    'git log --grep "gh pr create"',
    'gh pr comment 5 --body "will gh pr create a follow-up"',
  ])('%s opens none', (command) => {
    expect(opensPr(command)).toBe(false);
  });
  test('an alias that expands to it opens one', () => {
    expect(opensPr('mkpr', new Map([['mkpr', 'gh pr create --fill']]))).toBe(true);
  });
});

function kinds(command: string, aliases: [string, string][] = []) {
  return ghActions(command, new Map(aliases)).map((a) => a.kind);
}

describe('gh steps', () => {
  test.each([
    ['gh pr merge 116 --squash --delete-branch', ['merge']],
    ['gh pr merge --auto', ['merge']],
    ['gh pr review 116 --approve', ['approve']],
    ['gh pr review -a', ['approve']],
    ['gh pr review 116 -c -b "looks good"', ['comment']],
    ['gh pr review 116 --request-changes -b fix', ['comment']],
    ['gh pr comment 116 --body done', ['comment']],
    ['gh issue comment 9 --body done', ['comment']],
    ['gh pr close 116 --delete-branch', ['push']],
    ['gh pr close 116 -d', ['push']],
    ['gh pr close 116 -dc superseded', ['push']],
    ['gh pr close 116 --delete-branch=true', ['push']],
    ['gh pr close 116 -c "$WHY" -d', ['push']],
    ['gh pr close 116 -R "$REPO" -d', ['push']],
    ['gh pr -d close 116', ['push']],
    ['gh pr close 116', []],
    ['gh pr close "$PR"', []],
    ['xargs gh pr close', []],
    ['gh pr close 116 -c superseded', []],
    ['gh pr close 116 --comment "$WHY"', []],
    ['gh pr close 116 -c "-d is no longer needed"', []],
    ['gh pr close 116 --comment --delete-branch', []],
    ['gh pr close 116 -cd', []],
    ['gh pr close 116 -Rd', []],
    ['gh pr close 116 -R --delete-branch', []],
    ['gh pr close -- -d', []],
    ['gh pr close 116 --delete-branch=false', []],
    ['gh issue close 9', []],
    ['gh release create v1.0.0 --notes x', ['release']],
    ['gh release delete v1.0.0 --yes', ['release']],
    ['gh release upload v1 dist.tgz', ['release']],
    ['gh release view v1', []],
    ['gh release list', []],
    ['gh pr view 116', []],
    ['gh pr checks 116', []],
    ['gh issue create --title x', []],
    ['gh pr review 116 --approve && gh pr merge 116', ['approve', 'merge']],
    ['echo "gh pr merge 116"', []],
    ['grep gh pr merge docs', []],
    ['for c in none gh docs; do echo "$c"; done', []],
    ['which gh go', []],
    ['type gh go', []],
    ['whereis gh go', []],
    ['test -n gh -o -x /usr/local/bin/gh', []],
    ['[ -x /usr/local/bin/gh ] && echo y', []],
    ['for p in a b; do gh pr merge 5; done', ['merge']],
    ['for x (a b) gh pr merge 5', ['merge']],
    ['for x (a b) gh release create in', ['release']],
    ['for ((i = 0; i < 2; i++)) gh pr merge 5', ['merge']],
    ['for x (a b) npm publish', ['release']],
    ['select x in a gh b; do echo "$x"; done', []],
    ['[ -x /usr/local/bin/gh ] && gh pr merge 5', ['merge']],
    ['if [ -x /usr/local/bin/gh ]; then echo y; fi', []],
    ['while [[ -x /usr/local/bin/gh ]]; do break; done', []],
    ['for f in a; do which gh go; done', []],
    ['! which gh go', []],
    ['if [ -x gh ]; then gh pr merge 5; fi', ['merge']],
    ['if gh pr merge 5; then echo y; fi', ['merge']],
    ['do for x (a b) gh pr merge 5', ['merge']],
    ['gh pr merge 116 --title "unterminated', ['unread']],
  ])('%s', (command, expected) => {
    expect(kinds(command)).toEqual(expected);
  });
  test.each([
    ['gh release create v1.0.0 --notes x', 'v1.0.0'],
    ['gh release create v1 -dn notes --verify-tag', 'v1'],
    ['gh release create v1 --notes "$NOTES"', 'v1'],
    ['gh release create v1 -n "$(cat n.md)"', 'v1'],
    ['gh release create v1 --notes="$NOTES"', 'v1'],
    ['gh release upload v1 ~/dist/a.tgz', 'v1'],
    ['gh release delete-asset v6 a.tgz', 'v6'],
    ['gh release create --draft v1', null],
    ['gh release create -tn v0 v2', null],
    ['gh release create -- v1', null],
    ['gh release edit v4 --tag v5', null],
    ['gh release edit v4 --tag=v5', null],
    ['gh release --tag=v2 edit v1', null],
    ['gh release -dn create v1 v2', null],
    ['gh -R o/r release create v1', null],
    ['gh release create v1 "$FLAGS"', null],
    ['gh release create v1 --notes $NOTES', null],
    ['gh release create "$TAG" --notes x', null],
    ['gh release create --verify-tag', null],
    ['echo v7 | xargs gh release create', null],
  ])('%s releases %j', (command, tag) => {
    expect(ghActions(command)).toEqual([{ kind: 'release', tag }]);
  });
  test('a release delete with --cleanup-tag also deletes its tag', () => {
    expect(ghActions('gh release delete v1 --cleanup-tag').map((a) => a.kind)).toEqual([
      'release',
      'push',
    ]);
    expect(ghActions('gh release delete v1 --yes').map((a) => a.kind)).toEqual(['release']);
    expect(ghActions('gh release delete "$TAG" --yes').map((a) => a.kind)).toEqual(['release']);
    expect(ghActions('gh release delete --yes "$TAG"').map((a) => a.kind)).toEqual(['release']);
    const [, unread] = ghActions('gh release delete "$TAG" --cleanup-tag');
    expect(unread).toMatchObject({ kind: 'push', ref: { unknown: true } });
  });
  test('a package publish names no tag', () => {
    expect(ghActions('npm publish')).toEqual([{ kind: 'release', tag: null }]);
    expect(ghActions('pnpm exec oakum release')).toEqual([{ kind: 'release', tag: null }]);
  });
  // Measured on gh 2.102.0 outside a repository. A help word after a flag
  // (`--admin --help`) prints help too, but still asks.
  test.each([
    'gh pr merge --help',
    'gh pr merge -h',
    'gh pr merge 5 -h',
    'gh pr --help merge',
    'gh --help pr merge 5',
    'gh -R o/r pr merge --help',
    'gh pr review -a -b x --help',
    'gh release create --help',
    'gh api -XPUT repos/o/r/pulls/116/merge --help',
    'gh pr create --help',
    // gh fails with `unknown command "merge"`, merging nothing.
    'gh -h pr merge 5',
  ])('%s asks for help, which writes nothing', (command) => {
    expect(kinds(command)).toEqual([]);
  });
  test.each([
    ['gh pr merge -b --help', ['merge']],
    ['gh pr merge --body --help', ['merge']],
    ['gh pr merge -t -h 5', ['merge']],
    ['gh pr merge -- --help', ['unread']],
    ['gh pr merge -- 5 --help', ['unread']],
    ['gh pr merge --help --help=false', ['merge']],
    ['gh pr merge 5 --help --help=0', ['merge']],
    ['gh pr merge 5 --admin --help', ['merge']],
    ['gh pr merge "$F" --help', ['unread']],
    ['gh release create v1 -n --help', ['release']],
    ['echo 5 | xargs gh pr merge --help', ['unread']],
  ])('%s is not read as help', (command, expected) => {
    expect(kinds(command)).toEqual(expected);
  });
  test.each([
    "bash -c 'gh pr merge 1 --squash -R o/r'",
    "sh -c 'gh pr review 1 --approve'",
    "eval 'gh release create v1'",
    "bash -c 'gh pr create --fill'",
    `python3 -c "import os; os.system('gh pr merge 1')"`,
    "echo 'gh pr merge 1 --squash' | bash",
    "bash -c 'gh stack push'",
    "bash -c 'gh pr update-branch 1'",
    `python3 -c "import subprocess; subprocess.run(['gh', 'pr', 'merge', '1'])"`,
    "bash -c 'gh api repos/o/r/issues/1/comments -f body=x'",
    "bash -c 'npm publish'",
    "echo 'oakum release' | bash",
    `bash -c 'gh pr create --title "add -h flag" --body x'`,
    `bash -c 'gh pr comment 1 -R o/r -b "use --help to learn more"'`,
    `bash -c 'gh pr comment 1 -b "run gh api -X GET first"'`,
    "bash -c 'gh pr \\\n  merge 1'",
    "bash <<'EOF'\ngh pr \\\n  merge 1\nEOF",
    `node -e 'require("child_process").execFileSync("gh",["pr","merge","1"])'`,
    `ruby -e 'system("gh","pr","merge","1")'`,
    "python3 - <<'EOF'\nimport subprocess\nsubprocess.run(['gh','pr','merge','1'])\nEOF",
    `echo "import os; os.system('gh pr merge 1')" | python3`,
    'uv run python -c \'import os; os.system("gh pr merge 1")\'',
    "sudo bash -c 'gh pr merge 1'",
    "bash -e <<'EOF'\ngh pr merge 1\nEOF",
    `python3 -E -c "import os; os.system('gh pr merge 1')"`,
    `perl -ne 'system("gh pr merge 1")' f`,
    `osascript -e 'set x to 1' -e 'do shell script "gh pr merge 1"'`,
    "expect -c 'spawn gh pr merge 1; expect eof'",
    "mise x -c 'gh pr merge 1'",
    "mise exec --command='gh pr merge 1'",
    "doas python3 - <<'EOF'\nimport os\nos.system('gh pr merge 1')\nEOF",
    "uv run python - <<'EOF'\nimport os\nos.system('gh pr merge 1')\nEOF",
    "timeout 60 python3 - <<'EOF'\nimport os\nos.system('gh pr merge 1')\nEOF",
    "env python3 - <<'EOF'\nimport os\nos.system('gh pr merge 1')\nEOF",
    "nice python3 - <<'EOF'\nimport os\nos.system('gh pr merge 1')\nEOF",
    "sudo -u bob python3 - <<'EOF'\nimport os\nos.system('gh pr merge 1')\nEOF",
    `timeout 60 python3 - <<< "import os; os.system('gh pr merge 1')"`,
    `uv run python - <<< "import os; os.system('gh pr merge 1')"`,
  ])('a gh write run as code is not read: %s', (command) => {
    expect(kinds(command)).toEqual(['unread']);
  });
  test.each([
    "bash -c 'gh pr view 1'",
    "bash -c 'gh pr list'",
    'sudo gh pr view 1',
    "bash -c 'gh pr merge --help'",
    "bash -c 'gh api -X GET repos/o/r/pulls/1'",
    "rg -e bash -e 'gh pr merge' .",
    `bash -c 'gh pr list --label "review"'`,
    `bash -c 'gh pr list --search "merge conflict"'`,
    `bash -c "gh issue list --label 'comment'"`,
    'node scripts/npm-publish.js',
    'sudo cat /var/log/npm/publish.log',
    "sudo bash -c 'gh pr merge --help'",
    "find . -name '*.md' -exec grep -l 'gh pr merge' {} +",
    'node --version && gh pr view 1',
  ])('a gh read run as code asks nothing: %s', (command) => {
    expect(kinds(command)).toEqual([]);
  });
  test.each([
    '/opt/homebrew/bin/gh pr merge 1',
    'timeout 60 /opt/homebrew/bin/gh pr merge 1',
    'caffeinate -i /opt/homebrew/bin/gh pr merge 1',
    'doppler run -- ~/bin/gh pr merge 1',
    'caffeinate /usr/bin/gh --repo=o/r pr merge 1',
    'caffeinate /usr/bin/gh -Ro/r pr merge 1',
  ])('a path to gh runs it: %s', (command) => {
    expect(kinds(command)).toEqual(['merge']);
  });
  test.each([
    'find ~/Library/Caches/gh ~/.cache/gh -maxdepth 1',
    'timeout 5 find ~/.config/gh -name hosts.yml',
    'find /opt/homebrew/bin/gh -newer go.mod -delete',
  ])('a gh path find searches runs nothing: %s', (command) => {
    expect(kinds(command)).toEqual([]);
  });
  test.each([
    String.raw`find . -name '*.md' -exec gh pr merge 1 \;`,
    'find ~/.config/gh -execdir gh pr merge 1 {} +',
    String.raw`sudo find /opt/homebrew/bin/gh -ok gh pr merge 1 \;`,
  ])('gh after find’s -exec runs: %s', (command) => {
    expect(kinds(command)).toEqual(['merge']);
  });
  test('a path to gh behind an unknown wrapper reads stack, aliases and leading options', () => {
    expect(kinds('caffeinate /opt/homebrew/bin/gh stack sync')).toEqual(['stack']);
    expect(kinds('caffeinate /opt/homebrew/bin/gh co 1')).toEqual(['unread']);
    expect(
      kinds(
        'caffeinate -i /opt/homebrew/bin/gh --hostname github.com api -X PUT repos/o/r/pulls/7/merge',
      ),
    ).toEqual(['merge']);
  });
  // Shell code is read by the parser as the command written out would be; a
  // text match would refuse the first and miss the second.
  test('shell code is read as the command written out', () => {
    expect(kinds("bash -c 'gh pr edit 1 --add-label merge'")).toEqual(
      kinds('gh pr edit 1 --add-label merge'),
    );
    expect(kinds("watch -n5 'gh dash'")).toEqual(['unread']);
  });
  test.each([
    'nvm use node && gh pr create --fill',
    'brew install python3 && gh pr merge 1',
    "nvm use node && cat <<'EOF'\ngh pr merge 1\nEOF",
    "tee bin/node <<'EOF'\ngh pr merge 1\nEOF",
  ])('a language named as an argument runs nothing: %s', (command) => {
    expect(kinds(command)).not.toContain('unread');
  });
  test('a comment whose body names a shell is read once', () => {
    expect(kinds('gh pr comment 1 -R o/r -b bash')).toEqual(['comment']);
  });
  test.each(['sudo npm publish', 'mise exec -- npm publish'])(
    'a publish a runner passes as words is read once: %s',
    (command) => {
      expect(kinds(command)).toEqual(['release']);
    },
  );
  test('an alias or extension given --help is still not read', () => {
    expect(kinds('gh co --help', [['co', 'pr checkout']])).toEqual(['unread']);
  });
  test('a merge names its pull request and repository for the lookup', () => {
    expect(ghActions('gh pr merge 116 --squash -b "x y"')).toEqual([
      { kind: 'merge', admin: false, auto: false, lookup: ['116'] },
    ]);
    expect(ghActions('gh -R oakoss/x pr merge')).toEqual([
      { kind: 'merge', admin: false, auto: false, lookup: ['--repo', 'oakoss/x'] },
    ]);
    expect(ghActions('gh pr merge https://github.com/o/r/pull/5 --repo=o/r --admin')).toEqual([
      {
        kind: 'merge',
        admin: true,
        auto: false,
        lookup: ['https://github.com/o/r/pull/5', '--repo', 'o/r'],
      },
    ]);
    // A value built at run time is read; a selector or flag built at run time
    // could approve, use --admin or point elsewhere, so it is not.
    expect(ghActions('gh pr merge --subject "$S" 116')).toEqual([
      { kind: 'merge', admin: false, auto: false, lookup: ['116'] },
    ]);
    // A value letter after a cluster's first takes the next word or the rest
    // (`-db 166` is a body of 166), so the selector is unread.
    for (const cluster of ['-db 166', '-dbt 166', '-sF f 166', '-dR o/x 166']) {
      expect(kinds(`gh pr merge ${cluster}`)).toEqual(['unread']);
    }
    expect(kinds('gh pr merge 46 -sb --auto')).toEqual(['unread']);
    // An option's value is no cluster.
    expect(ghActions('gh pr merge 46 -s -b "- fixed tests"')).toEqual([
      { kind: 'merge', admin: false, auto: false, lookup: ['46'] },
    ]);
    expect(ghActions('gh pr merge -b -sb 166')).toEqual([
      { kind: 'merge', admin: false, auto: false, lookup: ['166'] },
    ]);
    expect(ghActions('gh pr merge -b -- 166')).toEqual([
      { kind: 'merge', admin: false, auto: false, lookup: ['166'] },
    ]);
    // gh reads merge's options before the verb too.
    expect(kinds('gh pr -db merge 46 --squash')).toEqual(['unread']);
    expect(kinds('gh -db pr merge 46')).toEqual(['unread']);
    expect(kinds('gh pr -b merge 46')).toEqual(['unread']);
    expect(ghActions('gh pr --admin --squash merge 46')).toEqual([
      { kind: 'merge', admin: true, auto: false, lookup: ['46'] },
    ]);
    expect(ghActions('gh --auto pr merge 46')).toEqual([
      { kind: 'merge', admin: false, auto: true, lookup: ['46'] },
    ]);
    expect(kinds('gh pr --approve review 46')).toEqual(['approve']);
    expect(ghActions('gh pr -R o/x merge 46')).toEqual([
      { kind: 'merge', admin: false, auto: false, lookup: ['46', '--repo', 'o/x'] },
    ]);
    // After `--`, gh takes `-db` as the selector, a branch the lookup drops.
    expect(kinds('gh pr merge --squash -- -db')).toEqual(['unread']);
    expect(kinds('gh pr merge -- 46')).toEqual(['unread']);
    expect(kinds('gh pr merge 46 --')).toEqual(['merge']);
    // A value letter first takes the rest as its value.
    expect(ghActions('gh pr merge -bd 166')).toEqual([
      { kind: 'merge', admin: false, auto: false, lookup: ['166'] },
    ]);
    expect(ghActions('gh pr merge -bt 166')).toEqual([
      { kind: 'merge', admin: false, auto: false, lookup: ['166'] },
    ]);
    expect(ghActions('gh pr merge -tTest 62')).toEqual([
      { kind: 'merge', admin: false, auto: false, lookup: ['62'] },
    ]);
    expect(ghActions('gh pr merge -Roakoss/test 62 -d=true')).toEqual([
      { kind: 'merge', admin: false, auto: false, lookup: ['62', '--repo', 'oakoss/test'] },
    ]);
    expect(ghActions('gh pr merge -Ro/x 62 -sd')).toEqual([
      { kind: 'merge', admin: false, auto: false, lookup: ['62', '--repo', 'o/x'] },
    ]);
    expect(kinds('gh pr merge "$PR"')).toEqual(['unread']);
    expect(kinds('gh pr merge 116 $(echo --admin)')).toEqual(['unread']);
    expect(kinds('printf -- --admin | xargs gh pr merge 116')).toEqual(['unread']);
    expect(kinds('gh pr review 116 -b "$BODY" -c')).toEqual(['comment']);
    expect(kinds('gh pr review 116 -b"$BODY" -c')).toEqual(['comment']);
    // Unquoted, a value splits, and a word in it can be a flag.
    expect(kinds('gh pr review 116 -b $(cat reply.txt)')).toEqual(['unread']);
    expect(kinds('gh pr review 116 --body=$(cat reply.txt)')).toEqual(['unread']);
    expect(kinds('gh pr merge 5 -b $(printf "x --admin")')).toEqual(['unread']);
    expect(kinds('gh pr review 116 -b "$(cat reply.txt)"')).toEqual(['comment']);
    // These split even in double quotes.
    expect(kinds(`gh pr merge 62 -b "\${a[@]}"`)).toEqual(['unread']);
    expect(kinds('gh pr merge 62 -b "$@"')).toEqual(['unread']);
    expect(kinds('gh pr review 5 --body="$a[@]"')).toEqual(['unread']);
    expect(kinds(`gh pr review 5 -b "\${(@)a}"`)).toEqual(['unread']);
    expect(kinds(`gh pr review 5 -b "\${=X}"`)).toEqual(['unread']);
    expect(kinds(`gh pr review 5 -b "\${(f)X}"`)).toEqual(['unread']);
    expect(kinds(`gh pr review 5 -b "\${(Z+c+)X}"`)).toEqual(['unread']);
    expect(kinds(`gh pr review 5 -b "\${u:-$@}"`)).toEqual(['unread']);
    expect(kinds(`gh pr review 5 -b "\${!pre@}"`)).toEqual(['unread']);
    expect(kinds(`gh pr review 5 -b "\${u:-x}" -c`)).toEqual(['comment']);
    expect(kinds(`gh pr review 5 -b "\${u:-\${@}}"`)).toEqual(['unread']);
    expect(kinds(`gh pr review 5 -b "\${a[*]}" -c`)).toEqual(['comment']);
    expect(kinds('gh pr review 116 $F')).toEqual(['unread']);
    expect(kinds('gh pr review 116 --approve="$A"')).toEqual(['unread']);
    expect(kinds('printf -- --approve | xargs gh pr review 116')).toEqual(['unread']);
  });
  test('a gh alias or extension is not read, so it is unread', () => {
    expect(kinds('gh m 116')).toEqual(['unread']);
    expect(kinds('gh pr m 116')).toEqual(['unread']);
    expect(kinds('gh dash')).toEqual(['unread']);
    expect(kinds('gh "$SUB" 116')).toEqual(['unread']);
    // A shell alias for gh is expanded first.
    expect(kinds('g m 116', [['g', 'gh']])).toEqual(['unread']);
    expect(kinds('g pr merge 116', [['g', 'gh']])).toEqual(['merge']);
    expect(kinds('gh co 116')).toEqual(['unread']);
    expect(kinds('gh pr co 116')).toEqual([]);
  });
  test('gh event, built in since gh 2.105.0, is read and holds no gated step', () => {
    const pr = 'https://github.com/o/r/pull/416';
    expect(kinds('gh event --help')).toEqual([]);
    expect(
      kinds(`gh event listen --resource ${pr} --event com.github.pull_request.state.changed.v1`),
    ).toEqual([]);
    expect(kinds('gh event subscription list')).toEqual([]);
  });
  describe('gh stack', () => {
    test.each([
      'gh stack view --json',
      'gh stack checkout 4',
      'gh stack up 2',
      'gh stack bottom',
      'gh stack trunk',
      'gh stack init spike/one spike/two',
      'gh stack add spike/three',
      'gh stack rebase --upstack',
      'gh stack unstack --local',
      'gh stack --help',
      'gh stack push --help',
    ])('%s takes no step the gate judges', (command) => {
      expect(ghActions(command)).toEqual([]);
    });
    test.each([
      ['gh stack push', 'push', { remote: null }],
      ['gh stack push --remote origin', 'push', { remote: 'origin' }],
      ['gh stack push --remote=fork', 'push', { remote: 'fork' }],
      ['gh stack push --remote', 'push', { unread: expect.stringContaining('no remote') }],
      ['gh stack push --remote=', 'push', { unread: expect.stringContaining('no remote') }],
      [
        'gh stack push --remote a --remote b',
        'push',
        { unread: expect.stringContaining('more than once') },
      ],
      ['gh stack sync --prune', 'sync', { remote: null }],
      ['gh stack submit --auto --open', 'submit', { remote: null }],
      [
        'cd ../other; gh stack push',
        'push',
        { unread: expect.stringContaining('beside other commands') },
      ],
      [
        'cd ../other && gh stack sync',
        'sync',
        { unread: expect.stringContaining('beside other commands') },
      ],
      [
        'cd ../a && cd ../b && gh stack push',
        'push',
        { unread: expect.stringContaining('beside') },
      ],
      ['ls && gh stack push', 'push', { unread: expect.stringContaining('beside other commands') }],
      ['GIT_DIR=x gh stack push', 'push', { unread: expect.stringContaining('directory') }],
      ['gh stack push && ls', 'push', { unread: expect.stringContaining('beside other commands') }],
    ])('%s pushes the stack', (command, step, where) => {
      expect(ghActions(command)).toEqual([{ kind: 'stack', step, where }]);
    });
    test.each([
      ['cd ../other && gh stack push', '../other', 'push', null],
      ['cd /src/app && gh stack submit --auto', '/src/app', 'submit', null],
      ['cd ../other && gh stack push --remote up', '../other', 'push', 'up'],
      ['cd ../other && gh stack push 2>&1 | tail -3', '../other', 'push', null],
    ])(
      '%s is a stack push its cd moves, read as beside until placed',
      (command, dir, step, remote) => {
        expect(readCommand(command).movedStack).toEqual({
          dir,
          action: { kind: 'stack', step, where: { remote } },
        });
        expect(ghActions(command)).toEqual([
          {
            kind: 'stack',
            step,
            where: { unread: expect.stringContaining('beside other commands') },
          },
        ]);
      },
    );
    test.each([
      'gh stack push',
      'cd ../other; gh stack push',
      'cd ../other && gh stack sync',
      'cd ../other && gh stack link feat/a',
      'cd "$X" && gh stack push',
      'cd && gh stack push',
      'cd ../a && GIT_DIR=x gh stack push',
      'cd ../a && gh -R o/r stack push',
      'cd ../a && cd ../b && gh stack push',
      '(cd ../a) && gh stack push',
      '{ cd ../a; } && gh stack push',
      'cd ../a && gh stack push && ls',
      'cd ../a && gh stack push && gh pr create',
      'cd ../a && gh stack push > >(gh pr create -f)',
      'cd ../a && FOO=$(gh pr merge 5) gh stack push',
    ])('%s is no stack push a cd moves', (command) => {
      expect(readCommand(command).movedStack).toBeNull();
    });
    test('a moved stack push keeps the commands after it', () => {
      expect(ghActions('cd ../a && gh stack push && gh pr create')).toContainEqual({ kind: 'pr' });
    });
    test.each([
      ['gh stack link 10 20 30', { remote: null }, []],
      ['gh stack link main feat/a', { remote: null }, ['main', 'feat/a']],
      ['gh stack link refs/heads/main HEAD', { remote: null }, ['refs/heads/main', 'HEAD']],
      [
        'gh stack link --base develop --remote fork 7 feat/a --open',
        { remote: 'fork' },
        ['feat/a'],
      ],
      ['gh stack link --base=develop --remote=fork a@b', { remote: 'fork' }, ['a@b']],
      ['gh stack link HTTPS://github.com/o/r/pull/41 ui', { remote: null }, ['ui']],
    ])('%s pushes its branch arguments', (command, where, branches) => {
      expect(ghActions(command)).toEqual([{ kind: 'stack', step: 'link', where, branches }]);
    });
    test.each([
      ['cd ../other && gh stack link feat/a', 'beside other commands'],
      ['gh stack link --remote a --remote b feat/a', 'more than once'],
    ])('%s cannot be checked', (command, why) => {
      expect(ghActions(command)).toEqual([
        { kind: 'stack', step: 'link', where: { unread: expect.stringContaining(why) } },
      ]);
    });
    test('merge names its target, the pull request or stack below which all merge', () => {
      expect(ghActions('gh stack merge 42 --yes --squash')).toEqual([
        { kind: 'stack-merge', target: 42 },
      ]);
      expect(ghActions('gh stack merge --merge-method squash 42')).toEqual([
        { kind: 'stack-merge', target: 42 },
      ]);
      expect(ghActions('gh stack merge --yes')).toEqual([
        { kind: 'stack-merge', target: { cannot: 'unnamed' } },
      ]);
      for (const target of ['two', '4x', 'x4', '1234567890']) {
        expect(ghActions(`gh stack merge ${target} --yes`)).toEqual([
          expect.objectContaining({ kind: 'unread', why: expect.stringContaining('by number') }),
        ]);
      }
    });
    test.each([
      ['cd ../other && gh stack merge 42 --yes', 'beside'],
      ['GH_REPO=o/other gh stack merge 42 --yes', 'elsewhere'],
      ['gh -R o/other stack merge 42 --yes', 'elsewhere'],
      ['gh --hostname ghe.example stack merge 42 --yes', 'elsewhere'],
      ['gh --hostname=ghe.example stack merge 42 --yes', 'elsewhere'],
    ])('%s merges where the gate does not look: %s', (command, cannot) => {
      expect(ghActions(command)).toEqual([{ kind: 'stack-merge', target: { cannot } }]);
    });
    test.each([
      'gh stack add -Am "layer two" spike/two',
      'gh stack add -u -m x spike/two',
      'gh stack add --message=x spike/two',
      'gh stack unstack',
      'gh stack unstack 7',
      'gh stack modify',
      'gh stack switch',
      'gh stack feedback',
      'gh stack "$VERB"',
      'gh stack push "$REMOTE"',
      'echo 4 | xargs gh stack merge',
      'echo origin | xargs gh stack push',
      'gh stack add -A spike/two',
      'gh stack add -u spike/two',
      'gh stack add --all spike/two',
      'gh stack add --update spike/two',
      'gh stack add -m"layer two" spike/two',
      'gh stack add -Am"layer two" spike/two',
      'gh stack add "$FLAGS" spike/two',
      'gh stack unstack --yes',
      'gh stack unstack --local --local=false',
      'gh stack unstack --local "$N"',
      'gh stack merge "$PR"',
      // `view` is --remote's value here; the command is push.
      'gh stack --remote view push',
      'gh stack --remote checkout submit',
      'gh stack rebase --continue',
      'gh stack rebase --continue=true',
      'gh stack rebase "$FLAG"',
    ])('%s is unread, with a reason', (command) => {
      expect(kinds(command)).toEqual(['unread']);
    });
    test.each([
      ['gh stack rebase', 'alone'],
      ['gh stack rebase --upstack', 'alone'],
      ['gh stack sync --prune', 'alone'],
      ['gh -R o/r stack sync', 'alone'],
      ['gh --repo=o/r stack rebase', 'alone'],
      ['gh --hostname h stack sync', 'alone'],
      ['gh -R o/r stack sync && ./deploy.sh', 'joined'],
      ['gh stack rebase && git commit -m x', 'joined'],
      ['gh stack sync; ./deploy.sh', 'joined'],
      ['gh stack rebase | tail -1', 'joined'],
      ['gh stack rebase &', 'joined'],
      ['bash -c true && gh stack rebase', 'joined'],
      ['gh stack push', null],
      ['git rebase main', null],
      ['gh stack rebase --help', null],
      ['gh stack rebase -h', null],
      ['gh stack sync --help', null],
      ['gh stack rebase --onto -h', 'alone'],
      ['gh stack rebase -- --help', 'alone'],
      ['gh stack rebase --help=x', 'alone'],
      ['gh stack rebase --help $OPTS --continue', 'alone'],
      ['gh stack rebase --help -h=false --no-trunk', 'alone'],
      ['gh stack rebase --upstack --help', 'alone'],
      ['gh -R o/r stack sync -h', null],
      ['xargs gh stack rebase -h', 'alone'],
      ['echo x | xargs gh stack rebase --help', 'joined'],
      ['timeout 60 gh stack rebase --help', null],
      ['gh stack rebase -h=false', 'alone'],
      ['echo gh stack rebase --no-trunk | bash', 'joined'],
      ['sudo gh stack rebase', 'alone'],
      ['sudo -u gh gh stack rebase', 'alone'],
      ['echo ok && gh stack rebase', 'joined'],
    ])('%s rewrites commits: %s', (command, expected) => {
      expect(stackRewrite(command)).toBe(expected);
    });
  });
  test('a gh command xargs completes from its input is unread', () => {
    expect(kinds("printf 'merge 116' | xargs gh pr")).toEqual(['unread']);
    expect(kinds('xargs gh < cmds')).toEqual(['unread']);
  });
  test('flags are read as gh reads them', () => {
    expect(kinds('gh pr review 1 --approve=true')).toEqual(['approve']);
    expect(kinds('gh pr review 1 -ab LGTM')).toEqual(['approve']);
    expect(kinds('gh pr review 1 -a=true')).toEqual(['approve']);
    expect(kinds('gh pr review 1 --approve=false -c')).toEqual(['comment']);
    expect(kinds('gh pr review 1 --approve=0 -c')).toEqual(['comment']);
    expect(kinds('gh pr review 1 --approve=F -c')).toEqual(['comment']);
    expect(kinds('gh pr review 1 -a=false -c')).toEqual(['comment']);
    expect(kinds('gh pr review 1 -ba')).toEqual(['comment']);
    expect(ghActions('gh pr merge 1 --admin=0')).toEqual([
      { kind: 'merge', admin: false, auto: false, lookup: ['1'] },
    ]);
    expect(ghActions('gh pr merge 1 --admin=true')).toEqual([
      { kind: 'merge', admin: true, auto: false, lookup: ['1'] },
    ]);
    expect(ghActions('gh pr merge 1 -Ro/r')).toEqual([
      { kind: 'merge', admin: false, auto: false, lookup: ['1', '--repo', 'o/r'] },
    ]);
    expect(ghActions('gh pr merge 1 --auto --squash')).toEqual([
      { kind: 'merge', admin: false, auto: true, lookup: ['1'] },
    ]);
    expect(ghActions('gh pr merge 1 --auto=false')).toEqual([
      { kind: 'merge', admin: false, auto: false, lookup: ['1'] },
    ]);
    expect(ghActions('gh pr merge 1 --disable-auto')).toEqual([
      { kind: 'merge', admin: false, auto: false, lookup: ['1'] },
    ]);
    // An option's value is not a flag: gh takes `--auto` as the body.
    for (const option of ['--body', '-t', '-A', '--match-head-commit', '-R']) {
      expect(ghActions(`gh pr merge 1 ${option} --auto`)).toMatchObject([{ auto: false }]);
    }
    expect(ghActions('gh pr merge 1 -b x --auto')).toMatchObject([{ auto: true }]);
  });
  test('a pull request something else may pick cannot be looked up', () => {
    const elsewhere = cannot('elsewhere', '62');
    expect(ghActions('GH_REPO=o/r gh pr merge 62')).toEqual(elsewhere);
    expect(ghActions('env -C ../other gh pr merge 62')).toEqual(elsewhere);
    expect(ghActions('env --chdir=/tmp gh pr merge 62')).toEqual(elsewhere);
    expect(ghActions('sudo -D /tmp gh pr merge 62')).toEqual(elsewhere);
    expect(ghActions('env GIT_DIR=../other/.git gh pr merge 62')).toEqual(elsewhere);
    expect(ghActions('gh pr merge 62 -R "$REPO"')).toEqual(elsewhere);
    expect(kinds('echo 62 | xargs gh pr merge')).toEqual(['unread']);
    expect(ghActions('cd ../other && gh pr merge 62')).toEqual(cannot('beside', '62'));
    expect(ghActions('gh pr checkout 62 && gh pr merge')).toEqual(cannot('beside'));
    expect(ghActions('export GH_REPO=o/r; gh pr merge 62')).toEqual(cannot('beside', '62'));
    expect(ghActions('gh pr merge 116 && echo merged')).toEqual(cannot('beside', '116'));
    expect(ghActions('cd x && gh pr merge feat/y')).toEqual(cannot('beside', 'feat/y'));
    // Only a filter that reads to the end and runs nothing is set aside.
    expect(ghActions('gh pr merge 62 | head -3')).toEqual(cannot('beside', '62'));
    expect(ghActions('gh pr merge 62 | grep merged')).toEqual(cannot('beside', '62'));
    expect(ghActions('gh pr merge 62 | tail -3 > out')).toEqual(cannot('beside', '62'));
    expect(ghActions('gh pr merge 62; tail -3')).toEqual(cannot('beside', '62'));
    expect(ghActions('gh pr merge 62 && wc -l')).toEqual(cannot('beside', '62'));
    expect(ghActions('gh pr merge 62 | tail -3 &')).toEqual(cannot('beside', '62'));
    expect(ghActions('gh pr merge 62 | X=$(git checkout main) tail -3')).toEqual(
      cannot('beside', '62'),
    );
    expect(ghActions('gh pr merge 62 | tail -3 && gh pr checkout 5')[0]).toEqual(
      cannot('beside', '62')[0],
    );
    // A pipe into tail or wc at the very end reads what the merge printed.
    for (const piped of ['gh pr merge 62 2>&1 | tail -4', 'gh pr merge 62 | tail -n 3 | wc -l']) {
      expect(ghActions(piped)).toEqual([
        { kind: 'merge', admin: false, auto: false, lookup: ['62'] },
      ]);
    }
    // gh's settings that pick no pull request leave the lookup in place.
    expect(ghActions('GH_PROMPT_DISABLED=1 gh pr merge 62')).toEqual([
      { kind: 'merge', admin: false, auto: false, lookup: ['62'] },
    ]);
  });
  test('a word on Object.prototype is no command', () => {
    expect(classify('git push && ls toString x').kind).not.toBe('error');
  });
});

// A merge the gate cannot look up keeps the pull request it names, which an
// unnamed merge is bound by.
function cannot(where: 'elsewhere' | 'beside', selector?: string) {
  return [
    {
      kind: 'merge',
      admin: false,
      auto: false,
      lookup: { cannot: where, ...(selector !== undefined && { selector }) },
    },
  ];
}
