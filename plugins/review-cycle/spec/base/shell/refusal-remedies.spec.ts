import { describe, expect, test } from 'vitest';

import { readCommand } from '../../../hooks/base/shell/command';

type Cleared = [command: string, kind: 'gated' | 'none'];

// Each refusal of an ordinary command, the action its message names, and the
// command that action leads to with how the gate reads it: `gated` where it
// commits or pushes, `none` where the action is to run a step on its own.
// `null` where no command clears it and the action is to hand it to the user.
const GIT: [refused: string, action: string, cleared: Cleared | null][] = [
  ['git $GIT_OPTS push', 'Write git’s options and subcommand out', ['git push', 'gated']],
  [
    'git -c "user.email=$E" commit -m x',
    'Write the value out (`git -c key=value …`)',
    ['git -c user.email=a@b.c commit -m x', 'gated'],
  ],
  ['git --git-dir=../other/.git push', '`git -C <path>`', ['git -C /repo/other push', 'gated']],
  ['git -C ~/x push', 'spell the path from `/`', ['git -C /home/me/x push', 'gated']],
  ['cd ~/x && git push', '`cd /path/to/repo`', ['cd /home/me/x && git push', 'gated']],
  ['cd "$REPO" && git push', '`cd /path/to/repo`', ['cd /home/me/x && git push', 'gated']],
  [
    'GIT_SSH_COMMAND="ssh -i k" git push',
    '`git -c <key>=<value>`',
    ['git -c core.sshCommand="ssh -i k" push', 'gated'],
  ],
  ['$GIT push', 'Write the program by its name or path', ['git push', 'gated']],
  ['git p* origin', 'Write the subcommand out', ['git push origin', 'gated']],
  ['git am patch.mbox', 'Give the user the command', null],
  ['git subtree push --prefix=docs origin gh-pages', 'Give the user the command', null],
  [
    'git config alias.ci commit && git ci -m x',
    'Run the `git config` as its own command first',
    ['git config alias.ci commit', 'none'],
  ],
  ['timeout 120 git push', 'Run the commit or push as its own command', ['git push', 'gated']],
  [
    'timeout 120 git push origin fix/commit-msg',
    'Run the commit or push as its own command',
    ['git push origin fix/commit-msg', 'gated'],
  ],
  ['bash -c "git push"', 'Run the commit or push as its own command', ['git push', 'gated']],
  ['git push || true', 'Run the commit or push as its own command', ['git push', 'gated']],
  [
    'nice git commit -m x',
    'Run the commit or push as its own command',
    ['git commit -m x', 'gated'],
  ],
  [
    'pnpm test && git commit -m x && git push',
    'Run the commit or push as its own command',
    ['git commit -m x && git push', 'gated'],
  ],
  [
    'git tag -a v1 -m "before git push"',
    'word them without `git <command>`',
    ['git tag -a v1 -m "before release"', 'none'],
  ],
  [
    'git diff --name-only | xargs git add && git commit -m x',
    'Run the `xargs` step as its own command first',
    ['git diff --name-only | xargs git add', 'none'],
  ],
  [
    "printf '%s' old.txt | xargs rm && git commit -am x",
    'Run the `xargs` step as its own command first',
    ["printf '%s' old.txt | xargs rm", 'none'],
  ],
  [
    String.raw`printf '%s\n' a b | xargs -I{} sh -c 'cd "{}" && git push'`,
    'write each git command out instead',
    ['cd /path/to/repo && git push', 'gated'],
  ],
  ['git commit -m "unterminated', 'close every quote', ['git commit -m "terminated"', 'gated']],
  [
    'git status && cd sub && git push',
    'Use one cd, first',
    ['cd sub && git status && git push', 'gated'],
  ],
  ['cd /repo && cd sub && git push', 'Use one cd, first', ['cd /repo/sub && git push', 'gated']],
  [
    'git -C a add -A && git commit -m x',
    'the same `git -C <path>` on each',
    ['git -C a add -A && git -C a commit -m x', 'gated'],
  ],
  [
    'git add "$F" && git commit -m x',
    'run the `git add` as its own command first',
    ['git add "$F"', 'none'],
  ],
  [
    'git add src/{a,b}.ts && git commit -m x',
    'run the `git add` as its own command first',
    ['git add src/{a,b}.ts', 'none'],
  ],
  [
    'git add -p && git commit -m x',
    'Name the paths to stage',
    ['git add src/a.ts && git commit -m x', 'gated'],
  ],
  [
    'git add --pathspec-from-file=f.txt && git commit -m x',
    'run the `git add` as its own command first',
    ['git add --pathspec-from-file=f.txt', 'none'],
  ],
  ['git push && git push --tags', 'Run each push as its own command', ['git push --tags', 'gated']],
  ['git commit -m x && git tag v1', 'Run `git tag` as its own command', ['git tag v1', 'none']],
  ['git push && git gc', 'Run `git gc` as its own command', ['git gc', 'none']],
  [
    'git commit -m a && git commit -m b',
    'Run each as its own command',
    ['git commit -m b', 'gated'],
  ],
  ['git commit -p', 'Stage with `git add <paths>`', ['git add src/a.ts && git commit', 'gated']],
  [
    'git add -A && git revert HEAD',
    'Run the `git add` as its own command first',
    ['git revert HEAD', 'gated'],
  ],
  [
    'git rm old.ts && git commit -m x',
    'Run it as its own command first',
    ['git commit -m x', 'gated'],
  ],
];

const GH: [refused: string, action: string, cleared: string][] = [
  ['gh pr merge "$PR" --squash', 'Write the arguments out', 'gh pr merge 12 --squash'],
  ['gh stack merge "$PR"', 'Write the arguments out', 'gh stack merge 12'],
  ['gh stack push --remote "$R"', 'Write the arguments out', 'gh stack push --remote origin'],
  ['gh stack submitt', 'check the spelling', 'gh stack submit'],
];

describe('every refusal names an action that clears it', () => {
  test.each(GIT)('%s', (refused, action, cleared) => {
    expect(readCommand(refused).classification).toMatchObject({
      kind: 'refuse',
      reason: expect.stringContaining(action),
    });
    if (cleared === null) return;
    const [command, kind] = cleared;
    expect(readCommand(command).classification.kind).toBe(kind);
  });

  test.each(GH)('%s', (refused, action, cleared) => {
    const unread = readCommand(refused).gh.find((a) => a.kind === 'unread');
    expect(unread).toMatchObject({ remedy: expect.stringContaining(action) });
    expect(readCommand(cleared).gh.some((a) => a.kind === 'unread')).toBe(false);
  });
});
