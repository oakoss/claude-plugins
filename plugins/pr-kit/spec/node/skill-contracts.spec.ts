// Prose anchors for pr-kit's skill bodies. Each contract is prose that a later
// edit could undo without any other check noticing. These check that the text
// is present, not that a model obeys it.
//
// Every extraction throws when it comes back empty, so a renamed heading or a
// moved fence fails here instead of passing with nothing checked.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { expectAnchors, REPO_ROOT, section, skillText } from '../../../../tests/skills';

const PR_KIT = path.join(REPO_ROOT, 'plugins/pr-kit');

function prKitSkills(): string[] {
  const names = readdirSync(path.join(PR_KIT, 'skills')).toSorted();
  if (names.length < 4) {
    throw new Error(`found only ${names.length} pr-kit skills (expected at least 4)`);
  }
  return names;
}

function shellFences(text: string, label: string): string[] {
  const fences = [...text.matchAll(/^```(?:bash|sh|shell|zsh)\n([\s\S]*?)^```$/gm)].map(
    (m) => m[1],
  );
  if (fences.length === 0) throw new Error(`${label}: no shell fences found`);
  return fences;
}

function fenceLines(fences: string[]): string[] {
  return fences.flatMap((f) => f.split('\n')).map((line) => line.trimEnd());
}

function prose(text: string): string {
  return text.replaceAll(/^```[\s\S]*?^```$/gm, '');
}

function jsonFields(fences: string[]): Set<string> {
  const fields = [...fences.join('\n').matchAll(/--json ([\w,]+)/g)].flatMap((m) =>
    m[1].split(','),
  );
  return new Set(fields);
}

function atLeast<T>(items: T[], min: number, what: string): T[] {
  if (items.length < min) {
    throw new Error(`found only ${items.length} ${what} (expected at least ${min})`);
  }
  return items;
}

// The one line a rule sits on, so an anchor fails when the rule moves off it.
function lineStarting(text: string, start: string): string {
  const lines = text.split('\n').filter((l) => l.startsWith(start));
  if (lines.length !== 1) throw new Error(`${lines.length} lines start with ${start}`);
  return lines[0];
}

describe('make-pr-easy-to-review: the description', () => {
  const tier = section(
    skillText('pr-kit', 'make-pr-easy-to-review'),
    'Tier 1 — safe by default (no history rewrite)',
    'make-pr-easy-to-review',
  );

  test('Tier 1 revises by the shared reference and claims no check', () => {
    expectAnchors(tier, 'Tier 1', [
      [
        /^Read `\$\{CLAUDE_PLUGIN_ROOT\}\/reference\/pr-body\.md` and every template the `find`, run from the repository root, lists\. Revise the description by the reference, its \*\*Revising a body\*\* included\./m,
        'reference and template read',
      ],
      ['This skill runs no checks, so it adds none to Verification.', 'no invented result'],
      ['Write the body to a new file in the scratchpad.', 'fresh file'],
      ['gh pr edit <number> --body-file <file>', 'written from the file'],
    ]);
    expectAnchors(
      section(skillText('pr-kit', 'make-pr-easy-to-review'), 'Output', 'Tier 1'),
      'Tier 1',
      [
        [
          'Carried or removed: <results and Review entries not checked again; lines or details removed and why / none>',
          'report line',
        ],
      ],
    );
    expect(fenceLines(shellFences(tier, 'Tier 1'))).toContain(
      "find .github . docs -maxdepth 1 -iname 'pull_request_template*' 2>/dev/null || true",
    );
  });
});

describe('make-pr-easy-to-review: the tree guard', () => {
  const text = skillText('pr-kit', 'make-pr-easy-to-review');
  const lines = fenceLines(shellFences(text, 'make-pr-easy-to-review'));

  test('no fence compares two command substitutions directly', () => {
    // `"$(git …)" = "$(git …)"` passes when git fails and both sides are empty.
    for (const line of lines) {
      expect(line).not.toMatch(/"?\$\([^)]*\)"?\s*(?:!=|==?)\s*"?\$\(/);
    }
  });

  test('TREES MATCH prints only after the comparison passes', () => {
    expect(lines).toContain('[ -n "$o" ] && [ "$o" = "$h" ] && echo "TREES MATCH $o"');
    expect(text).toContain('Do not push unless you see the literal line `TREES MATCH <sha>`.');
  });

  // The gate refuses a push with an argument built at run time.
  test('every push is written out, and a missing baseline stops it', () => {
    const commands = fenceLines(
      shellFences(text, 'make-pr-easy-to-review').map((f) => f.replaceAll('\\\n', ' ')),
    );
    const pushes = atLeast(
      commands.filter((command) => /\bgit push\b/.test(command)),
      2,
      'push commands',
    );
    for (const command of pushes) {
      expect(command, command).not.toMatch(/[$`]/);
      expect(command, command).toContain('--force-with-lease="<headRefName>:<original-head sha>"');
    }
    const lease = text.split('\n\n').find((p) => p.startsWith('State the lease explicitly'));
    expect(lease, 'the lease paragraph').toContain('**If it prints no sha, stop:**');
    expect(lease, 'the lease paragraph').toContain(
      'Never fill the lease from `origin/<headRefName>`, `FETCH_HEAD` or a new fetch',
    );
    expect(text).toContain('a push rejected as `stale info` is not such an abort');
  });

  test('every capture resolves with --verify', () => {
    const captures = atLeast(
      lines.filter((line) => line.includes('git update-ref refs/pr-kit/original-')),
      4,
      'capture lines',
    );
    for (const line of captures) expect(line, line).toContain('rev-parse --verify');
  });

  test('each step of the capture and verify chains is joined with &&', () => {
    // A failed fetch or first update-ref that does not stop the chain leaves a
    // stale baseline for the tree comparison.
    const steps = atLeast(
      lines.filter((line) =>
        /^(git fetch |git update-ref refs\/pr-kit\/original-head |[oh]=\$\()/.test(line),
      ),
      6,
      'chained steps',
    );
    for (const line of steps) expect(line, line).toMatch(/&&$/);
  });
});

describe('fix-ci: green waits for the runs', () => {
  test('a job not listed yet keeps the checks from being green', () => {
    expectAnchors(section(skillText('pr-kit', 'fix-ci'), 'The loop', 'fix-ci'), 'fix-ci green', [
      [
        'then every run on it, `gh run list --commit <headRefOid> --limit 200 --json databaseId,name,status,conclusion`, then the check set, in that order',
        'runs before checks',
      ],
      [
        'Call the checks green only when every run is `completed` and the set lists some, each `pass` or `skipping`.',
        'what green means',
      ],
      [
        "A run that is `waiting`, or concluded `action_required`, waits for someone's approval: hand back, naming it. One concluded `failure` or `startup_failure`, and not passed since, may have run no job, as from a broken workflow file, which the checks may not show: diagnose it as a failure.",
        'runs that ran nothing',
      ],
      ['While any other is unfinished, `gh run watch <run-id>`, then read again.', 'waits'],
    ]);
  });
});

describe('fix-ci: the round cap', () => {
  const text = skillText('pr-kit', 'fix-ci');

  test('Guardrails and Do NOT state the same numeric cap', () => {
    expect(section(text, 'Guardrails', 'fix-ci')).toContain(
      '**Stop after three rounds, or two on the same check, whichever comes first.**',
    );
    expect(section(text, 'Do NOT', 'fix-ci')).toContain(
      'Do NOT exceed three rounds, or two on the same check',
    );
  });
});

// A timeout shows only in a run's annotations, not in --log-failed, and without
// --attempt both read the newest attempt (measured on 2026-11-16).
describe('fix-ci: a flake names its cause', () => {
  test('a pass on retry is read on the failed attempt, never retried to green', () => {
    const guardrails = section(skillText('pr-kit', 'fix-ci'), 'Guardrails', 'fix-ci');
    expect(guardrails).toContain('A pass on retry fixes nothing');
    expect(guardrails).toContain(
      '`gh run view <run-id> --attempt <n>` for its annotations, where a timeout shows only there',
    );
    expect(guardrails).toContain('`gh run view <run-id> --attempt <n> --log-failed`');
    expect(guardrails).toContain(
      'Never retry again, add sleeps, raise timeouts or skip the check to turn a flake green.',
    );
  });
});

// review-cycle grants a push only through act_on, and "fix CI" names none.
describe('fix-ci: the push question', () => {
  test('asks in its own words and grants the push from the answer', () => {
    expectAnchors(skillText('pr-kit', 'fix-ci'), 'fix-ci push', [
      [
        'before each push ask the user in your own words whether to push the branch, naming it, or, on a layer of a github/gh-stack stack, whether to push the stack',
        'asks',
      ],
      [
        'call act_on with their words, verbatim, as `quote`, and step `push` with the branch, or step `stack-push` on a stack layer',
        'grants',
      ],
      ["a grant covers one push, so ask again before a later round's", 'per push'],
    ]);
  });
  test('a job that may push does not stop to ask', () => {
    expect(skillText('pr-kit', 'fix-ci')).toContain(
      'Skip the question when the `mcp__review-cycle__status` tool reports `mayPush` true, as under the setting or a job started with `/pr-kit:do-epic <id>`',
    );
  });
});

// Nobody answers mid-run, so each of these is what keeps a job from stopping,
// guessing, or doing what only the user may.
describe('do-epic: a job runs to its report', () => {
  const text = skillText('pr-kit', 'do-epic');

  test('it starts only on the job the gate started', () => {
    expectAnchors(section(text, '1. Confirm the job', 'do-epic'), 'do-epic confirm', [
      ['`stopBefore.mandate.epic` must name the epic the user asked for.', 'the mandate check'],
      ['Stop, and ask the user to type `/pr-kit:do-epic <id>`', 'no job stops'],
      ['as when the user asked in words rather than typing the command', 'prose starts no job'],
      ['nothing reviews or gates the job. Stop and say so.', 'no gate stops'],
    ]);
    expectAnchors(text, 'do-epic trigger', [
      ['Use when the user types `/pr-kit:do-epic <id>`', 'the description names the typed command'],
      ['only from `/pr-kit:do-epic <id>`, never from the same words typed as prose', 'intro'],
    ]);
  });
  test('it acts on the tracker the repository shows', () => {
    expect(section(text, '1. Confirm the job', 'do-epic')).toContain(
      "**The tracker** is the one the repository shows: tm when it has a `.config/tm.toml`, its items Issues keyed like `CPL-12`; beads when it has a `.beads/` directory and no tm config. Each step below gives both trackers' commands; run only that tracker's. With neither, stop and say so.",
    );
  });
  test('the plan sees every item and records itself before anything is built', () => {
    expectAnchors(section(text, '2. Plan', 'do-epic'), 'do-epic plan', [
      ['--status open,in_progress,blocked --limit 0 --json', 'no 50-bead cutoff'],
      ['bd show <ids…> --json', 'where blockers are read'],
      // Given several ids, `bd dep list` leaves out each blocker's status (measured on 1.4.2).
      [
        'the `dependencies` its `bd show` lists with `dependency_type` `blocks`, each with its `status`',
        'only blocking dependencies order',
      ],
      ['tm list parent:<epic> --json', 'tm children'],
      ['with `type` `blocks` and `direction` `inward`', 'tm blockers'],
      ['and so is a tm Issue in `triage`', 'triage waits'],
      ['A tm Issue in `in_review` has shipped: it is not built again', 'shipped Issues stay out'],
      ['an item it blocks is left out until its pull request merges', 'unmerged blockers hold'],
      // Ship closes a bead when its pull request opens, and a dropped one closes with no commit.
      [
        'an item it blocks is left out while an open pull request closes that bead, and is in scope otherwise, whatever closed it',
        'shipped beads hold, dropped ones do not',
      ],
      ['gh pr list --state open --limit 200 --json number,body', 'what open pull requests close'],
      [
        'Done when every item in scope is in exactly one branch, every branch is a lane or one layer of one stack, and the plan is recorded on the epic.',
        'completion',
      ],
    ]);
  });
  test('branches build one after another, and stop when the job ends', () => {
    const build = section(text, '3. Build each branch', 'do-epic');
    expectAnchors(build, 'do-epic build', [
      [
        'Build lanes one after another, then each stack bottom up, all in this checkout',
        'sequential lanes',
      ],
      [
        'when the mandate is gone, the user ended the job, so stop building and go to the report',
        'job end',
      ],
      ['git stash push --include-untracked -m "do-epic <id>: <why>"', 'shelve keeps the work'],
      ['Every item that depends on a shelved item is shelved too', 'dependents shelve'],
      ['`bd update <id> --claim`, or `tm start <id>`', 'claim on either tracker'],
      ['tm release <id>\ntm move <id> todo', 'tm shelve gives the Issue back'],
      [
        '**A refusal stops the branch.** When the gate refuses a command, the job does not reshape it',
        'refusals are not reshaped',
      ],
      [
        "less the value last noted on the branch (at its previous commit or shelve, else 0, since the count is the checked-out branch's own)",
        'rounds per item',
      ],
      ['noting `roundsSinceCommit` as at a commit', 'a shelve notes rounds'],
    ]);
  });
  test('a stack ships from its top and fixes CI from its bottom, each on its own branch', () => {
    expectAnchors(section(text, '4. Ship', 'do-epic'), 'do-epic ship', [
      ['plus `as drafts` when the user asked for drafts', 'drafts on request'],
      // Adopting only built layers keeps a shelved, empty layer out of gh-stack's record.
      [
        '**A stack:** once every layer is built, adopt the layers that have commits, bottom first, then ship from the top layer.',
        'adopt built layers',
      ],
    ]);
    expect(section(text, '3. Build each branch', 'do-epic')).toContain(
      'The stack itself is made at Ship, from the layers that have commits.',
    );
    expectAnchors(section(text, '5. Get CI green', 'do-epic'), 'do-epic CI', [
      ['bottom layer first in a stack, check out its branch', 'order and branch'],
      ['git switch <headRefName>', 'the checkout'],
    ]);
  });
  test('fix-ci pushes a stack layer through gh stack', () => {
    expect(skillText('pr-kit', 'fix-ci')).toContain(
      'On a layer of a github/gh-stack stack (`gh stack view --json` lists the branch), push with `gh stack push` instead, after `gh stack rebase --upstack` when layers sit above it, each as its own command with nothing before it, not even a `cd`',
    );
  });
  test('the report carries every outcome', () => {
    expectAnchors(section(text, '6. Report', 'do-epic'), 'do-epic report', [
      ['Not shipped:', 'ship failures'],
      ['Shelved:', 'shelved items'],
      ['Left out of scope:', 'out-of-scope items'],
      ['Deferred findings and questions:', 'ledger'],
      ['Refusals:', 'refusals'],
      ['Review rounds: <per item, as noted at each commit>', 'rounds'],
    ]);
  });
  test('it never merges or asks', () => {
    expectAnchors(section(text, 'Do NOT', 'do-epic'), 'do-epic never', [
      [
        'Do NOT merge, arm auto-merge, mark a draft ready, release, push to the default branch, or force push without a lease.',
        'user-only steps',
      ],
      ['Do NOT stop to ask mid-run. A question goes in the report.', 'no mid-run asks'],
      ['Do NOT work on an item outside the epic', 'epic scope'],
      ['never `git checkout --` or `git reset --hard`', 'shelved work kept'],
    ]);
  });
});

describe('get-pr-comments: nothing open is dropped', () => {
  const text = skillText('pr-kit', 'get-pr-comments');
  const fences = shellFences(text, 'get-pr-comments');
  const threads = fences.find((f) => f.includes('reviewThreads'));
  const followUp = fences.find((f) => f.includes('PullRequestReviewThread'));

  test('Claude hands requested fixes to the policy and replies through review-cycle', () => {
    expectAnchors(text, 'get-pr-comments hand-off', [
      ['fix-vs-defer policy', 'requested fixes'],
      ['`mcp__review-cycle__reply`', 'guarded thread replies'],
      ['once the fix is pushed', 'reply timing'],
      ["a thread a person opened needs the user's request", 'human consent'],
    ]);
    expect(text).not.toContain('Stop after the summary');
  });

  test('Pullfrog checks cannot supply a review approval', () => {
    expectAnchors(text, 'Pullfrog approval', [
      ['run status and approval verdict as separate checks', 'check types'],
      ['Neither check proves PR approval', 'checks do not approve'],
      ['only from a submitted `APPROVED` review by `pullfrog[bot]`', 'review identity and state'],
      ['exclude dismissed approvals', 'withdrawn reviews'],
    ]);
  });

  test('the thread query pages the thread list', () => {
    // gh's --paginate needs an $endCursor variable fed back into `after`.
    expect(threads).toBeDefined();
    expectAnchors(threads ?? '', 'get-pr-comments threads', [
      ['gh api graphql --paginate --slurp', 'paginated query'],
      ['$endCursor:String', 'cursor variable'],
    ]);
    expect(threads).toMatch(
      /reviewThreads\(first:100,after:\$endCursor\)\{\s*pageInfo\{hasNextPage endCursor\}/,
    );
  });

  test('a thread with more comments is read to the end', () => {
    expect(followUp).toBeDefined();
    expectAnchors(followUp ?? '', 'get-pr-comments follow-up', [
      ['gh api graphql --paginate --slurp', 'paginated query'],
      ['$endCursor:String', 'cursor variable'],
      ['comments(first:50,after:$endCursor)', 'comments paged'],
    ]);
  });

  test('an outdated thread can still be located', () => {
    // `line` is null on an outdated comment.
    expect(threads).toContain('originalLine');
  });

  test('outdated but unresolved threads are reported, not skipped', () => {
    expectAnchors(text, 'get-pr-comments outdated', [
      ['Keep a thread that has `isOutdated` true and `isResolved` false.', 'outdated kept'],
      ['**Possibly stale — verify**', 'stale group'],
    ]);
    expect(section(text, 'Output', 'get-pr-comments')).toContain('Possibly stale — verify (N):');
    const outdated = atLeast(
      prose(text)
        .split(/(?<=[.!?])\s+/)
        .filter((sentence) => /outdated/i.test(sentence)),
      2,
      'sentences about outdated threads',
    );
    for (const sentence of outdated) {
      expect(sentence, sentence).not.toMatch(/\b(skip|drop|ignore|omit|exclude)/i);
    }
  });
});

describe('fix-merge-conflicts: markers and sides', () => {
  const text = skillText('pr-kit', 'fix-merge-conflicts');
  const finish = section(text, 'Finish', 'fix-merge-conflicts');
  const lines = fenceLines(shellFences(finish, 'fix-merge-conflicts Finish'));
  const markers = String.raw`-nE '^(<{7,}|\|{7,}|>{7,})( |$)|^={7,}$' -- ':/'`;

  test('the marker check covers the working tree, the index, and the whole repository', () => {
    for (const command of [
      'git diff --name-only --diff-filter=U',
      `git grep ${markers}`,
      `git grep --cached ${markers}`,
    ]) {
      expect(
        lines.some((line) => line.startsWith(command)),
        command,
      ).toBe(true);
    }
    expectAnchors(finish, 'fix-merge-conflicts markers', [
      ['All three commands must print nothing.', 'empty output'],
      ['An exit of 128 or a `fatal:` line means the search did not run', 'failed search'],
    ]);
  });

  test('no Finish fence falls back to git diff --check', () => {
    for (const fence of [...finish.matchAll(/^```\w*\n([\s\S]*?)^```$/gm)].map((m) => m[1])) {
      expect(fence).not.toMatch(/--cached\b.*--check|--check\b.*--cached/);
    }
  });

  test('conflicts without markers are resolved explicitly', () => {
    expectAnchors(finish, 'fix-merge-conflicts no markers', [
      ['Some conflicts leave no markers:', 'markerless conflicts'],
      [
        'take every path from `git diff --name-only --diff-filter=U` that has no text markers and decide it explicitly',
        'explicit decision',
      ],
      ['or drop the path with `git rm <path>`.', 'drop option'],
      ['which during a rebase is the upstream, not your commit.', 'rebase sides'],
      ['Name each choice in the report.', 'choices reported'],
      ['A submodule conflict is out of scope:', 'submodules out of scope'],
    ]);
  });

  test('a finished rebase is checked commit by commit', () => {
    expectAnchors(finish, 'fix-merge-conflicts range-diff', [
      ['`git range-diff --creation-factor=100 <upstream> ORIG_HEAD HEAD`', 'range-diff command'],
      ['(compare `git show <old>` with `git show <new>`)', 'pair fallback'],
      ['or as a `<` alone when it was dropped', 'dropped commit'],
      [
        'read each changed line and confirm the commit still does what it meant to',
        'every change confirmed',
      ],
    ]);
  });

  test('a rebase is detected before sides are picked', () => {
    expectAnchors(text, 'fix-merge-conflicts rebase', [
      [
        'check its first lines for `rebase in progress`, because a rebase swaps the sides',
        'rebase detected',
      ],
      [
        '| `git rebase <ref>` | `<ref>`, the upstream you are replaying onto | **your own commit** being replayed |',
        'sides table',
      ],
      [
        'During a rebase, `git checkout --theirs` keeps your work and `--ours` keeps the upstream.',
        'swapped checkout',
      ],
    ]);
  });
});

describe('ship: what it may do unasked', () => {
  const text = skillText('pr-kit', 'ship');

  test('each write runs alone, and a refusal is reported, not reshaped', () => {
    expectAnchors(text, 'ship writes', [
      [
        'Run every command that writes, pushes, or closes as its own Bash call.',
        'one write per call',
      ],
      ['a refusal is never retried in another shape: report it and stop.', 'refusals not reshaped'],
    ]);
  });
  test("the body's Review section comes from review-cycle's record of the branch", () => {
    expectAnchors(section(text, '6. Write the pull request', 'ship'), 'ship review', [
      [
        'call it with `branch: true` after the push and write the Review section from its `branch` field by the reference',
        'reads the branch',
      ],
      ['When `branch` holds an `error`, leave the section out and say why in the report.', 'error'],
      [
        "On the stack path, call it for each layer it writes, with `branch` set to that layer's name.",
        'each layer',
      ],
    ]);
  });
  test("the setting or the user's words, through act_on, publish", () => {
    expectAnchors(text, 'ship consent', [
      [
        "review-cycle's gate grants a step only through its `mcp__review-cycle__act_on` tool: a push or pull request runs when their stop-before setting allows it, and otherwise the gate refuses and names the step.",
        'setting or act_on',
      ],
      [
        'call act_on with the words of the user\'s message that ask for it ("ship it", "push it"), verbatim',
        'their request quoted',
      ],
      ['when act_on says their words do not cover it, ask them in your own words', 'then ask'],
    ]);
  });

  test('the report asks nothing where pr-watch will ask once the pull request is clean', () => {
    expectAnchors(section(text, '7. Report', 'ship'), 'ship report', [
      ["When pr-watch's `mcp__pr-watch__watches` tool exists, call it.", 'the check'],
      [
        'When its answer says of every pull request the report names that pr-watch wakes you to ask about its merge',
        'when',
      ],
      ['and none is a draft or a stack layer', 'not drafts or stacks'],
      ['ask nothing now', 'no question'],
      [
        'a yes given now could merge it before a reviewer the merge does not wait on has finished',
        'why',
      ],
      ['End the report by saying you will ask about merging once it is clean.', 'what it says'],
      ["Otherwise, when review-cycle's `mcp__review-cycle__act_on` tool exists", 'the fallback'],
    ]);
  });

  test('the report asks nothing about a merge already asked for', () => {
    expectAnchors(section(text, '7. Report', 'ship'), 'ship report', [
      ['A pull request whose merge the user already asked for', 'when'],
      ['gets no merge question', 'no question'],
      ['invoke `/pr-kit:merge` via the Skill tool, whose **Asked ahead of time** section', 'how'],
      [
        'When act_on says their words do not cover it, as when they named no pull request because none was open yet, ask once, naming it.',
        'refused words',
      ],
      ['The rest of this step is about the others.', 'the rest'],
    ]);
  });

  test('the report ends with the merge question, so a yes merges what it opened', () => {
    expectAnchors(section(text, '7. Report', 'ship'), 'ship report', [
      [
        'end the report by asking in your own words whether to merge, on a line of its own',
        'merge question',
      ],
      ["review-cycle grants a merge only from the user's answer", 'why'],
      [
        'Ask one question for every pull request the report names as opened or updated that is not a draft',
        'every pull request, no drafts',
      ],
      [
        "Name each as `<nameWithOwner>#<n>`, in the question and in act_on's `pulls`, a list",
        'the key, qualified pulls',
      ],
      ['call act_on with their words and step `merge`', 'granted from the answer'],
    ]);
  });

  test('merge, auto-merge, ready and draft wait for the user', () => {
    expectAnchors(text, 'ship asks', [
      [
        'Nothing here merges, arms auto-merge, or marks a draft ready unless the user asked for that in so many words.',
        'no unasked merge',
      ],
      ['Add `--draft` only when the user asked for a draft.', 'drafts on request'],
      ['When the user asked for auto-merge, arm it after creating', 'auto-merge on request'],
    ]);
  });

  test('a gh-stack stack opens each new layer under its own title, then submits', () => {
    const stack = section(text, 'Stack path', 'ship');
    expect(shellLines).toContain('gh stack view --json');
    const order = [
      'gh stack push',
      "gh pr create --base <layer below> --head <layer> --title '<title>' --body-file <file>",
      'gh stack submit --auto',
    ].map((line) => shellLines.indexOf(line));
    // Push, then open each layer under its own title, then link them.
    expect(order.every((at, i) => at !== -1 && (i === 0 || at > (order[i - 1] ?? -1)))).toBe(true);
    expect(shellLines.some((l) => l.includes('--open'))).toBe(false);
    expectAnchors(stack, 'ship stack', [
      [
        "write each new layer's title and body, by **Tracker items and pull requests** below, before its `gh pr create`",
        'titled before opening',
      ],
      [
        "add `--draft` to a new layer's `gh pr create` only when the user asked for drafts",
        'drafts on request',
      ],
      ["`submit` leaves every pull request's draft state as it is", 'drafts kept'],
      ['Merge nothing into a layer', 'no merge into layers'],
      [
        'read its output, since a diverged stack prints `Sync aborted` and exits 0',
        'sync read by output',
      ],
      [
        'any line starting `⚠` or `✗`, or a non-zero exit, ends the ship there',
        'submit read by output',
      ],
      [
        'only for a layer ship did not open: a pull request the user did not agree to, a draft titled from its commit or its branch name. Tell them, and ask whether to keep it',
        'stray submit PR reported',
      ],
      [
        'when a `gh pr create` fails, or the user says no to a question the gate asks after the push, stop before `submit`',
        'stop partway',
      ],
      [
        'that those pull requests are not in the stack until `gh stack submit --auto` runs, and which tracker items moved',
        'stop names what is left',
      ],
      [
        'run `gh pr list --head <layer> --state open --json number,baseRefName`: a layer it lists has its pull request, whatever the view says',
        'open pull request found',
      ],
      [
        "When that pull request's base is not the layer below, `submit` leaves it out of the stack, so set it first with `gh pr edit <number> --base <layer below>`",
        'open pull request rebased onto its layer',
      ],
      [
        "Run step 5's listing (`git log --format=%B <range>`), so each layer's pull request updates only what that layer finishes. Run its update, and step 6's session note with that layer's number, only once that layer's pull request is open",
        'tracker moves after the pull request',
      ],
      [
        'Once every new layer has its pull request, `gh stack submit --auto` finishes the ship',
        'stop says how to finish',
      ],
      [
        'on a no, offer to close it; on a yes, write its title and body by **Tracker items and pull requests**',
        'stray PR answered',
      ],
      ['and which pull requests are open but not in the stack', 'submit failure names unlinked'],
      [
        'When two or more layers have a pull request, the stack is linked only when a line starting `✓` says the stack was created, updated or linked, or is up to date',
        'linked only on the stack line',
      ],
      ['run `submit` only once every new layer has its pull request', 'submit after every layer'],
      [
        'put every `--title`, in `gh pr create` and `gh pr edit` alike, in single quotes',
        'titles quoted',
      ],
      [
        "A single quote in a title is written as `'\\''`, as in `--title 'fix(x): don'\\''t ask twice'`, never read back from a file",
        'a single quote escaped in place',
      ],
      ['`<layer below>` is the trunk for the bottom layer', 'bottom base'],
      ["open each new layer's pull request, bottom up,", 'bottom up'],
      [
        'ask the user as the refusal says, and grant it with act_on from their answer',
        'refusal asked',
      ],
      [
        'When any layer is new, the current one or one below it included, name every new layer',
        'every new layer asked',
      ],
      [
        'then end the reply with a question naming each, on a line of its own ("Ship `three` and `four`?"), since a bare yes is read against that last line alone. With review-cycle, when they answer, call `mcp__review-cycle__act_on` with their words, step `stack-submit`, and the new layers the question named as `branches`',
        'new layers asked by name, and granted by name',
      ],
      [
        "run `gh stack push`, each new layer's `gh pr create` and `gh stack submit` each as its own Bash call with nothing before it, not even a `cd`",
        'stack pushes run alone',
      ],
      [
        'offer `gh stack sync`, which rebases the stack onto the trunk and pushes it; run it as its own Bash call with nothing before it',
        'sync offered',
      ],
      ['name every new layer and ask before pushing', 'ask before pushing'],
      ['On a no, stop before pushing', 'stop on no'],
      ['return with `git checkout <branch>` whether they pass or fail', 'return to branch'],
      ["so each layer's pull request updates only what that layer finishes", 'per-layer updates'],
    ]);
    expect(text).toContain('one of its `branches` has `isCurrent: true`');
  });

  // Every fence of any tag or indent, plus inline code, so an unasked step
  // cannot hide outside a bash fence.
  const anyFenceLines = [...text.matchAll(/^[ \t]*```[\w-]*\n([\s\S]*?)^[ \t]*```$/gm)]
    .flatMap((m) => m[1].split('\n'))
    .map((line) => line.trim());
  const inlineCode = [...prose(text).matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);
  const shellLines = fenceLines(shellFences(text, 'ship')).map((line) => line.trim());

  test('no command merges, readies, forces, rebases, skips hooks or closes an issue', () => {
    const forbidden =
      /gh pr (merge|ready)\b|gh stack merge\b|gh issue close\b|--auto\b|--open\b|--no-verify\b|--force\b|(?<!no-)\brebase\b/;
    // gh-stack's `submit --auto` only skips its editor, and the rebases are only offered.
    const stacked = /^(gh stack submit( --auto)?|gh stack rebase (--no-trunk|--continue|--abort))$/;
    for (const line of [...anyFenceLines, ...inlineCode]) {
      if (!stacked.test(line)) expect(line).not.toMatch(forbidden);
    }
    for (const line of anyFenceLines) expect(line).not.toMatch(/--draft\b/);
  });

  test('it pushes the branch, never the default branch', () => {
    const pushes = [...anyFenceLines, ...inlineCode].filter((l) => /\bgit push\b/.test(l));
    expect(pushes).toEqual(['git push -u origin <branch>']);
  });

  test('every body goes through a file, on both paths', () => {
    const writes = anyFenceLines.filter(
      (l) => /^gh pr create\b/.test(l) || (/^gh pr edit\b/.test(l) && l.includes('--body')),
    );
    expect(writes.some((l) => l.startsWith('gh pr create'))).toBe(true);
    expect(writes.some((l) => l.startsWith('gh pr edit'))).toBe(true);
    for (const line of writes) expect(line).toContain('--body-file <file>');
  });

  test('every title is single-quoted, on both paths', () => {
    const titled = anyFenceLines.filter((l) => l.includes('--title'));
    expect(titled.length).toBeGreaterThanOrEqual(3);
    for (const line of titled) expect(line).toContain("--title '<title>'");
  });

  test('orientation fetches every field the stops read', () => {
    const fields = jsonFields(shellFences(text, 'ship'));
    for (const field of ['owner', 'viewerPermission', 'defaultBranchRef', 'isFork', 'state']) {
      expect(fields.has(field), field).toBe(true);
    }
  });

  test('it stops on branches and repositories that are not its to ship', () => {
    expectAnchors(text, 'ship stops', [
      ['stop when the current branch is the default branch', 'default branch'],
      [
        '(`version-packages`, `*/version-packages`, `changeset-release/*`, `renovate/*`, `dependabot/*`), or the work is a `chore(release)` change.',
        'bot and release branches',
      ],
      [
        "proceed when the owner is the user's own login or `viewerPermission` is `ADMIN` or `MAINTAIN`, and `isFork` is false, since a fork's pull request goes to someone else's project. Otherwise stop before pushing",
        'ownership and forks',
      ],
      [
        'It may be `main`, `master`, or anything else; use what it says.',
        'default read, not assumed',
      ],
    ]);
  });

  test('the path follows the request and the pull request state', () => {
    expectAnchors(text, 'ship path', [
      [
        'the **publish** path on "ship it". On "push it" there is nothing to update, so ask whether to publish.',
        'publish on ship it',
      ],
      ['gh pr view --json number,url,state,isDraft,title,body,headRefOid,closedAt', 'pr fields'],
      ['A merged or closed one: stop and ask, unless the name was reused', 'closed pr stops'],
      ['the branch is no stack layer', 'stack layers excluded'],
      [
        '`git merge-base --is-ancestor <headRefOid> HEAD` exits other than 0 (1, or 128 when that commit is not here)',
        'reuse by ancestry',
      ],
      ["was authored after the pull request's `closedAt`", 'reuse by date'],
      [
        '`gh pr list --head <name> --state all` lists no pull request for, and use it as `<branch>` from here on',
        'fresh name',
      ],
      ['Say so in the report, and go on as for no pull request found', 'rename reported'],
      ['on "push it", ask whether to publish before renaming.', 'push it asks'],
      ['Any other failure of `gh pr view`: stop and show it.', 'other failures stop'],
    ]);
  });

  test('leftover work is committed, then what the push publishes is reviewed, then checked', () => {
    expectAnchors(text, 'ship leftover', [
      [
        'lists `uncovered` paths, invoke `/review-cycle:review` via the Skill tool',
        'review what the push publishes',
      ],
      ['Without review-cycle, show the user the diff and wait for their OK.', 'user OK fallback'],
      ['Never bypass hooks.', 'hooks kept'],
    ]);
    expect(text.indexOf('## 2. Commit leftover work')).toBeLessThan(text.indexOf('## 3. Check'));
  });

  test('the branch is brought current by merging, never rebasing', () => {
    expectAnchors(text, 'ship current', [
      ['by merging, since rebasing a pushed branch would force a force-push', 'merge, not rebase'],
      [
        'offer `/pr-kit:fix-merge-conflicts`, or `git merge --abort` to back out.',
        'conflicts offered',
      ],
    ]);
    expect(shellLines).toContain('git merge origin/<default>');
  });

  test('checks gate the ship, and Verification comes from their output', () => {
    expectAnchors(text, 'ship checks', [
      ["Then run the project's full checks", 'full checks'],
      ['Run each check unpiped and read its exit code', 'exit codes read'],
      ['On any failure, stop and show its output; shipping waits for a fix.', 'failure stops'],
      [
        "the body's Verification section is written from these, not from memory.",
        'verification from output',
      ],
      ["step 3's runs replace their own results in Verification", 'verification source'],
    ]);
  });

  test('a full run already seen on the same tree is reused, and nothing else is', () => {
    expectAnchors(text, 'ship reuse', [
      [
        'skip the run only when this conversation saw the same full set of checks pass on the tree now at HEAD, and the merge above brought nothing in.',
        'same full run',
      ],
      [
        'The tree is the same when `git status --porcelain` is empty and `git rev-parse HEAD^{tree}` prints the tree recorded when that run passed',
        'tree comparison',
      ],
      [
        'A partial run, a run on another tree, or one whose tree was not recorded counts as none.',
        'partial runs excluded',
      ],
      ['Verification then quotes that run and says it was reused.', 'reuse reported'],
      ['On the stack path nothing is reused', 'no reuse on stacks'],
      ['is named in Verification as left to CI.', 'left to CI'],
    ]);
  });

  test('each tracker updates only its own finished items, with its own commands', () => {
    expectAnchors(text, 'ship updates', [
      [
        'a `Refs` item only when this branch completes it, such as the bead the work was started for. Every other `Refs` item stays a `Refs` line, open.',
        'finished items only',
      ],
      [
        "Run each tracker's update only once step 6 has the pull request open, so a refused or failed `gh pr create` leaves no item closed. Each tracker the repository shows acts only on its own items, and on the update path only on items the publish did not:",
        'own ids only',
      ],
      ['- **beads** (a `.beads/` directory), on beads ids:', 'beads on its ids'],
      ['tm move <id> in_review', 'tm: in review at ship'],
      ["leave it to its tracker's own integration, and say so in the report", 'others left'],
    ]);
    // A command named in a project's AGENTS.md is not an override: a quick
    // reference's bare `bd close <id>` would drop the reason.
    const step5 = text.slice(text.indexOf('## 5. '), text.indexOf('## 6. '));
    expect(step5).toContain('tm move <id> in_review');
    expect(step5).not.toMatch(/AGENTS\.md|CLAUDE\.md/);
    expect([...anyFenceLines, ...inlineCode].filter((l) => /\bclose\b/.test(l))).toEqual([
      'bd close <id> --reason "<one line: what shipped>"',
    ]);
  });

  test('each updated item notes the pull request and the session that shipped it', () => {
    expectAnchors(text, 'ship session note', [
      [
        'when step 5 updated items in this run and `echo "$CLAUDE_CODE_SESSION_ID"` prints an ID',
        'only with a session',
      ],
      [
        'bd note <id> "shipped in #<number> from session $CLAUDE_CODE_SESSION_ID (claude -r $CLAUDE_CODE_SESSION_ID)"',
        'note command',
      ],
      [
        'tm comment <id> "shipped in #<number> from session $CLAUDE_CODE_SESSION_ID (claude -r $CLAUDE_CODE_SESSION_ID)"',
        'tm note command',
      ],
      ["with its tracker's note command", 'tracker note'],
      ['then push the task graph again when step 5 pushed it', 'graph pushed after'],
      ["and step 6's session note with that layer's number", 'per layer'],
    ]);
  });

  test('the task graph is pushed only when a remote exists', () => {
    expect(text).toMatch(/bd dolt remote list\n\s*bd dolt push/);
    expect(text).toContain(
      'When `bd dolt remote list` lists nothing, skip the push and say so in the report',
    );
  });

  test('the branch is pushed before any item is closed', () => {
    expect(text).toMatch(/## 4\. Push[\s\S]*## 5\. Update finished tracker items/);
    expect(text).toContain('A refused push ends the ship here, before any item is closed.');
    expect(text).not.toContain('reopen');
  });

  test('an update with nothing to push still revises the body', () => {
    expectAnchors(text, 'ship no push', [
      [
        "when `git rev-parse HEAD` prints the pull request's head, read again now with `gh pr view <number> --json headRefOid --jq .headRefOid`, there is nothing to push: skip the push and go on, so the body is still revised for the branch.",
        'skip push, keep body',
      ],
      ['a branch behind its pull request included, pushes', 'behind still pushes'],
    ]);
  });

  test('the body follows the repository template, then the reference, without attribution', () => {
    const step = section(text, '6. Write the pull request', 'ship');
    expectAnchors(step, 'ship body', [
      ['/reference/pr-body.md` and write the title and body by it.', 'reference read'],
      [
        "read every file or directory the `find` lists; it sets the headings. Fill its headings and handle its comments by the reference's rules.",
        'template headings',
      ],
      ['and ask when none clearly fits.', 'ask on unclear template'],
      ['run its linter on the title before using it', 'title linted'],
      ['`mcp__review-cycle__ledger`', 'ledger read'],
      ["entries dated on or after the branch's first commit", 'branch entries only'],
      [
        "**Attribution:** none, unless the repository's template or contribution guide asks for disclosure, or the user does.",
        'no attribution',
      ],
    ]);
    expectAnchors(lineStarting(step, '**Update path:** revise'), 'ship update path', [
      ['so it covers the whole branch rather than gaining an appended note', 'whole-branch body'],
      ["revise the body by the reference's **Revising a body**", 'revised in place'],
    ]);
    expectAnchors(section(text, 'Stack path', 'ship'), 'ship stack path', [
      [
        "A layer that already has a pull request is revised by the reference's **Revising a body**:\n\n```bash\ngh pr edit",
        'a layer revised in place',
      ],
      [
        "Name in the report every other layer whose commits the push changed: its Verification is from before the push. For each layer you write, over that layer's range alone:",
        'untouched layers named',
      ],
    ]);
    expectAnchors(section(text, '7. Report', 'ship'), 'ship report', [
      ['what **Revising a body** says to tell the user', 'removed lines reported'],
    ]);
    // Fenced, because a model runs fenced commands but skipped the same step as a bullet.
    expect(shellLines).toContain(
      "find .github . docs -maxdepth 1 -iname 'pull_request_template*' 2>/dev/null || true",
    );
    expect(shellLines).toContain('gh pr list --state merged --limit 20 --json title');
  });

  test('the description names the phrases that ship', () => {
    const front = text.split('\n---\n', 1)[0];
    for (const phrase of ['"ship it"', '"let\'s ship"', '"ship"', '"push it"']) {
      expect(front).toContain(phrase);
    }
    // Loaded with every session's skill list, so it states the order the body runs.
    expect(front).toContain("pushes, updates the branch's finished tracker items");
  });
});

describe('ship: the pull request body reference', () => {
  const body = readFileSync(path.join(PR_KIT, 'reference', 'pr-body.md'), 'utf8');
  const rules = section(body, 'Rules', 'pr-body.md');
  // The template's own fenced headings would end section() early.
  const template = body.slice(body.indexOf('\n## Template\n'), body.indexOf('\n## Rules\n'));

  test('a repository template takes priority', () => {
    expect(body).toContain("A repository's own `PULL_REQUEST_TEMPLATE.md` takes priority");
    expectAnchors(lineStarting(body, 'The default title and body'), 'repository template', [
      ['write each of its sections by the rules below', 'rules apply to its sections'],
      [
        'Follow its comments on what to write and which sections to drop, one that covers the whole file included ("remove empty sections"), then remove them.',
        'its comments win',
      ],
      ['Keep every heading and required block they do not say to drop.', 'the rest is kept'],
    ]);
  });

  test('verification ticks only what was seen to pass', () => {
    expectAnchors(lineStarting(rules, '- **Verification:**'), 'verification', [
      [
        "Tick a box only for a check you saw pass on the branch as it is now, or on its stack's top layer",
        'seen passing',
      ],
      ['leave the rest unticked and say what remains', 'the rest unticked'],
      [
        'Give each skipped or deferred check its own line, with when it will run or that nothing is set to run it.',
        'skipped checks named',
      ],
    ]);
  });

  test('revising a body changes only what can be replaced', () => {
    const revising = section(body, 'Revising a body', 'pr-body.md');
    expectAnchors(revising, 'revising', [
      ['Where this and the rules above disagree, this wins.', 'outranks the rules'],
      ['Start from the current body', 'starts from the body'],
      ['change only the words you can replace', 'changes only what it can replace'],
      ['so do not guess either', 'no guess at author or commit'],
    ]);
    const bullets: [start: string, rules: string[]][] = [
      [
        '- **What you can write again** (the lead, Changes, Release, Review focus and Known issues from the branch; Review from what review-cycle records now):',
        [
          'write those words again. A line or a detail in them that the source could not have given you stays',
        ],
      ],
      [
        "- **A check's result:**",
        [
          'replace it with a run you made',
          'One you did not run again keeps its words and its tick',
          'when you know commits came after it, say so beside it',
        ],
      ],
      [
        '- **Everything else**',
        [
          'stays word for word where it is: notes, risks, credits, links, screenshots, and `Closes` and `Refs` lines, which end the body.',
          'Add a `Closes` line there for each item the branch now finishes, in place of its `Refs` line if it has one.',
          'Remove a line only when the branch contradicts it.',
        ],
      ],
      ['- **Before publishing,**', ['read the current body again and fold in any edit made since']],
      [
        '- **Tell the user**',
        [
          'each line or detail you removed, with why, and each result or Review entry you kept without checking it again',
        ],
      ],
    ];
    for (const [start, wanted] of bullets) {
      const line = lineStarting(revising, start);
      expectAnchors(
        line,
        start,
        wanted.map((rule) => [rule, rule]),
      );
    }
  });

  test('the template carries the sections a reader relies on', () => {
    for (const heading of [
      '## Changes',
      '## Verification',
      '## Review',
      '## Known issues',
      'Closes <id>',
    ]) {
      expect(template).toContain(heading);
    }
  });

  test('the rules that keep the squash commit honest and short', () => {
    expectAnchors(rules, 'pr-body rules', [
      [
        '**Verification:** the checks that ran for this pull request and what they printed. Never a check that was only configured',
        'verification ran',
      ],
      [
        "**Leave out:** the story of how review went, which the Review section's figures replace, conversation history, screenshots, and agent attribution.",
        'leave out',
      ],
      [
        "**Review:** what review-cycle recorded for the branch, from its status tool's `branch` field",
        'review source',
      ],
      [
        'It opens `Recorded by review-cycle:`, since only reviews run on this machine are recorded.',
        'local record',
      ],
      ['leaving out any the cycle did not record rather than writing zero', 'no invented zero'],
      [
        'With no kept cycle, one line: `Reviewed in <rounds> rounds before push.`; with no rounds either, leave the section out.',
        'rounds fallback',
      ],
      ['**Lines:** one line per bullet.', 'one line per bullet'],
      [
        "**Closes:** one line per work item the branch finishes, in the tracker's own format",
        'closes finished items',
      ],
      ['A related item the branch leaves open gets a `Refs` line instead.', 'refs for open items'],
      ['or a question stays open', 'open questions'],
      ["**Title:** the repository's convention", 'title convention'],
    ]);
  });
});

describe('release-check: reads, never releases', () => {
  const text = skillText('pr-kit', 'release-check');
  const lines = fenceLines(shellFences(text, 'release-check')).map((line) => line.trim());

  test('runs no command that merges, edits, pushes or checks out', () => {
    const writes =
      /\bgh pr (merge|edit|ready|close|comment|review)\b|\bgh stack merge\b|\bgit (push|checkout|switch|commit)\b/;
    expect(atLeast(lines, 5, 'release-check shell lines').filter((l) => writes.test(l))).toEqual(
      [],
    );
  });

  test('says merging is the release and the user’s ask, and where a note is fixed', () => {
    expectAnchors(text, 'release-check', [
      ['It never merges, edits the pull request, pushes, or changes a bump file.', 'report-only'],
      ["Merging is the user's ask: name it, and stop.", 'no merge offer'],
      [
        'A finding is fixed by editing the bump file on the base branch, in its own pull request',
        'fix goes to the bump file',
      ],
      ["Never edit the release pull request's branch", 'rebuilt branch'],
    ]);
  });
});

describe("merge: the grant comes from the user's words", () => {
  test('quotes the request with act_on, and asks when it does not cover the merge', () => {
    expectAnchors(skillText('pr-kit', 'merge'), 'merge grant', [
      [
        "review-cycle's gate grants a merge only through its `mcp__review-cycle__act_on` tool: a merge runs when their stop-before setting is `release`, and otherwise needs a grant.",
        'setting or act_on',
      ],
      [
        "call act_on with the words of the user's message that ask for the merge, verbatim, as `quote`, when no stop word in it (wait, not yet, hold, don't) is about the merge, and the step (`merge` with the pull requests as `pulls`, a list)",
        'the key',
      ],
      [
        'when act_on says their words do not cover it, ask them in your own words, end your turn',
        'then ask',
      ],
      [
        'Merging the version pull request is a release, which the user must name, whatever the setting: grant it as step `release` with the pull request in `pulls`.',
        'release named',
      ],
      [
        'a bare "yes", or the number alone, takes what it grants from that last line',
        'question last',
      ],
    ]);
  });
});

describe('merge: tracker items close once merged', () => {
  test('tm closes merged items once the default branch is current', () => {
    expectAnchors(skillText('pr-kit', 'merge'), 'merge closes', [
      [
        'in a repository with a `.config/tm.toml`, close the tm items the merge finished',
        'tm only',
      ],
      ['once the default branch is current, run `tm git scan`', 'after the pull'],
      ['A tracker ship already closed, such as beads, needs nothing here.', 'beads untouched'],
    ]);
  });
});

describe('merge: only what was asked, and a stack as one', () => {
  const text = skillText('pr-kit', 'merge');
  const stack = section(text, 'Stack', 'merge');
  const lines = fenceLines(shellFences(text, 'merge')).map((line) => line.trim());
  const stackLines = fenceLines(shellFences(stack, 'merge Stack')).map((line) => line.trim());

  test('each write runs alone, and a refusal is reported, not reshaped', () => {
    expectAnchors(text, 'merge writes', [
      ['Run every command that writes as its own Bash call.', 'one write per call'],
      ['a refusal is never retried in another shape', 'refusals not reshaped'],
    ]);
  });

  test('after a merge it watches the release pull request, and never offers its merge', () => {
    expectAnchors(text, 'merge release watch', [
      [
        "When pr-watch's watch tool exists and the repository has an open release pull request",
        'watch condition',
      ],
      ['`gh pr list --state open --json number,headRefName`', 'open pr list'],
      [
        'is `version-packages`, ends in `/version-packages`, or starts with `changeset-release/`',
        'release branch names',
      ],
      ['call the tool on it without `wake`', 'no wake'],
      [
        "Never offer or run its merge: merging it is the release, and stays the user's ask.",
        'release merge is user-only',
      ],
    ]);
  });

  test('the question names each pull request by its number, and ends the reply', () => {
    expect(text).toContain(
      'Name each pull request in the question by its number ("merge #41 and #42?"), one in another repository than the session\'s as `owner/name#n`, and end your reply on it',
    );
  });

  test('it merges only on an ask, and adds --auto or --admin only when asked', () => {
    expectAnchors(text, 'merge asks', [
      ['this skill runs only on an explicit ask, never offers a merge itself', 'explicit ask'],
      [
        'arms auto-merge (`--auto`) only when the user asked for auto-merge by name',
        'auto on request',
      ],
      ['Pass `--admin` only when the user asked for it in so many words.', 'admin on request'],
    ]);
    for (const line of lines) expect(line).not.toMatch(/--auto\b|--admin\b/);
  });

  test('a merge asked for ahead of time is recorded, waited for and asked about once', () => {
    expect(text).toContain('follows **Asked ahead of time**, below');
    expect(stack).toContain('a request to merge it once ready follows **Asked ahead of time**');
    expectAnchors(section(text, 'Asked ahead of time', 'merge'), 'merge ahead', [
      // act_on takes only the latest message, so an answer such as "squash" would replace the ask.
      [
        'Call act_on at once, as above, with only the pull requests they named, before you ask anything: it takes only their latest message',
        'recorded first',
      ],
      ["Run step 1's reads and ask what they raise while the user is here", 'questions next'],
      ['a version pull request, whose merge is a release they must name', 'release named'],
      ['takes its own act_on', 'wider answers granted'],
      ['Not mergeable yet is no stop here: say what holds it, and wait.', 'waits on stops'],
      ['run `gh pr checks <number> --repo <owner/name> --watch` in the background', 'check wait'],
      // On #604 the jobs behind `needs` were created only as the ones before them finished.
      [
        'read `headRefOid` again, then every run on it, `gh run list --repo <owner/name> --commit <headRefOid> --limit 200 --json databaseId,name,status,conclusion`, then `gh pr checks <number> --repo <owner/name> --json name,bucket`, in that order',
        'runs before checks, so a job that starts between the reads is not missed',
      ],
      [
        'The checks are done when every run is `completed` and the checks list some and none is `pending`, and when any is `fail` or `cancel`, name it and ask.',
        'checks done',
      ],
      // A run held for approval, or that never started, reads `completed` with no job run.
      [
        "A run that is `waiting`, or concluded `action_required`, waits for someone's approval, and one concluded `failure` or `startup_failure`, and not passed since, may have run no job, as from a broken workflow file; the checks may show neither: name it and ask.",
        'runs that ran nothing',
      ],
      ['While any other is unfinished, run `gh run watch <run-id>', 'jobs still to come'],
      ['in the background, then read all three again.', 'read after the wait'],
      // Until a new pull request's checks start, GitHub can call it ready and gh finds none.
      ['`no checks reported` means they may not have started', 'no checks is not green'],
      [
        'a pull request GitHub calls ready right after a push proves nothing about them',
        'ready early',
      ],
      [
        'On that, or an error from `gh`, run it again after a minute; when it repeats, tell the user and ask',
        'retry',
      ],
      [
        "call pr-watch's `watch` tool on each with `wake`, even one you opened, and again after a resume",
        'wake',
      ],
      [
        'when its answer says waking is off, tell the user you will not hear when it is ready',
        'waking off told',
      ],
      [
        'Once what they said to wait for has happened and nothing is left to do on it (no review thread unanswered, no fix unpushed)',
        'their condition',
      ],
      [
        'read step 1 once more and merge without asking again: the grant still stands, so act_on is not called again',
        'no second question',
      ],
      [
        'Ask instead when someone else has pushed to it since they asked, when a check has failed and not passed since, or when merging it takes stack layers they did not name.',
        'what asks again',
      ],
      ['Ask about the merge nowhere else', 'asked once'],
    ]);
    expect(stack).toContain(
      "Unless the user's setting merges unasked, or they already named every layer of it, ask once",
    );
    expectAnchors(text, 'merge auto', [
      ['Add `--auto` when the user asked for auto-merge by name.', 'when'],
      [
        'go on to step 2 past them, though a draft, a conflict or a failed check still stops it',
        'stops',
      ],
    ]);
  });

  test('a stack layer merges with gh stack merge, never gh pr merge', () => {
    expect(text).toContain('Any stack it lists makes this a stack merge');
    expect(stackLines).toContain('gh stack merge <number> --yes --<method>');
    for (const line of stackLines) expect(line).not.toMatch(/gh pr merge\b/);
    expect(lines.filter((line) => /gh (pr|stack) merge\b/.test(line))).toEqual([
      'gh pr merge <number> --<method> --delete-branch',
      'gh stack merge <number> --yes --<method>',
    ]);
  });

  test('a pull request merges only when it is ready, and a stack only when every layer is', () => {
    expect(lines).toContain(
      'gh pr view <number> --json number,state,isDraft,mergeStateStatus,baseRefName,headRefName,headRefOid,url',
    );
    expect(lines).toContain("gh api -X GET 'repos/{owner}/{repo}/stacks' -f pull_request=<number>");
    expectAnchors(text, 'merge ready', [
      ['the stacks call answers `[]` for a pull request in no stack', 'no-stack answer'],
      [
        'stop and say why when `state` is not `OPEN`, `isDraft` is true, or `mergeStateStatus` is `BLOCKED`, `BEHIND` or `DIRTY`',
        'state stops',
      ],
      [
        'For `BEHIND` against the default branch, offer "push it" from a checkout of `headRefName`',
        'behind offers push it',
      ],
      [
        '`UNSTABLE` means a check has not passed: one that failed, or one still running.',
        'unstable meaning',
      ],
      ['`gh pr checks <number> --json name,bucket`', 'all checks read'],
      ['`gh pr checks <number> --required --json name,bucket`', 'required checks read'],
      ['Ignore `pass` and `skipping`.', 'passing ignored'],
      ['When any is `fail` or `cancel`, name it and ask before merging.', 'failures ask'],
      [
        'When the others are `pending`, at least one check is required and every required check is `pass` or `skipping`, merge, and name the pending ones in the report as still running',
        'pending non-required merge',
      ],
      [
        'when none is required the second exits 1 with `no required checks reported`, which means no check is required',
        'no required checks exit',
      ],
      [
        'When no check is required, or a required one is pending, name the pending ones and ask.',
        'pending required asks',
      ],
      ['would merge it into the layer below, not into the trunk', 'unlinked layer'],
      [
        'running the same `gh pr list` for each listed branch until it lists none',
        'layers walked up',
      ],
      [
        "Merge nothing: name them, and give the user the command to link them, to run in their own terminal: this pull request's number, then each one above it (`! gh stack link <number> <number above>…`)",
        'link command given',
      ],
      [
        'when this stop already named them earlier in the conversation and the user asks again to merge this one, merge it by step 2.',
        'repeat ask merges',
      ],
    ]);
    expect(lines).toContain(
      'gh pr list --base <headRefName> --state open --json number,headRefName',
    );
    expect(stack).toContain('apply its stops to each');
  });

  test('the set is named, and the number is checked against stack numbers', () => {
    expectAnchors(stack, 'merge stack set', [
      ['an unmerged one has `merged_at: null`', 'unmerged layers'],
      ['naming every one ("merge #41 and #42?"), and end the turn', 'set named'],
      [
        'call act_on with their words and step `merge`, every layer of the set in `pulls`',
        'set granted',
      ],
      ["reads a bare number as a stack's number first", 'stack number first'],
      ['For "merge the stack", pass the stack\'s own `number`', 'stack number passed'],
      ['must fail with `HTTP 404`', 'number check'],
      ['run `gh stack merge` with no number in their own terminal', 'no-number merge'],
      ['where it cannot prompt it merges the whole stack', 'whole stack'],
      ['A stack takes no `--auto` and no `--admin`', 'no auto or admin'],
      ['Run it as its own Bash call with nothing before it, not even a `cd`', 'runs alone'],
    ]);
  });

  test('a refusal is reported in its own words, and the report says what landed', () => {
    expectAnchors(text, 'merge report', [
      ['report its words and stop, or ask the user as it says', 'refusal words'],
      ['`gh pr view <number> --json mergeCommit,mergedAt`', 'landed check'],
      ["is the top pull request of the set, never the stack's number", 'top pull request'],
      ['say so rather than report it merged', 'no false merged'],
    ]);
  });

  test('sync is offered, not run, and read by its output, not its exit code', () => {
    for (const line of lines) expect(line).not.toMatch(/gh stack sync\b/);
    expectAnchors(stack, 'merge sync', [
      ['offer it rather than run it', 'offered'],
      [
        'When the user agrees, run it as its own Bash call with nothing before it, not even a `cd`',
        'runs alone',
      ],
      [
        'read its output, not its exit code: a diverged stack prints `Sync aborted` and exits 0',
        'read by output',
      ],
      ['so report that', 'reported'],
      [
        "(`gh stack modify`, `gh stack switch`) only from the user's own terminal",
        'user-terminal commands',
      ],
    ]);
  });

  test("the method is the repository's, asked when it allows several", () => {
    expect(lines).toContain(
      'gh repo view --json squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed,deleteBranchOnMerge,defaultBranchRef',
    );
    expect(text).toContain('When several are allowed and the user named none, ask once which.');
  });
});

describe('every skill', () => {
  test('every <field> placeholder is fetched by a --json query in the same skill', () => {
    // A camelCase placeholder is a gh JSON field; filling one the skill never
    // fetched means the model invents the value.
    let checked = 0;
    for (const skill of prKitSkills()) {
      const text = skillText('pr-kit', skill);
      const fields = jsonFields(shellFences(text, skill));
      for (const [, name] of text.matchAll(/<([a-z]+[A-Z]\w*)(?:\.\w+)?>/g)) {
        checked += 1;
        expect(fields.has(name), `${skill}: <${name}> is never fetched`).toBe(true);
      }
    }
    expect(checked, 'field placeholders found').toBeGreaterThan(0);
  });

  test("the README's gh claim matches the skills that call gh", () => {
    const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
    const skills = prKitSkills();
    const withGh = skills.filter((skill) =>
      shellFences(skillText('pr-kit', skill), skill).some((f) => /^\s*gh /m.test(f)),
    );
    const requirement = readFileSync(path.join(PR_KIT, 'README.md'), 'utf8')
      .split('\n')
      .find((line) => line.includes('**GitHub CLI (`gh`)**'));
    expect(requirement).toBeDefined();
    expect(requirement).toContain(`${words[withGh.length]} of the ${words[skills.length]} skills`);
    for (const skill of skills) {
      const local = `\`${skill}\` is purely local`;
      if (withGh.includes(skill)) expect(requirement).not.toContain(local);
      else expect(requirement).toContain(local);
    }
  });
});
