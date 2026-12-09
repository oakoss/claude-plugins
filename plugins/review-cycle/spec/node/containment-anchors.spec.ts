// Prose anchors for the review cycle's contracts. Every measuring reviewer
// works in a private mktemp -d — never a shared session scratchpad — names that
// directory in its report, and no agent the cycle spawns may reshape a command
// to slip past a guard.
//
// Two measured incidents motivate the containment anchors: a reviewer's copy mutated
// mid-run by a sibling agent sharing the session scratchpad, and a reviewer
// that ran another agent's script by accident and received a results matrix it
// had not authored. Like execution-receipt.spec.ts, this checks the instruction
// is present, not that an agent obeys it at runtime — it catches a partial
// revert and an agent that never joined the contract. An anchor kept verbatim
// but contradicted by surrounding prose still passes; that is the inherent
// limit of prose anchoring.
//
// `cleanup.md` edits the target by design, so it carries only the never-evade
// rule, not the private-workdir requirement.

import {
  copyFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, expect, test } from 'vitest';

import {
  AGENTS_DIR,
  expectAnchors,
  listAgents,
  phase,
  REPO_ROOT,
  section as h2Section,
  skillText,
  type Anchor,
} from './agents';

const REVIEW_SKILL = path.join(REPO_ROOT, 'plugins/review-cycle/skills/review/SKILL.md');
const CLEANUP_AGENT = path.join(AGENTS_DIR, 'cleanup.md');

const PRIVATE_DIR_ANCHOR = 'mktemp -d';
const SHARED_SCRATCHPAD_ANCHOR = 'never a shared session scratchpad';
const NAME_DIR_ANCHOR = /name that directory in your report/i;
const WRITE_NOWHERE_ANCHOR = /write nowhere outside it/i;
const EVADE_ANCHOR = 'slip past a guard';
// A reviewer once symlinked node_modules into its copy, and an install emptied
// the target's; another ran git from an unset directory and created ~/.git.
const NO_SYMLINK_ANCHOR = 'never symlink anything from the target';
// The plugin's copy gives a leg node_modules and its own git directory, so it
// can run the project's checks without an install or a write to the target.
const COPY_ANCHOR = 'scripts/copy-tree.sh <PROJECT_ROOT> <dir>/tree';
const NO_INSTALL_ANCHOR = 'no package-manager install';
// pnpm 12 installs before `pnpm <script>` or `pnpm exec` in a copy without
// node_modules, running lefthook's postinstall there.
const BY_PATH_ANCHOR = "the project's tools by path";
// A copy's untrusted mise config made cargo's wrapper fail; a leg that then ran
// ~/.cargo/bin/cargo built outside mbx's cache and filled the disk.
const WRAPPER_ANCHOR = /a failing wrapper is reported|when its wrapper fails, report that/;
const SCRIPT_DIR_ANCHOR = /set -u.*cd <dir> &&`? before any git command/;
// Claude Code stops to ask about an rm whose path a variable starts, even under
// set -u; its own fix guards every variable in the path with :?.
const RM_PATH_ANCHOR = /rm`? guards every variable in its path, as in `?"?\$\{DIR:\?\}\/…/;
const SCRIPT_GIT_ANCHOR =
  'a script never runs git anywhere but your copy or the target you were given';
// A leg whose mktemp -d failed under `;` wrote its files into the target.
const MKTEMP_FAIL_ANCHOR =
  'Make it with `D=$(mktemp -d …) && cd "$D" && …`: when `mktemp` fails, stop and say so, never carry on in the current directory or a fixed path such as `/tmp/x`.';
// A leg's plugin install once landed in the user's own config.
const OWN_STATE_ANCHOR =
  "Write and edit files there with Edit or Write, not an interpreter or `sed -i`, and run any `claude plugin install` as `cd <your dir> && CLAUDE_CONFIG_DIR=<your dir>/claude claude plugin install …`, so Claude Code's own state stays in it too.";
// The Bash tool resets the directory and drops `$D` between calls.
const SPELL_PATH_ANCHOR =
  'Spell the path out in every command: the Bash tool keeps neither the directory nor `$D` from one call to the next.';
// Legs once declined a remote fixture with nothing to reason from, and one ran
// an uncleared project command.
const BEYOND_FS_ANCHOR =
  "Outside the filesystem, read-only remote calls such as `gh pr view`, `gh api` sent as a GET (a `-f` or `-F` field makes it a POST unless you pass `-X GET`) or `git ls-remote` are allowed, and your report lists each one; the project's own checks (test, lint, typecheck) run in your copy, never in the target; and you never create anything remote (a repository, pull request, release, or push) or cause any other side effect. A finding that needs one is reported as a question naming what it would test, for the user to decide.";

// A floor, not a count: the per-file loop catches one dropping out; this only
// catches the enumeration collapsing.
const AGENT_FLOOR = 7;

function listAllAgents(dir = AGENTS_DIR): string[] {
  return listAgents({ dir, min: AGENT_FLOOR });
}

function markedLine(lines: string[], marker: string, what: string): string | undefined {
  const marked = lines.filter((line) => line.includes(marker));
  expect.soft(marked.length, `${what}, found ${marked.length}`).toBe(1);
  return marked.length === 1 ? marked[0] : undefined;
}

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'containment-anchors-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('every measuring agent requires a private mktemp -d it names in its report', () => {
  for (const f of listAllAgents()) {
    const name = path.basename(f);
    if (name === 'cleanup.md') continue;
    expectAnchors(readFileSync(f, 'utf8'), name, [
      [PRIVATE_DIR_ANCHOR, 'no mktemp -d requirement'],
      [SHARED_SCRATCHPAD_ANCHOR, 'shared-scratchpad ban lost'],
      [NAME_DIR_ANCHOR, 'measurements not traceable to a named directory'],
      [WRITE_NOWHERE_ANCHOR, 'write-nowhere clause lost'],
      [NO_SYMLINK_ANCHOR, 'symlink ban lost'],
      [NO_INSTALL_ANCHOR, 'install ban lost'],
      [BY_PATH_ANCHOR, 'tools may run through the package manager, which installs'],
      [WRAPPER_ANCHOR, 'a leg may route around a failing tool wrapper'],
      [SCRIPT_DIR_ANCHOR, 'script directory rule lost'],
      [RM_PATH_ANCHOR, 'rm path rule lost'],
      [SCRIPT_GIT_ANCHOR, 'script git-location rule lost'],
      [MKTEMP_FAIL_ANCHOR, 'a failed mktemp -d no longer stops the leg'],
      [OWN_STATE_ANCHOR, 'file edits or Claude Code state may leave the leg directory'],
      [SPELL_PATH_ANCHOR, 'a later call may run outside the leg directory'],
      [BEYOND_FS_ANCHOR, 'no rule for remote calls, project checks or remote side effects'],
    ]);
  }
});

test('every agent, cleanup included, carries the never-evade rule', () => {
  for (const f of listAllAgents()) {
    expectAnchors(readFileSync(f, 'utf8'), path.basename(f), [
      [EVADE_ANCHOR, 'never-evade rule lost'],
    ]);
  }
});

// The anchors must sit on each reviewer spawn-prompt line individually:
// a file-wide match is satisfied by the Phase 7 sentence or by review-pr's
// worktree mktemp command, and a concatenated multi-prompt match is satisfied
// by clauses parked on the cleanup prompt — both measured survivors.
// `prompt: "Review` matches the reviewer prompts and excludes cleanup's
// `prompt: "Run cleanup`, which intentionally carries no containment.
const REVIEW_HEAD = 'prompt: "Review the changes in <PROJECT_ROOT> since <reviewBase>';
const reviewerPrompts = (text: string, skill: string, head: string): string[] =>
  phase(text, 3, skill).filter(
    (line) => /^[ \t\v\f\r]*prompt: "/.test(line) && line.includes(head),
  );

// The containment clauses every reviewer prompt carries, but its copy command,
// which differs by skill.
const CLAUSES: readonly Anchor[] = [
  [PRIVATE_DIR_ANCHOR, 'lost mktemp -d'],
  ['never a shared scratchpad', 'lost the scratchpad ban'],
  ['never reshape a command to slip past a guard', 'lost the never-evade clause'],
  [NAME_DIR_ANCHOR, 'lost the name-directory clause'],
  [WRITE_NOWHERE_ANCHOR, 'lost the write-nowhere clause'],
  [NO_SYMLINK_ANCHOR, 'lost the symlink ban'],
  [NO_INSTALL_ANCHOR, 'lost the install ban'],
  [BY_PATH_ANCHOR, 'lost the tools-by-path rule'],
  [WRAPPER_ANCHOR, 'lost the failing-wrapper rule'],
  [SCRIPT_DIR_ANCHOR, 'lost the script directory rule'],
  [RM_PATH_ANCHOR, 'lost the rm path rule'],
];

test('every reviewer spawn prompt carries the containment clauses on its own line', () => {
  const heads: Record<string, string> = {
    review: REVIEW_HEAD,
    'review-pr': 'prompt: "Review git diff',
  };
  // A PR's worktree has no node_modules, so its legs take them from <ROOT>.
  const copies: Record<string, string> = {
    review: COPY_ANCHOR,
    'review-pr': 'scripts/copy-tree.sh <WT> <dir>/tree <ROOT>',
  };
  for (const skill of ['review', 'review-pr']) {
    // Each layer closes a measured survivor: a range that fails open past a
    // renamed heading, and a prose decoy defeating a file-wide or mid-line
    // match. Residual: a verbatim line-start counterfeit inside Phase 3 passes.
    const head = heads[skill] ?? '';
    const prompts = reviewerPrompts(skillText('review-cycle', skill), skill, head);
    expect
      .soft(
        prompts.length,
        `${skill}: reviewer spawn prompt head expected exactly once in Phase 3, found ${prompts.length}`,
      )
      .toBe(1);
    if (prompts.length !== 1) continue;
    expectAnchors(prompts[0] ?? '', skill, [
      ...CLAUSES.map(([a, why]): Anchor => [a, `the reviewer prompt ${why}`]),
      [copies[skill] ?? '', 'the reviewer prompt lost the copy command'],
    ]);
  }
});

// Phase 7 points at Phase 3's containment text instead of keeping a copy that
// drifted before. The bounds must each occur once in the reviewer prompt, and
// every clause must sit between them, so the auditor's copy loses none and
// takes no leg-only text.
test("the review skill's Phase 7 auditor carries Phase 3's containment text whole", () => {
  const text = readFileSync(REVIEW_SKILL, 'utf8');
  const line = markedLine(
    phase(text, 7, 'review'),
    'The report-only spawn carries the containment sentence',
    'review: Phase 7 containment paragraph expected exactly once in Phase 7',
  );
  if (line === undefined) return;
  const from = 'Do not edit, stage, or commit anything in <PROJECT_ROOT>';
  const to = 'outlives both you and the directory.';
  expectAnchors(line, 'review', [
    ["Phase 3's spawn pattern's text, verbatim and whole", 'Phase 7 lost its pointer'],
    [`from "${from}" through "${to}"`, 'Phase 7 pointer lost its bounds'],
  ]);
  const [prompt = ''] = reviewerPrompts(text, 'review', REVIEW_HEAD);
  expect(prompt.split(from).length, 'the pointer start must occur once in the prompt').toBe(2);
  expect(prompt.split(to).length, 'the pointer end must occur once in the prompt').toBe(2);
  const start = prompt.indexOf(from);
  const end = prompt.indexOf(to);
  expect(end, 'the pointer end must follow its start').toBeGreaterThan(start);
  const sentence = prompt.slice(start, end + to.length);
  expectAnchors(sentence, 'review', [
    ...CLAUSES.map(([a, why]): Anchor => [a, `the text Phase 7 carries ${why}`]),
    [COPY_ANCHOR, 'the text Phase 7 carries lost the copy command'],
    ['delete it when you finish', 'the text Phase 7 carries lost the cleanup clause'],
    [
      'End every process you started before you report',
      'the text Phase 7 carries lost the end-process rule',
    ],
  ]);
  expect(sentence, 'the text Phase 7 carries took the leg-only question').not.toContain(
    'Settle this first',
  );
});

test('review-pr says it takes no snapshot around its legs', () => {
  const line = markedLine(
    phase(skillText('review-cycle', 'review-pr'), 3, 'review-pr'),
    '**This skill takes no snapshot around its legs**',
    'review-pr: the no-snapshot paragraph expected exactly once in Phase 3',
  );
  if (line !== undefined) {
    expectAnchors(line, 'review-pr', [
      ['nothing compares `<WT>` before', 'a reader may assume a contamination check exists'],
      ['known only from its own report', 'the coverage claim may outrun what is checked'],
      ['but not around the Codex leg', "Codex's leg may read as covered by the gate"],
      ['nor after a leg', 'a background command may read as compared when it finishes'],
    ]);
  }
});

// A new user message clears prWindow (nudge-io.ts freshTurn), so legs spawned
// after a prose ask would count toward the user's own tree.
test('review-pr asks about a closed pull request within the turn', () => {
  expect(phase(skillText('review-cycle', 'review-pr'), 1, 'review-pr').join('\n')).toContain(
    "`state: CLOSED` → say so and ask before proceeding, with AskUserQuestion: a new message from the user ends this skill's run for the gate, and legs spawned after it count toward your own tree.",
  );
});

// A PR's legs copy node_modules from the main checkout, so a PR that changes
// dependencies is tested against the old ones unless the brief and report say so.
test("review-pr names a PR's changed dependencies in the briefs and the report", () => {
  const text = skillText('review-cycle', 'review-pr');
  const brief = markedLine(
    phase(text, 3, 'review-pr'),
    'When the PR changes a JavaScript lockfile',
    'review-pr: dependency paragraph expected exactly once in Phase 3',
  );
  if (brief !== undefined) {
    expectAnchors(brief, 'review-pr', [
      ['say so in every brief', 'the dependency change no longer reaches the legs'],
      ['labeled inferred, not measured', 'results against old dependencies may read as measured'],
    ]);
  }
  const report = markedLine(
    phase(text, 5, 'review-pr'),
    'Dependencies: unchanged | changed by this PR',
    "review-pr: the report's Dependencies line expected exactly once in Phase 5",
  );
  expect(report, 'review-pr: the report no longer says when dependencies changed').toBeDefined();
});

test('both skills carry the effort-argument contract', () => {
  for (const skill of ['review', 'review-pr']) {
    expectAnchors(skillText('review-cycle', skill), skill, [
      [
        '`none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`',
        'seven-literal effort set lost',
      ],
      ['name the invalid value, list the valid set, and stop', 'invalid-effort stop rule lost'],
      ['on either tier, raising included', 'explicit-argument override lost'],
      ['requested, unused]', 'unused-effort template vocabulary lost'],
      [
        'Carry the never-evade rule into the brief the same way: never reshape a command to slip past a guard',
        'never-evade lost its route to the Codex brief',
      ],
    ]);
  }
  expectAnchors(readFileSync(REVIEW_SKILL, 'utf8'), 'review', [
    ['The Codex leg measures in a copy.', 'the Codex leg no longer measures'],
  ]);
});

// Measured: `git push -u` adds branch.<name>.remote and .merge; a pushRemote, a
// changed remote or a remote set to a path redirected a later bare `git push`.
test("the config comparison ignores only a push's new upstream entries", () => {
  expectAnchors(readFileSync(REVIEW_SKILL, 'utf8'), 'review', [
    [
      'ignoring only `branch.<name>.remote` and `branch.<name>.merge` entries absent from the Phase 3 listing',
      'a push -u reads as contamination',
    ],
    ['or another `branch.*` key such as `pushRemote`, still counts', 'a push redirect hides'],
    [
      'when that `remote` names a remote the Phase 3 listing has (`remote.<value>.url`); a URL or path there',
      'a remote set to a path hides',
    ],
  ]);
});

test('the scan fails instead of passing when enumeration reaches too few files', () => {
  expect(() => listAllAgents(makeTempDir())).toThrow('scan reached only 0');
});

test('Phase 3 tells later iterations what earlier ones settled', () => {
  const line = markedLine(
    phase(readFileSync(REVIEW_SKILL, 'utf8'), 3, 'review'),
    'already settled this cycle',
    'review: settled-findings block expected exactly once in Phase 3',
  );
  if (line === undefined) return;
  // Anchors span enough words that a splice cutting THROUGH them breaks the
  // match — measured: 'not to be re-reported' alone stayed green under
  // "Nothing here says these are not to be re-reported"; the widened form
  // fails. Residual: a negation wrapped around an intact span still passes,
  // as does the paragraph relocated elsewhere within the same phase.
  expectAnchors(line, 'review', [
    ['From iteration 2 on', 'settled block lost its iteration-2 trigger'],
    [
      'listing four things: what was fixed; what was deferred and why; what was rebutted and on what basis, whether a measurement, the documentation, or a deliberate design decision',
      'settled block lost the four-item enumeration',
    ],
    [
      '; and what was examined and left alone on purpose. That last category is not optional',
      'examined-and-left-alone demoted out of the mandated list',
    ],
    [
      'these are settled and are not to be re-reported',
      'settled block lost its do-not-re-report rule',
    ],
    [
      'must say so with new evidence rather than restating',
      'settled block lost the new-evidence escape',
    ],
    ['Every leg gets it, Codex included,', 'settled block lost its route to the Codex brief'],
  ]);
});

test('Phase 7 checks release-note files against the diff, and cleanup may not fake the check', () => {
  const skillBody = readFileSync(REVIEW_SKILL, 'utf8');
  const section = phase(skillBody, 7, 'review');
  const line = markedLine(
    section,
    'Check every release-note file in play against the diff itself',
    'review: release-note check expected exactly once in Phase 7',
  );
  if (line !== undefined) {
    // Bound to the marker's own line: a clause parked in an unrelated Phase 7
    // bullet satisfied a section-wide match (measured). Residuals, as in the
    // Phase 3 test: a negation wrapped around an intact span, and the
    // paragraph relocated within the section, both still pass.
    expectAnchors(line, 'review', [
      [
        'plus any already staged before the cycle began',
        'release-note check no longer covers files staged in an earlier pass',
      ],
      [
        'against the final post-fix state and correct it',
        'release-note check lost its final-state correct-or-report rule',
      ],
      [
        'last, after cleanup has finished editing',
        'release-note check no longer runs after cleanup',
      ],
      [
        'Do this yourself, whichever cleanup mode runs',
        'release-note check no longer binds both cleanup modes',
      ],
      [
        "the summary's release-note field, separately from wording changes",
        'release-note check lost its route to the Phase 9 field',
      ],
    ]);
    // A second directive elsewhere in Phase 7 restores the pre-fix order while
    // every anchor above still matches. Bold-lead lines only: an unscoped
    // count also fires on prose describing the step; bullet and indented
    // directives count too, being the form Phase 7 already uses. Residual:
    // splitting the instruction into two bold directives trips this
    // legitimately.
    const directives = section.filter(
      (l) => /^[ \t\v\f\r]*(- )?\*\*/.test(l) && /release[- ]note|changeset|bump file/i.test(l),
    );
    expect
      .soft(
        directives.length,
        'review: Phase 7 mentions release notes off the marker line — a second, earlier check would undo the ordering',
      )
      .toBe(1);
  }
  // Whole line, not the label: 'Release-note corrections: N — <ignore; always
  // print none>' satisfied a label-only anchor.
  expectAnchors(phase(skillBody, 9, 'review').join('\n'), 'review', [
    [
      'Release-note corrections: N — <file, the claim that no longer matched the diff> | none | not checked (<reason>) | no release-note file in this diff',
      'Phase 9 lost the release-note corrections field',
    ],
  ]);
  const evidence = h2Section(readFileSync(CLEANUP_AGENT, 'utf8'), 'Evidence', 'cleanup.md');
  expectAnchors(evidence, 'cleanup', [
    [
      'Never report that prose matches the code unless you compared them line by line.',
      'lost the ban on asserting an unverified match',
    ],
    [
      'Either compare and say what you compared, or say you did not check',
      'lost the sanctioned alternative to the ban',
    ],
  ]);
});

test('a planted agent without the contract is named', () => {
  // Planted in a sandbox rather than the repo: a run killed mid-test never
  // reaches its cleanup, so a plant here would strand a file that Claude Code
  // then loads as a live plugin agent.
  const sandbox = makeTempDir();
  for (const name of readdirSync(AGENTS_DIR).filter((entry) => entry.endsWith('.md'))) {
    copyFileSync(path.join(AGENTS_DIR, name), path.join(sandbox, name));
  }
  writeFileSync(
    path.join(sandbox, 'zz-not-a-real-agent.md'),
    '---\nname: zz-not-a-real-agent\n---\n\nNo containment here.\n',
  );

  const files = listAllAgents(sandbox);
  expect(files.map((f) => path.basename(f))).toContain('zz-not-a-real-agent.md');
  const missing = files
    .filter((f) => !readFileSync(f, 'utf8').includes(EVADE_ANCHOR))
    .map((f) => path.basename(f));
  expect(missing).toContain('zz-not-a-real-agent.md');
});
