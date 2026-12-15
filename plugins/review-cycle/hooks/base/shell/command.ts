// Classifies a Bash command for the commit gate. Pure: no `$`, no I/O.
//
// The accepted shape is deliberately narrow: an optional leading `cd <dir>`,
// then any of `git add …`, read-only git commands and steps such as
// `git fetch` that commit nothing, then at most one `git commit …` (or one
// command that makes commits from history, such as `git merge`) and at most
// one `git push …`, joined by `&&`, `;` or newlines.
// Every other command that would commit or push is refused. Text naming git
// is data only where nothing will run it: an argument to `grep` or `printf`,
// a quoted heredoc into `cat`. Handed to anything that runs code — a shell,
// an interpreter, `xargs`, `find -exec` — it is refused.

import { apiActions, asking, type GhAction, type GhContext, type Unlookable } from '../github';
import { bashTouchesGate } from '../settings';
import {
  addRefusal,
  commitSpec,
  FINISHES,
  isFinishes,
  pushSpec,
  type CommitSpec,
  type PushSpec,
} from './git-args';
import { programAt } from './positions';
import { programName, runsLanguage, SHELL_RUNNERS, SHELLS, takesCode } from './programs';
import { FROM_INPUT, PUBLISH_TEXT, publishActionsOf } from './publish';
import {
  assignmentName,
  parse,
  QUALIFIER,
  type ShellAliases,
  type Statement,
  type Word,
} from './shell';

// The mode must come before the name: `git config <name> <value> --get` still
// writes (measured on git 2.56).
function readsConfig(args: Word[]): boolean {
  const named = args.findIndex((w) => !w.text.startsWith('-'));
  const before = named === -1 ? args : args.slice(0, named);
  return before.some((w) => /^(--get(-all|-regexp)?|--list|-l)$/.test(w.text));
}

export const BUILTIN_RUNNERS: ReadonlySet<string> = new Set(['.', 'eval', 'source']);
// Commands that run their arguments, or their standard input, as code:
// programs.ts's, and these, which run another program.
const ALSO_RUNS = new Set([
  'source',
  '.',
  'find',
  'expect',
  'uv',
  'mise',
  'nix-shell',
  'sudo',
  'doas',
]);
export const interprets = (name: string): boolean => takesCode(name) || ALSO_RUNS.has(name);
export const KEYWORDS: ReadonlySet<string> = new Set([
  '!',
  '{',
  '}',
  'if',
  'then',
  'else',
  'elif',
  'fi',
  'do',
  'done',
  'while',
  'until',
  'for',
  'case',
  'esac',
  'select',
  'function',
  'coproc',
  '[[',
  ']]',
  'repeat',
  'always',
  'nocorrect',
  'noglob',
]);
// Commands that record existing commits. Their `--continue` forms record a
// conflict resolution instead, which is new content, so those are commits.
const HISTORY: ReadonlySet<string> = new Set([...FINISHES, 'pull']);
// A mention of a git command that commits or pushes.
// `git` and the subcommand as separate words, so `pre-commit`, `.git/hooks/`,
// `fix/merge-conflicts` and helpers like `git merge-base` do not count.
const MENTION =
  /(^|[\s;&|('"`=/])git(\s+-\S+(\s+[^\s-]\S*)?)*\s+(commit|push|merge(?!-(base|tree|file)\b)|cherry-pick|revert|am|pull|rebase)\b|(^|[\s;&|('"`=/])git-(commit|push|merge(?!-(base|tree|file)\b)|cherry-pick|revert|am|pull|rebase)\b/;
const INTERPRETED_MENTION =
  /(^|[\s;&|('"`=/])git(\s+-\S+(\s+[^\s-]\S*)?)*\s+(send-pack|http-push|fast-import|filter-branch|subtree\s+(push|add|merge|pull))\b|(^|[\s;&|('"`=/])git-(send-pack|http-push|fast-import|filter-branch)\b|(^|[\s'"])alias\.[^\s=]+=['"]?(commit|push|merge(?!-(base|tree|file)\b)|cherry-pick|revert|am|pull|rebase|send-pack|http-push|fast-import|filter-branch|subtree)\b/;
// Code a program runs reaches neither the REFUSED check nor the alias check;
// text git or xargs only reads stays MENTION's, so `git-fast-import` there is data.
const runsWrite = (code: string): boolean => MENTION.test(code) || INTERPRETED_MENTION.test(code);
// sed's `e` command and s///e, and awk's system() and pipes, run shell code.
const RUNS_SHELL: Record<string, RegExp> = {
  sed: /\/[gipIwmM0-9]*e[gipIwmM0-9]*(['"\s;}]|$)|(^|[\s;'"{])e(\s|$)/,
  awk: /system\s*\(|\|\s*getline|["']\s*\|\s*"|\|\s*"/,
  gawk: /system\s*\(|\|\s*getline|["']\s*\|\s*"|\|\s*"/,
};
// Commands whose arguments are only ever data, never a command to run.
const DATA = new Set([
  'echo',
  'printf',
  'rg',
  'grep',
  'egrep',
  'fgrep',
  'ag',
  'cat',
  'head',
  'tail',
  'less',
  'more',
  'wc',
  'sort',
  'uniq',
  'jq',
  'tr',
  'cut',
  'diff',
  'gh',
  'bd',
  'column',
  // A lookup and a test name programs without running them.
  'which',
  'type',
  'whereis',
  'test',
  '[',
  '[[',
]);
// Only git and gh, which this module parses itself: the code checks skip any
// word the parser marks dynamic, as it marks a leading `~`.
const HOME_PATH = /^~\/([^$`*?[\]{}~]*\/)?(git|gh)$/;
const readable = (w: Word): boolean => !w.dynamic || HOME_PATH.test(w.text);
// A committing verb as a word of its own, as in `$GIT commit`, not `commit-gate`.
const WORD_VERB = /(^|[\s'"`])(commit|push|merge|cherry-pick|revert|am|pull|rebase)([\s'"`]|$)/;
// Git commands that write commits or push other than commit and push
// themselves; none is needed for everyday work, so none is judged.
const REFUSED = new Set([
  'send-pack',
  'http-push',
  'fast-import',
  'commit-tree',
  'filter-branch',
  'am',
]);
// Steps that commit nothing and leave the index alone, allowed before the one
// command that commits or pushes.
const NEUTRAL = new Set([
  'fetch',
  'checkout',
  'switch',
  'branch',
  'tag',
  'stash',
  'remote',
  'worktree',
]);
// Of those, the ones that can change HEAD or the index: fine before a push or
// a history command, but not before a commit the gate judges from the index.
const MOVES_INDEX = new Set(['checkout', 'switch', 'stash', 'worktree']);
// Steps that change the index; run them on their own before the commit.
const RESTAGE = new Set(['rm', 'mv', 'restore', 'reset', 'apply', 'update-index']);
const READ_ONLY = new Set([
  'grep',
  'status',
  'log',
  'diff',
  'show',
  'rev-parse',
  'describe',
  'ls-files',
  'shortlog',
  'blame',
  'whatchanged',
  'cat-file',
  'rev-list',
  'name-rev',
  'merge-base',
]);
// Author and committer identity, and GIT_TERMINAL_PROMPT; any other GIT_*
// variable can point git at a different index, directory or object store than
// the one checked.
const ALLOWED_GIT_ENV = /^GIT_((AUTHOR|COMMITTER)_(NAME|EMAIL|DATE)|TERMINAL_PROMPT)$/;
// These name a program git runs, so only a bare program name (`cat`, `true`)
// is allowed: anything longer could run a commit of its own.
const GIT_PROGRAM_ENV = /^GIT_(PAGER|EDITOR|SEQUENCE_EDITOR)$/;
// Git's own options before the subcommand that take a separate value.
const GIT_VALUE_OPTIONS = new Set(['--attr-source', '--list-cmds']);

export type GitCall = {
  // Options before the subcommand that `add` replays (`-c key=value` pairs).
  config: string[];
  // `-C` directories, in order, relative to the statement's directory.
  dirs: string[];
  sub: string;
  args: Word[];
};

type Kind =
  // `dir` is null when the directory is not a literal path.
  | { kind: 'cd'; dir: string | null }
  // `via` is a reserved word the command runs under, such as `if` or `!`.
  | { kind: 'git'; git: GitCall; via: string | null }
  // Literal variable assignments with no substitution or redirect: they run nothing.
  | { kind: 'assign' }
  // `words` are the command's words after assignments and reserved words.
  | { kind: 'other'; head: string; words: Word[] }
  // `always` refusals stand whatever the command's text mentions; `remedy`
  // replaces SHAPE where joining the commit differently would not help.
  | { kind: 'refuse'; reason: string; always?: boolean; remedy?: string };

// A refusal with the next action that clears it.
type Refusal = { reason: string; remedy: string };

const LITERAL_NAME =
  'Write the program by its name or path (`git push`, not `$GIT push`), so the gate can read what it runs.';
const WRITE_ARGS =
  'Write the arguments out (`gh pr merge 12 --squash`, not `gh pr merge "$PR" --squash`).';
const TILDE = 'The gate reads `~` and variables as built at run time, so spell the path from `/`.';

type GitRefusal = { refuse: string; remedy: string };

export const basename = programName;

// Git's global options before the subcommand. Only `-C` and `-c` are kept;
// options that point git at a different repository are refused. A `-C` built
// at run time is allowed only for a subcommand that neither commits nor could
// be an alias, which git would look up in that directory.
function gitCall(words: Word[], first: string | null): GitCall | GitRefusal | null {
  const config: string[] = [];
  const dirs: string[] = [];
  if (first !== null) return { config, dirs, sub: first, args: words.slice(1) };
  let dynamicDir = false;
  let i = 1;
  for (let w = words[i]; w !== undefined; w = words[i]) {
    if (w.dynamic)
      return {
        refuse: 'git run with an option or subcommand built from a variable or substitution',
        remedy: 'Write git’s options and subcommand out (`git push`, not `git $OPTS push`).',
      };
    const t = w.text;
    if (t === '-C' || t === '-c') {
      const v = words[i + 1];
      if (!v || (v.dynamic && t === '-c'))
        return {
          refuse: `git ${t} with a value built from a variable or substitution`,
          remedy: `Write the value out (\`git ${t === '-C' ? '-C /path/to/repo' : '-c key=value'} …\`).`,
        };
      dynamicDir ||= v.dynamic;
      if (t === '-C') dirs.push(v.text);
      else config.push('-c', v.text);
      i += 2;
    } else if (/^-C./.test(t)) {
      dirs.push(t.slice(2));
      i++;
    } else if (
      /^--(git-dir|work-tree|namespace|bare|config-env|exec-path|super-prefix)(=|$)/.test(t)
    ) {
      return {
        refuse: `git ${t.split('=')[0]}, which points git at another repository`,
        remedy: 'Run git in that repository with `git -C <path>` instead.',
      };
    } else if (GIT_VALUE_OPTIONS.has(t)) {
      i += 2;
    } else if (t.startsWith('-')) {
      i++;
    } else if (w.pattern) {
      return {
        refuse: `git ${t}, a subcommand the shell would expand`,
        remedy: 'Write the subcommand out.',
      };
    } else {
      const args = words.slice(i + 1);
      if (dynamicDir && !reads(t, args) && !NEUTRAL.has(t))
        return {
          refuse: 'git -C with a directory built from a variable or substitution',
          remedy: `Write the directory out as a path, \`git -C /path/to/repo …\`. ${TILDE}`,
        };
      return { config, dirs, sub: t, args };
    }
  }
  return null;
}

function reads(sub: string, args: Word[]): boolean {
  return READ_ONLY.has(sub) || (sub === 'config' && readsConfig(args));
}

function kindOf(st: Statement): Kind {
  let words = st.words;
  let assigned = false;
  let via: string | null = null;
  for (let first = words[0]; first !== undefined; first = words[0]) {
    const name = assignmentName(first);
    if (name) {
      const value = first.text.slice(name.length + 1);
      const program = GIT_PROGRAM_ENV.test(name) && !first.dynamic && /^[\w.-]+$/.test(value);
      if (name.startsWith('GIT_') && !ALLOWED_GIT_ENV.test(name) && !program) {
        return {
          kind: 'refuse',
          reason: `${name}, which changes what git commits or where it pushes`,
          remedy:
            'Run git without it: name another repository with `git -C <path>`, and set one command’s configuration with `git -c <key>=<value>`.',
        };
      }
      assigned = true;
    } else if (!first.dynamic && KEYWORDS.has(first.text)) {
      // `[[` tests its words and never runs them; `for x in a git b` lists
      // words to the statement's end, as ghActionsOf reads it. zsh's
      // `for x (a b) git push` has no `in` and runs what follows.
      const list = (first.text === 'for' || first.text === 'select') && words[2]?.text === 'in';
      if (first.text === '[[' || list) return { kind: 'other', head: first.text, words: [] };
      via ??= first.text;
    } else {
      break;
    }
    words = words.slice(1);
  }
  const [head, arg] = words;
  if (head === undefined) {
    // A substitution or redirect runs between the gate's check and the commit.
    const inert = st.inner.length === 0 && !st.redirected;
    if (assigned && via === null && inert) return { kind: 'assign' };
    return { kind: 'other', head: via ?? '', words };
  }
  if (!readable(head)) {
    return {
      kind: 'refuse',
      reason: 'a command name built from a variable or substitution, which the gate cannot read',
      remedy: LITERAL_NAME,
    };
  }
  if (head.pattern) {
    return {
      kind: 'refuse',
      reason: 'a command name the shell would expand',
      remedy: LITERAL_NAME,
    };
  }
  if (head.text === 'cd' && !assigned && via === null) {
    if (words.length !== 2 || !arg || arg.dynamic) return { kind: 'cd', dir: null };
    return { kind: 'cd', dir: arg.text };
  }
  const name = basename(head.text.replace(/^=/, ''));
  const plumbing = /^git-(.+)$/.exec(name)?.[1] ?? null;
  if (name !== 'git' && plumbing === null) return { kind: 'other', head: name, words };
  const g = gitCall(words, plumbing);
  if (g === null) return { kind: 'other', head: name, words };
  if ('refuse' in g) return { kind: 'refuse', reason: g.refuse, always: true, remedy: g.remedy };
  return { kind: 'git', git: g, via };
}

function commits(sub: string): boolean {
  return sub === 'commit' || sub === 'push' || HISTORY.has(sub);
}

// An allowlist, since `-s ours` merges despite `--ff-only` (git 2.56) and has
// too many spellings to block; a `-c` setting can change the merge too.
const FAST_FORWARD_OPTION =
  /^(--(no-)?ff(-only)?|-[qvn]+|--(quiet|verbose|(no-)?stat|no-edit|(no-)?autostash)|-X.*|--strategy-option(=.*)?)$/;

// The last of `--ff`, `--no-ff`, `--ff-only` wins.
function fastForwardOnly(g: GitCall): boolean {
  if ((g.sub !== 'pull' && g.sub !== 'merge') || g.config.length > 0) return false;
  if (
    g.args.some((w) => w.dynamic || (w.text.startsWith('-') && !FAST_FORWARD_OPTION.test(w.text)))
  )
    return false;
  return g.args.findLast((w) => /^--(no-)?ff(-only)?$/.test(w.text))?.text === '--ff-only';
}

// Options whose value git runs as a program, by subcommand.
const PROGRAM_OPTIONS = new Map([
  ['pull', ['--upload-pack']],
  ['fetch', ['--upload-pack']],
  ['fetch-pack', ['--upload-pack', '--exec']],
  ['clone', ['--upload-pack', '-u']],
  ['ls-remote', ['--upload-pack', '--exec']],
  ['archive', ['--exec']],
]);
// `-c` keys whose value git runs as a program.
const PROGRAM_CONFIG = /^(core\.sshcommand|remote\..+\.uploadpack)=/i;
// Variables whose value git runs as a program with no terminal attached.
const PROGRAM_ENV = /^GIT_(SSH_COMMAND|EXTERNAL_DIFF)$/;

// The text a git call runs as a command: a program option's or key's value,
// and the arguments of `submodule foreach`, `bisect run` and `difftool -x`.
function gitRuns(g: GitCall, own: string): string {
  const config = g.config.filter((c) => PROGRAM_CONFIG.test(c));
  const ran = [...config, ...optionValues(g.args, PROGRAM_OPTIONS.get(g.sub) ?? [])].join(' ');
  const words = g.args.map((w) => w.text);
  if (g.sub === 'submodule' && words.includes('foreach')) return own;
  if (g.sub === 'bisect' && words.includes('run')) return own;
  if (g.sub === 'difftool' && words.some((w) => /^(-x|--extcmd)(=|$)/.test(w))) return own;
  return ran;
}

function optionValues(args: Word[], options: string[]): string[] {
  return args.flatMap((w, i) => {
    if (options.includes(w.text)) return [args[i + 1]?.text ?? ''];
    const long = options.find((o) => o.startsWith('--') && w.text.startsWith(`${o}=`));
    if (long) return [w.text.slice(long.length + 1)];
    const short = options.find((o) => !o.startsWith('--') && w.text.startsWith(o));
    return short ? [w.text.slice(short.length)] : [];
  });
}

function records(g: GitCall): boolean {
  return commits(g.sub) && !fastForwardOnly(g);
}

function textOf(st: Statement): string {
  return [...st.words.map((w) => w.text), ...st.heredocs.map((h) => h.body)].join(' ');
}

export function every<T = string>(
  list: Statement[],
  visit: (st: Statement, nested: boolean) => T | null,
  nested = false,
): T | null {
  for (const st of list) {
    const found = visit(st, nested);
    if (found) return found;
    for (const inner of st.inner) {
      const deeper = every(inner, visit, true);
      if (deeper) return deeper;
    }
  }
  return null;
}

// The git calls a command's words make after the first, as `arch -arm64 git
// push` or `flock /tmp/l git commit` would run them. A data command's words
// are never run.
function gitCallsIn(words: Word[]): (GitCall | GitRefusal)[] {
  if (DATA.has(basename(words[0]?.text ?? ''))) return [];
  const calls: (GitCall | GitRefusal)[] = [];
  for (const [i, w] of words.entries()) {
    if (i === 0 || w.dynamic) continue;
    const name = basename(w.text);
    const plumbing = /^git-(.+)$/.exec(name)?.[1] ?? null;
    if (name !== 'git' && plumbing === null) continue;
    const g = gitCall(words.slice(i), plumbing);
    if (g !== null) calls.push(g);
  }
  return calls;
}

// A PROGRAM_ENV assignment `env` passes to the git it runs, whose value runs a
// commit, push or refused command.
function envProgram(words: Word[]): string | null {
  const at = words.findIndex((w) => !w.dynamic && basename(w.text) === 'env');
  if (at === -1) return null;
  const found: string[] = [];
  for (let i = at + 1, w = words[i]; w !== undefined; w = words[++i]) {
    const t = w.text;
    if (/^(-u|--unset|-C|--chdir)$/.test(t)) {
      i++;
      continue;
    }
    if (t.startsWith('-')) continue;
    const name = assignmentName(w);
    if (!name) {
      if (basename(t) !== 'git') return null;
      break;
    }
    if (PROGRAM_ENV.test(name) && runsWrite(` ${t.slice(name.length + 1)}`)) found.push(name);
  }
  return found[0] ? `${found[0]} running a git commit or push` : null;
}

// Whether any word after the first starts a git command that commits or
// pushes or runs one (gitRuns), or a variable stands in for git before a
// committing subcommand.
function runsGit(words: Word[], own: string): string | null {
  if (DATA.has(basename(words[0]?.text ?? ''))) return null;
  const program = envProgram(words);
  if (program) return program;
  for (const [i, w] of words.entries()) {
    if (i === 0 || !w.dynamic) continue;
    const next = words.slice(i + 1).find((x) => !x.text.startsWith('-'));
    if (next && (commits(next.text) || REFUSED.has(next.text))) {
      return `\`${w.text} ${next.text}\``;
    }
  }
  for (const g of gitCallsIn(words)) {
    if ('refuse' in g) return 'git with options the gate cannot read';
    // Run through another program, a fast-forward's arguments go unread.
    if (commits(g.sub) || REFUSED.has(g.sub)) return `git ${g.sub}`;
    if (runsWrite(` ${gitRuns(g, own)}`)) return `git ${g.sub} running a git commit or push`;
  }
  return null;
}

// A program among the words that runs code it is given: `bash -c`, or
// `timeout 5 sh` reading a script from a pipe. Every word is checked, since
// anything can run the command after its own options.
function runsCode(
  words: Word[],
  own: string,
  mentions: boolean,
  piped: boolean,
  aliases: ShellAliases,
): string | Refusal | null {
  if (DATA.has(basename(words[0]?.text ?? ''))) return null;
  for (const [i, w] of words.entries()) {
    if (w.dynamic) continue;
    const name = basename(w.text);
    const runs = Object.hasOwn(RUNS_SHELL, name) ? RUNS_SHELL[name] : undefined;
    if (runs && runs.test(own) && runsWrite(own)) {
      return `\`${name}\` running a git commit or push`;
    }
    // xargs builds its command from its input, which anything in the command
    // may feed it; one running a data command runs nothing else.
    if (name === 'xargs') {
      const target = words.slice(i + 1).find((x) => !x.text.startsWith('-'));
      // An interpreter after it runs its input as code.
      const code = words.slice(i + 1).some((x) => !x.dynamic && interprets(basename(x.text)));
      if ((code ? piped : mentions) && !DATA.has(basename(target?.text ?? ''))) {
        return {
          reason: '`xargs` running a command built from its input, beside a git commit or push',
          remedy:
            'Run the `xargs` step as its own command first; if it commits or pushes itself, write each git command out instead (`cd /path/to/repo && git push`).',
        };
      }
      continue;
    }
    if (!interprets(name)) continue;
    // Builtins run code only as the command itself: `fd x .` searches `.`.
    if (i > 0 && BUILTIN_RUNNERS.has(name)) continue;
    // A shell with no script reads one from its standard input: a pipe or
    // heredoc anywhere in the command can feed it.
    const scriptless =
      SHELLS.has(name) &&
      words.slice(i + 1).every((x) => x.text.startsWith('-') && x.text !== '-c');
    // A shell's `-c` script is a command like any other; judge it as one.
    const c = words.findIndex((x, j) => j > i && x.text === '-c');
    const script = c === -1 ? undefined : words[c + 1];
    if (
      SHELLS.has(name) &&
      script &&
      !script.dynamic &&
      classify(script.text, aliases).kind !== 'none'
    ) {
      return `\`${name} -c\` running a git commit or push`;
    }
    if (runsWrite(own) || (scriptless && piped)) {
      return `\`${name}\` given a git commit or push to run`;
    }
  }
  return null;
}

// Whether an alias's value, with the aliases inside it expanded and the
// words that follow it in `rest`, names a git command that commits or pushes:
// `g push` with `g=git` does.
function aliasMentionsGit(name: string, aliases: ShellAliases, rest = ''): boolean {
  const value = aliases.get(name);
  if (value === undefined) return false;
  return runsWrite(` ${parse(value, aliases).text} ${rest}`);
}

// A reason to refuse found anywhere in the command, or null; the shape of the
// top-level commit or push is checked in classify(). `text` is the command
// with its aliases expanded.
function hidden(
  statements: Statement[],
  text: string,
  aliases: ShellAliases,
): string | Refusal | null {
  const mentions = MENTION.test(text);
  return every(statements, (st, nested) => {
    const k = kindOf(st);
    // Where the reader simplifies the shell's grammar — a case arm, a
    // function body, eval's argument — an alias it left unexpanded may run.
    const structured =
      st.group ||
      st.words.some((w) => !w.dynamic && KEYWORDS.has(w.text)) ||
      (k.kind === 'other' && BUILTIN_RUNNERS.has(k.head));
    const words = st.words.map((w) => w.text);
    const unread = !structured
      ? undefined
      : st.aliases.find((a) =>
          aliasMentionsGit(a, aliases, words.slice(words.indexOf(a) + 1).join(' ')),
        );
    if (unread !== undefined) {
      return `the shell alias \`${unread}\`, which runs a git commit or push where the gate cannot read it`;
    }
    const own = ` ${textOf(st)}`;
    const splits = st.words.some((w) => /^(-S|--split-string)/.test(w.text));
    if (splits && st.words.some((w) => basename(w.text) === 'env') && runsWrite(own)) {
      return 'env -S running a git commit or push';
    }
    if (k.kind === 'refuse') {
      if (!k.always && !runsWrite(text) && !WORD_VERB.test(text)) return null;
      return k.remedy === undefined ? k.reason : { reason: k.reason, remedy: k.remedy };
    }
    if (k.kind === 'git') {
      const sub = k.git.sub;
      if (REFUSED.has(sub)) {
        return {
          reason: `git ${sub}, which writes commits the gate cannot judge`,
          remedy: USER_RUNS,
        };
      }
      if (
        sub === 'config' &&
        !readsConfig(k.git.args) &&
        k.git.args.some((w) => /^alias\./i.test(w.text)) &&
        statements.length > 1
      ) {
        return {
          reason:
            'a git alias defined alongside other commands, which the gate reads only beforehand',
          remedy: 'Run the `git config` as its own command first, then the command that uses it.',
        };
      }
      if (sub === 'subtree' && k.git.args.some((w) => /^(push|add|merge|pull)$/.test(w.text))) {
        return {
          reason: 'git subtree, which commits or pushes where the gate cannot judge it',
          remedy: USER_RUNS,
        };
      }
      // Of a pull's words, only `--upload-pack` runs a program and its heredoc
      // is data; a merge's run none, so a branch or message naming `git push` is data.
      const ran = ` ${gitRuns(k.git, own)}`;
      const heredoc = sub === 'pull' ? ` ${st.heredocs.map((h) => h.body).join(' ')}` : '';
      if (records(k.git) || sub === 'add') {
        if (nested) return `git ${sub} inside a substitution, group or heredoc`;
        if (k.via) return `git ${sub} run through ${k.via}`;
        if (runsWrite(ran) || MENTION.test(heredoc)) {
          return `git ${sub} running a git command that commits or pushes`;
        }
        return null;
      }
      const judged = sub === 'pull' ? heredoc : sub === 'merge' ? '' : own;
      if (!READ_ONLY.has(sub) && runsWrite(ran)) {
        return `git ${sub} running a git command that commits or pushes`;
      }
      if (!READ_ONLY.has(sub) && MENTION.test(judged)) {
        return {
          reason: `git ${sub} with words that name a git commit or push, which the gate reads as one it may run`,
          remedy: `If they are a message or a name, word them without \`git <command>\`; if git runs them, run that command as its own step.`,
        };
      }
      return null;
    }
    if (k.kind === 'other') {
      const found = runsGit(k.words, own);
      if (found) return `${found} run through \`${k.head}\``;
      // `echo push | xargs git`: git's subcommand arrives at run time.
      const bare = k.words.some(
        (w, i) =>
          i > 0 &&
          readable(w) &&
          basename(w.text) === 'git' &&
          gitCall(k.words.slice(i), null) === null,
      );
      if (bare && WORD_VERB.test(text)) {
        return `git run through \`${k.head}\` with its subcommand supplied at run time`;
      }
      // eval reads its arguments as a command, aliases and all.
      const run =
        k.head === 'eval'
          ? ` ${
              parse(
                k.words
                  .slice(1)
                  .map((w) => w.text)
                  .join(' '),
                aliases,
              ).text
            }`
          : own;
      const code = runsCode(k.words, run, mentions, runsWrite(text), aliases);
      if (code) return code;
    }
    return null;
  });
}

type Gated = {
  kind: 'gated';
  // Directory the git statements run in, relative to the shell's cwd.
  dir: string;
} & (
  | { commit: CommitSpec; history: null; push: PushSpec | null }
  | { commit: null; history: string; push: PushSpec | null }
  | { commit: null; history: null; push: PushSpec }
);

export type Classification = { kind: 'none' } | { kind: 'refuse'; reason: string } | Gated;

const SHAPE =
  'Run the commit or push as its own command, optionally after a first `cd <path>`, `git add …` and read-only git commands, joined with && (for example `git add -A && git commit -m …`, or `git push`).';
const HAND_OVER = 'Give the user the command to run themselves';
const USER_RUNS = `${HAND_OVER}.`;

function joinDir(base: string, dirs: string[]): string {
  let d = base;
  for (const x of dirs) d = x.startsWith('/') ? x : d === '.' ? x : `${d}/${x}`;
  return d;
}

// Git calls anywhere in the command whose subcommand git does not ship under
// that name, so it may be an alias. `inline` is a `-c alias.<sub>=…` value.
function possibleAliases(
  command: string,
  aliases: ShellAliases = new Map(),
): { sub: string; inline: string | null }[] {
  // Read twice: with git as itself, so `git ci` is looked up even under
  // `git='hub'`, and through the `git` alias, which can add its own `-c alias.<sub>=…`.
  const out = aliasCallsIn(command, withoutGit(aliases));
  if (!aliases.has('git')) return out;
  for (const a of aliasCallsIn(command, aliases)) {
    if (!out.some((o) => o.sub === a.sub && o.inline === a.inline)) out.push(a);
  }
  return out;
}

function aliasCallsIn(
  command: string,
  aliases: ShellAliases,
): { sub: string; inline: string | null }[] {
  const parsed = parse(command, aliases);
  if ('error' in parsed) return [];
  const out: { sub: string; inline: string | null }[] = [];
  every(parsed.statements, (st) => {
    const k = kindOf(st);
    const calls = k.kind === 'git' ? [k.git] : k.kind === 'other' ? gitCallsIn(k.words) : [];
    for (const g of calls) {
      if ('refuse' in g || reads(g.sub, g.args) || commits(g.sub) || g.sub === 'add') continue;
      const prefix = `alias.${g.sub}=`;
      const inline = g.config.find((c) => c.startsWith(prefix))?.slice(prefix.length) ?? null;
      out.push({ sub: g.sub, inline });
    }
    return null;
  });
  return out;
}

// A `!` git alias runs its text in a shell, with the alias's arguments
// appended: one that ends in a bare `git`, or passes them on, runs whatever
// it is given.
function shellAliasCommits(script: string): boolean {
  if (classify(script).kind !== 'none' || /\$[@*1-9]/.test(script)) return true;
  const parsed = parse(script);
  if ('error' in parsed) return true;
  // An inline `-c alias.x=…` defines a git alias the gate cannot look up.
  if (possibleAliases(script).some((a) => a.inline !== null)) return true;
  const words = parsed.statements.at(-1)?.words ?? [];
  return words.some(
    (w, i) => readable(w) && basename(w.text) === 'git' && gitCall(words.slice(i), null) === null,
  );
}

// Whether alias `sub` ends up committing or pushing, following aliases of
// aliases through `lookup` (the expansion of a name, or null for none). An
// expansion may lead with git's own options (`-c x=y commit`). Too deep a
// chain counts as committing: it cannot be followed to the end.
export function aliasCommits(sub: string, lookup: (name: string) => string | null): boolean {
  let name = sub;
  for (let depth = 0; depth < 8; depth++) {
    const expansion = lookup(name)?.trim();
    if (!expansion) return false;
    if (expansion.startsWith('!')) return shellAliasCommits(expansion.slice(1));
    // Git splits an alias as a shell would, quotes included.
    const parsed = parse(expansion);
    if ('error' in parsed) return true;
    const words = (parsed.statements[0]?.words ?? []).map((w) => w.text);
    let i = 0;
    while (i < words.length && (words[i] ?? '').startsWith('-')) {
      i += words[i] === '-c' || words[i] === '-C' || GIT_VALUE_OPTIONS.has(words[i] ?? '') ? 2 : 1;
    }
    const next = words[i] ?? '';
    if (commits(next) || REFUSED.has(next)) return true;
    name = next;
  }
  return true;
}

function execs(w: Word): boolean {
  return /^(--exec(=|$)|-[a-zA-Z]*x[a-zA-Z]*$)/.test(w.text);
}

function withoutGit(aliases: ShellAliases): ShellAliases {
  if (!aliases.has('git')) return aliases;
  const own = new Map(aliases);
  own.delete('git');
  return own;
}

// A shell alias for git itself can run anything in git's place, or more than
// git. A command that reaches it is judged on its expansion, which is what
// runs; one whose expansion does not read as git is refused.
function classify(command: string, aliases: ShellAliases = new Map()): Classification {
  const git = aliases.get('git');
  const own = withoutGit(aliases);
  const plain = judge(command, own);
  // Read both ways: `eval` reparses its text, so whether the alias is reached
  // cannot be told from the outer command.
  if (git === undefined || plain.kind === 'refuse') return plain;
  const expanded = judge(command, aliases);
  if (expanded.kind === 'gated' || (plain.kind === 'none' && expanded.kind === 'none')) {
    return expanded;
  }
  return {
    kind: 'refuse',
    reason: `\`git\` is a shell alias here (for \`${git}\`), so git would not run as the gate reads it. Run \`\\git …\` so git runs as itself`,
  };
}

// A filter that reads the pipe to its end and runs nothing: `tail` with a
// count, or `wc` with its counting flags. Anything that may stop reading early
// (`head`, `grep -q`, a file operand) can kill a hook still printing, so git
// aborts while the pipeline reports success.
// One count: from the start (`+N`), or a nonzero last-N. GNU `tail` exits at
// once on a zero count and BSD `tail` on a second count, neither reading.
const COUNT = String.raw`(\+\d{1,9}|0*[1-9]\d{0,8})`;
const TAIL_ONE = new RegExp(`^(-0*[1-9]\\d{0,8}|-[nc]${COUNT}|--(lines|bytes)=${COUNT})$`);
const TAIL_COUNT = new RegExp(`^${COUNT}$`);

function readsToEnd(head: string, args: string[]): boolean {
  if (head === 'wc') return args.every((a) => /^-[lcwm]+$/.test(a));
  if (head !== 'tail' || args.length > 2) return false;
  const [a, b] = args;
  if (a === undefined) return true;
  if (b === undefined) return TAIL_ONE.test(a);
  return (a === '-n' || a === '-c') && TAIL_COUNT.test(b);
}

// `op` is the operator after a statement, so a filter fed by a pipe is one
// whose predecessor ends in `|`; one ending in `&` would run the whole
// pipeline in the background, past the gate's check after the command.
function isOutputFilter({ st, k }: { st: Statement; k: Kind }, fed: Statement): boolean {
  return (
    fed.op === '|' &&
    st.op !== '&' &&
    k.kind === 'other' &&
    !st.redirected &&
    st.inner.length === 0 &&
    readsToEnd(
      k.head,
      k.words.slice(1).map((w) => w.text),
    )
  );
}

// How many statements run before a pipe into plain output filters at the very
// end: those read what the step printed and run nothing.
function beforeFilters(all: readonly { st: Statement; k: Kind }[]): number {
  let end = all.length;
  while (end > 1 && isOutputFilter(all[end - 1]!, all[end - 2]!.st)) end--;
  return end;
}

function judge(command: string, aliases: ShellAliases): Classification {
  const parsed = parse(command, aliases);
  if ('error' in parsed) {
    // The qualifier's code can spell a commit any way, so nothing around it is read.
    if (parsed.error === QUALIFIER) {
      return {
        kind: 'refuse',
        reason: `${QUALIFIER}, which the gate does not read. Run the command without it`,
      };
    }
    // The shell joins a backslash-newline before it reads anything.
    const flat = command.replaceAll('\\\n', '');
    const tokens = flat.split(/[^\w.:@+-]+/);
    const aliased = tokens.some((w, i) =>
      aliasMentionsGit(w, aliases, tokens.slice(i + 1).join(' ')),
    );
    return MENTION.test(flat) || /\bgit\b/.test(flat) || /\bgit\b/.test(parsed.text) || aliased
      ? {
          kind: 'refuse',
          reason: `the command could not be read (${parsed.error}). Write it so the shell can: close every quote, bracket and heredoc`,
        }
      : { kind: 'none' };
  }
  const sts = parsed.statements;

  const found = hidden(sts, parsed.text, aliases);
  if (found) {
    const { reason, remedy } = typeof found === 'string' ? { reason: found, remedy: SHAPE } : found;
    return { kind: 'refuse', reason: `${reason}. ${remedy}` };
  }

  const all = sts.map((st) => ({ st, k: kindOf(st) }));
  const sensitive = all.find(({ k }) => k.kind === 'git' && records(k.git))?.k;
  if (sensitive?.kind !== 'git') return { kind: 'none' };
  // Named in refusals, so a step refused for sharing a command says what it shared it with.
  const alongside = `alongside \`git ${sensitive.git.sub}\`, which the gate checks as a commit or push`;
  const end = beforeFilters(all);
  const pairs = all.slice(0, end);
  if (end < all.length) {
    const tail = pairs[end - 1]!;
    pairs[end - 1] = { ...tail, st: { ...tail.st, op: '' } };
  }

  let base = '.';
  let dir: string | null = null;
  let added = false;
  let commit: CommitSpec | null = null;
  let history: string | null = null;
  let push: PushSpec | null = null;
  let movedIndex: string | null = null;
  let retargeted: string | null = null;
  for (const [i, { st, k }] of pairs.entries()) {
    if (st.op !== '' && st.op !== '&&' && st.op !== ';' && st.op !== '\n') {
      return {
        kind: 'refuse',
        reason: `a commit or push in a command joined with \`${st.op}\`. ${SHAPE}`,
      };
    }
    if (st.group) return { kind: 'refuse', reason: `a group or function ${alongside}. ${SHAPE}` };
    if (k.kind === 'refuse') return { kind: 'refuse', reason: `${k.reason}. ${k.remedy ?? SHAPE}` };
    if (k.kind === 'assign') continue;
    if (k.kind === 'cd') {
      if (i !== 0) {
        return {
          kind: 'refuse',
          reason:
            'a cd after the first command. Use one cd, first, to the directory the git commands run in (`cd /path/to/repo/sub && git push`)',
        };
      }
      if (k.dir === null) {
        return {
          kind: 'refuse',
          reason: `a cd whose directory is not a literal path, before a commit or push. Write the directory out as a path, \`cd /path/to/repo\`. ${TILDE}`,
        };
      }
      base = k.dir;
      continue;
    }
    if (k.kind === 'other')
      return {
        kind: 'refuse',
        reason: `${k.head ? `\`${k.head}\`` : 'an assignment with a substitution or redirect'} ${alongside}. ${SHAPE}`,
      };
    const g = k.git;
    const d = joinDir(base, g.dirs);
    if (reads(g.sub, g.args)) continue;
    if ((NEUTRAL.has(g.sub) || fastForwardOnly(g)) && !commit && history === null && !push) {
      // A fast-forward moves HEAD, and `--squash` stages what it brings in.
      if (MOVES_INDEX.has(g.sub) || g.sub === 'pull' || g.sub === 'merge') movedIndex = g.sub;
      // Any of them can move HEAD, a branch, an upstream or a remote URL.
      retargeted ??= g.sub;
      continue;
    }
    if (RESTAGE.has(g.sub)) {
      return {
        kind: 'refuse',
        reason: `git ${g.sub} alongside a commit. Run it as its own command first, then commit`,
      };
    }
    if (dir !== null && d !== dir)
      return {
        kind: 'refuse',
        reason:
          'git commands in different directories. Run them all in one: a first `cd <path>`, or the same `git -C <path>` on each',
      };
    dir = d;
    if (g.sub === 'add') {
      if (commit || history || push)
        return { kind: 'refuse', reason: `git add after the commit. ${SHAPE}` };
      // With `;`, a failed add still lets the commit run, on an index the
      // gate never judged.
      if (st.op !== '&&') {
        return {
          kind: 'refuse',
          reason: `git add joined with \`${st.op === '\n' ? 'a newline' : st.op}\`. ${SHAPE}`,
        };
      }
      const refused = addRefusal(g.args);
      if (refused !== null) return { kind: 'refuse', reason: refused.refuse };
      added = true;
    } else if (g.sub === 'push') {
      if (push) {
        return { kind: 'refuse', reason: 'more than one push. Run each push as its own command' };
      }
      const spec = pushSpec(g.args);
      if ('refuse' in spec) return { kind: 'refuse', reason: spec.refuse };
      push = {
        ...spec,
        argv: spec.argv === null ? null : { ...spec.argv, config: g.config },
        // `git rebase <upstream> <branch>` checks the branch out first.
        after: retargeted ?? history ?? commit?.finishes ?? null,
      };
    } else {
      if (g.sub !== 'commit' && !HISTORY.has(g.sub)) {
        return {
          kind: 'refuse',
          reason: `git ${g.sub} ${alongside}. Run \`git ${g.sub}\` as its own command`,
        };
      }
      if (commit || history || push)
        return {
          kind: 'refuse',
          reason: `more than one command that commits, or one after a push. Run each as its own command`,
        };
      if (g.sub === 'commit') {
        if (movedIndex !== null) {
          return {
            kind: 'refuse',
            reason: `git ${movedIndex} before a commit can change what it records. Run it as its own command first, then commit`,
          };
        }
        const spec = commitSpec(g.args);
        if ('refuse' in spec) return { kind: 'refuse', reason: spec.refuse };
        commit = { ...spec, config: g.config };
      } else if (HISTORY.has(g.sub)) {
        const finishes =
          isFinishes(g.sub) && g.args.some((w) => w.text === '--continue') ? g.sub : null;
        if (added && finishes === null)
          return {
            kind: 'refuse',
            reason: `git add before git ${g.sub}. Run the \`git add\` as its own command first, then git ${g.sub}`,
          };
        if (g.sub === 'rebase' && g.args.some(execs)) {
          return {
            kind: 'refuse',
            reason: `git ${g.sub} --exec, which runs commands the gate cannot see. Run the rebase without --exec and each command as its own step afterwards; that runs it once, not after every commit, so ask the user when a per-commit run matters`,
          };
        }
        if (finishes === null) {
          history = g.sub;
        } else if (movedIndex !== null) {
          return {
            kind: 'refuse',
            reason: `git ${movedIndex} before git ${g.sub} --continue can change what it records. Run it as its own command first, then continue`,
          };
        } else {
          commit = { all: false, amend: false, dryRun: false, config: g.config, finishes };
        }
      }
    }
  }
  const at = dir ?? base;
  if (commit) return { kind: 'gated', dir: at, commit, history: null, push };
  if (history !== null) return { kind: 'gated', dir: at, commit: null, history, push };
  if (push) return { kind: 'gated', dir: at, commit: null, history: null, push };
  throw new Error('a command that commits was classified with nothing to gate');
}

function tame(text: string): string {
  return text
    .trim()
    .replaceAll(/[\p{Zs}\t]*\r?\n\s*/gu, ' ⏎ ')
    .replaceAll(/[\p{Zs}\t]+/gu, ' ')
    .replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '\u{FFFD}');
}

// gh's own commands (gh 2.105.0's `gh --help`). Any other word is a gh alias
// or an extension, which the gate does not read.
const GH_COMMANDS = new Set([
  'agent-task',
  'alias',
  'api',
  'attestation',
  'auth',
  'browse',
  'cache',
  'codespace',
  'cs',
  'completion',
  'config',
  'copilot',
  'discussion',
  'event',
  'extension',
  'ext',
  'extensions',
  'gist',
  'gpg-key',
  'help',
  'issue',
  'label',
  'licenses',
  'org',
  'pr',
  'preview',
  'project',
  'release',
  'repo',
  'ruleset',
  'run',
  'search',
  'secret',
  'skill',
  'ssh-key',
  'status',
  'variable',
  'version',
  'workflow',
]);
// The verbs of the groups the ladder reads; any other word there is an alias
// (`pr m`), so it asks.
const GH_VERBS: Record<string, ReadonlySet<string>> = {
  pr: new Set([
    'create',
    'new',
    'list',
    'ls',
    'status',
    'checkout',
    'co',
    'checks',
    'close',
    'comment',
    'diff',
    'edit',
    'lock',
    'merge',
    'ready',
    'reopen',
    'revert',
    'review',
    'unlock',
    'update-branch',
    'view',
  ]),
  issue: new Set([
    'create',
    'new',
    'list',
    'ls',
    'status',
    'close',
    'comment',
    'delete',
    'develop',
    'edit',
    'lock',
    'pin',
    'reopen',
    'transfer',
    'unlock',
    'unpin',
    'view',
  ]),
  release: new Set([
    'create',
    'new',
    'list',
    'ls',
    'delete',
    'delete-asset',
    'download',
    'edit',
    'upload',
    'verify',
    'verify-asset',
    'view',
  ]),
};

// gh's options that take a value: `gh -R o/r pr create`, `gh pr -R o/r create`.
const GH_VALUE = new Set(['-R', '--repo', '--hostname']);
// `gh pr merge`'s options that take a value.
const MERGE_VALUE = new Set([
  '-b',
  '--body',
  '-F',
  '--body-file',
  '-t',
  '--subject',
  '--match-head-commit',
  '-A',
  '--author-email',
]);
const RELEASE_WRITES = new Set(['create', 'new', 'edit', 'delete', 'delete-asset', 'upload']);
// The `gh release` options that take a value as the next word.
const RELEASE_VALUE = new Set([
  '-t',
  '--title',
  '-n',
  '--notes',
  '-F',
  '--notes-file',
  '--target',
  '--discussion-category',
  '--notes-start-tag',
  '--tag',
  '-R',
  '--repo',
]);

const renames = (w: Word) => w.text === '--tag' || w.text.startsWith('--tag=');

// Whether a run-time word could expand into an option such as `--tag`.
function mayBeOption(w: Word, prev: Word | undefined): boolean {
  if (!w.dynamic) return false;
  if (w.splits) return true;
  if (prev !== undefined && !prev.dynamic && RELEASE_VALUE.has(prev.text)) return false;
  return /^[$`]/.test(w.text) || (w.text.startsWith('-') && !/^--[\w-]+=/.test(w.text));
}

// Read only from the first word after the verb: gh's grouped short options
// make any other position ambiguous.
function releaseTagOf(before: Word[], rest: Word[]): string | null {
  const [first, ...after] = rest;
  if (first === undefined || first.dynamic || first.text.startsWith('-')) return null;
  if (before.length > 0) return null;
  const unread = after.some((w, i) => renames(w) || mayBeOption(w, i === 0 ? first : after[i - 1]));
  return unread ? null : first.text;
}
// Read as text when the command does not parse: opening a pull request, and
// any other gh write, which then cannot be read further.
const GH_PR = /\bgh\b[^|;&\n]*\bpr\s+(?:[^\s;&|]+\s+)*?(create|new|ready)\b/;
const GH_WRITE =
  /\bgh\b[^|;&\n]*\b((pr\s+(?:[^\s;&|]+\s+)*?(merge|review|comment)|issue\s+(?:[^\s;&|]+\s+)*?comment|release\s+(?:[^\s;&|]+\s+)*?(create|new|edit|delete|upload))\b|api\s(?:[^|;&\n]*\s)?(-X|--method|-[fF]|--field|--raw-field|--input))/;

const isRepo = (t: string) => t === '-R' || t === '--repo';
const namesRepo = (t: string) => isRepo(t) || t.startsWith('--repo=') || /^-R./.test(t);

// The repository an option names: `-R o/r`, `-Ro/r`, `--repo o/r`, `--repo=o/r`.
function repoAt(words: Word[], i: number): Word | null {
  const w = words[i];
  const t = w?.text ?? '';
  if (w && t.startsWith('--repo=')) return { ...w, text: t.slice('--repo='.length) };
  if (w && /^-R./.test(t)) return { ...w, text: t.slice(2) };
  return words[i + 1] ?? null;
}

// Skips options from `from`, noting the repository one names.
function pastOptions(words: Word[], from: number, into: { repo: Word | null }): number {
  let i = from;
  while (words[i]?.text.startsWith('-')) {
    const t = words[i]?.text ?? '';
    if (namesRepo(t)) into.repo = repoAt(words, i);
    i += GH_VALUE.has(t) ? 2 : 1;
  }
  return i;
}

// Go's strconv.ParseBool, which gh's flags use: `--approve=0` is unset.
const FALSE = new Set(['0', 'f', 'F', 'false', 'False', 'FALSE']);

// Whether a gh boolean flag is set, as gh's flag parser reads it: `--name`,
// `--name=<true>`, or its letter in a short cluster before a letter that takes
// the rest as its value (`-ab LGTM` approves, `-a=false` does not).
function flagSet(words: Word[], long: string, short: string | null, valueLetters: string): boolean {
  return words.some(({ text: t }) => {
    if (t === `--${long}`) return true;
    if (t.startsWith(`--${long}=`)) return !FALSE.has(t.slice(long.length + 3));
    if (short === null || !/^-[^-]/.test(t)) return false;
    for (let i = 1; i < t.length; i++) {
      const letter = t.charAt(i);
      if (letter === short) return t[i + 1] === '=' ? !FALSE.has(t.slice(i + 2)) : true;
      if (valueLetters.includes(letter)) return false;
    }
    return false;
  });
}

// The branch one literal `--head` or `-H` of `gh pr create` names in this
// repository; null for none, several, a word built at run time, `owner:branch`
// or `--repo`, so a grant that names its head never fits a guess.
const REPO_FLAG = /^(-R|--repo)(=|$)|^-R./;

function headOf(rest: Word[], before: Word[]): string | null {
  if ([...before, ...rest].some((w) => w.dynamic || REPO_FLAG.test(w.text))) return null;
  const heads = rest.flatMap(({ text: t }, i) => {
    if (t === '--head' || t === '-H') return [rest[i + 1]?.text ?? ''];
    if (t.startsWith('--head=')) return [t.slice('--head='.length)];
    if (/^-H./.test(t)) return [t.slice(2).replace(/^=/, '')];
    return [];
  });
  const [head, ...more] = heads;
  return head !== undefined && more.length === 0 && /^(?!-)[\w./-]+$/.test(head) ? head : null;
}

// Whether a word built at run time may be a flag or a selector rather than
// the value of an option that takes one (`-b "$BODY"`, `--subject="$S"`,
// `-b"$BODY"`). Unquoted, a value may split into words that are flags.
function builtArgs(rest: Word[], values: ReadonlySet<string>): boolean {
  return rest.some((w, i) => {
    if (!w.dynamic) return false;
    if (w.splits) return true;
    if (values.has(rest[i - 1]?.text ?? '')) return false;
    const option = /^(--[^=]+)=/.exec(w.text)?.[1] ?? /^(-[^-])./.exec(w.text)?.[1];
    return option === undefined || !values.has(option);
  });
}

// Whether a short-option cluster holds a letter that takes a value after its
// first (`-db 166`, `-sbt`): gh gives it the next word or the rest of the
// cluster. A value letter first is that option with its value (`-tTitle`).
function valueInCluster(t: string): boolean {
  if (!/^-[^-]/.test(t)) return false;
  const letters = t.slice(2).split('=')[0] ?? '';
  return !MERGE_VALUE.has(t.slice(0, 2)) && !namesRepo(t) && /[bFtAR]/.test(letters);
}

// What hides the pull request or repository a `gh pr merge` reaches, skipping
// option values (`-b -sb` is a body): such a cluster, or a word after `--`,
// which gh takes as the selector even when it starts with `-`.
function hiddenTarget(rest: Word[]): { why: string; remedy: string } | null {
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i]?.text ?? '';
    if (t === '--') {
      if (i + 1 === rest.length) return null;
      return {
        why: 'a word after `--` in `gh pr merge` is its selector, which the gate does not look up',
        remedy: 'Name the pull request by number, without `--`.',
      };
    }
    if (MERGE_VALUE.has(t) || isRepo(t)) i++;
    else if (valueInCluster(t)) {
      return {
        why: `in \`${t}\`, a letter after the first takes the next word or the rest of the cluster as its value, which hides the pull request or repository \`gh pr merge\` reaches`,
        remedy: 'Write `-b`, `-F`, `-t`, `-A` and `-R` as options of their own (`-s -b "…"`).',
      };
    }
  }
  return null;
}

const REVIEW_VALUE = new Set(['-b', '--body', '-F', '--body-file', '-R', '--repo']);
const CLOSE_VALUE = new Set(['-c', '--comment', '-R', '--repo']);

// Whether `gh pr close` deletes the branch, reading its words as gh does: the
// word after a value option is its value, and `--` ends the options. Only a
// literal flag counts, as for `gh release delete --cleanup-tag`.
function closeDeletes(words: Word[]): boolean {
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    if (word.text === '--') return false;
    if (CLOSE_VALUE.has(word.text)) i++;
    else if (flagSet([word], 'delete-branch', 'd', 'cR')) return true;
  }
  return false;
}

// `gh pr comment` or `gh issue comment`: `--delete-last` takes back the
// comment rather than writing one.
function commentOf(rest: Word[], repo: Word | null, context: GhContext): GhAction {
  const lookup = lookupOf(rest, repo, context, REVIEW_VALUE);
  return flagSet(rest, 'delete-last', null, '')
    ? { kind: 'comment', moderates: true, lookup }
    : { kind: 'comment', lookup };
}

// What a `gh pr` command names for `gh pr view` to look up, or why it cannot be.
function lookupOf(
  rest: Word[],
  repo: Word | null,
  context: GhContext,
  values: ReadonlySet<string> = MERGE_VALUE,
): readonly string[] | Unlookable {
  let selector: Word | null = null;
  let target = repo;
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i]?.text ?? '';
    if (namesRepo(t)) {
      target = repoAt(rest, i);
      if (isRepo(t)) i++;
    } else if (values.has(t)) i++;
    else if (!t.startsWith('-') && selector === null) selector = rest[i] ?? null;
  }
  const named = selector === null ? {} : { selector: selector.text };
  if (context === 'beside') return { cannot: 'beside', ...named };
  if (context === 'elsewhere' || target?.dynamic) return { cannot: 'elsewhere', ...named };
  return [...(selector ? [selector.text] : []), ...(target ? ['--repo', target.text] : [])];
}

// Whether `--auto` is set as a flag, not taken as an option's value: in
// `--body --auto` it is the body, and gh merges at once.
function autoSet(rest: Word[]): boolean {
  const flags = rest.filter((_, i) => {
    const before = rest[i - 1]?.text ?? '';
    return !MERGE_VALUE.has(before) && before !== '-R' && before !== '--repo';
  });
  return flagSet(flags, 'auto', null, '');
}

// `before` holds the options gh reads for merge ahead of its verb (`gh pr
// --admin merge 46`).
function mergeOf(before: Word[], rest: Word[], repo: Word | null, context: GhContext): GhAction {
  const all = [...before, ...rest];
  return {
    kind: 'merge',
    admin: flagSet(all, 'admin', null, ''),
    auto: autoSet(all),
    lookup: lookupOf(rest, repo, context),
  };
}

// gh prints help and stops, unless an option takes the word as its value:
// `-b --help` merges. After any option it counts as a value, so `--admin
// --help` still asks, and `--help=false` or xargs input can turn it off.
function asksHelp(words: Word[], fed: boolean): boolean {
  if (fed) return false;
  const end = words.findIndex((w) => w.text === '--');
  const args = end === -1 ? words : words.slice(0, end);
  if (args.some((w) => w.text.startsWith('--help='))) return false;
  return args.some((w, i) => {
    if (w.text !== '-h' && w.text !== '--help') return false;
    const before = args[i - 1];
    return before === undefined || (!before.dynamic && !before.text.startsWith('-'));
  });
}

// github/gh-stack 0.2's commands, by what each does beyond this clone
// (its skill's references/commands.md, read 2026-10-18).
const STACK_LOCAL = new Set([
  'view',
  'checkout',
  'up',
  'down',
  'top',
  'bottom',
  'trunk',
  'init',
  'alias',
  'help',
]);
const STACK_PUSHES = new Set(['push', 'sync', 'submit', 'link'] as const);
// `gh stack link`'s options that take the next word (v0.2.1's `--help`).
const LINK_VALUED = new Set(['--base', '--remote']);
// The verbs that rewrite this clone's commits, as `git rebase` does.
const STACK_REWRITES = new Set(['rebase', 'sync']);
const BARE_HELP = new Set(['--help', '-h']);

function stackAt(words: Word[], from: number, context: GhContext, fed: boolean): GhAction | null {
  const verb = words[from];
  if (verb === undefined)
    return fed ? { kind: 'unread', why: 'its gh stack command comes from its input' } : null;
  if (verb.dynamic) return { kind: 'unread', why: 'its gh stack command is built at run time' };
  // An option's value could be the word read as the verb (`--remote view push`).
  if (verb.text.startsWith('-')) {
    return {
      kind: 'unread',
      why: 'an option before the gh stack command can take the next word as its value, which hides the command',
      remedy: 'Put the options after the command (`gh stack push --remote origin`).',
    };
  }
  const rest = words.slice(from + 1);
  const v = verb.text;
  if (STACK_LOCAL.has(v)) return null;
  if (v === 'rebase') {
    // A continue commits the conflict's resolution, which no review covers here.
    return fed || rest.some((w) => w.dynamic || /^--continue(=|$)/.test(w.text))
      ? {
          kind: 'unread',
          why: '`gh stack rebase --continue` commits a conflict resolution, which the gate judges only as `git rebase --continue`',
          remedy:
            'Tell the user the stack rebase stopped on a conflict, show them the resolution, and let them run `gh stack rebase --continue`, or run `gh stack rebase --abort`.',
        }
      : null;
  }
  if (v === 'add') {
    // Every option of add stages or commits (`-A`, `-u`, `-m`, `-Am"x"`).
    return fed || rest.some((w) => w.dynamic || w.text.startsWith('-'))
      ? {
          kind: 'unread',
          why: '`gh stack add` with an option stages or commits, which the gate judges only as `git commit`',
          remedy: 'Commit with `git commit`, then run `gh stack add <branch>` with no options.',
        }
      : null;
  }
  if (v === 'unstack') {
    // `--local=false` after `--local` would reach GitHub after all.
    const local =
      !fed &&
      rest.some((w) => w.text === '--local') &&
      rest.every((w) => !w.dynamic && !w.text.startsWith('--local='));
    return local
      ? null
      : {
          kind: 'unread',
          why: '`gh stack unstack` removes the stack on GitHub, which no request of the user reads yet',
          remedy: `${HAND_OVER}, or run \`gh stack unstack --local\`.`,
        };
  }
  if (v === 'modify' || v === 'switch') {
    return {
      kind: 'unread',
      why: `\`gh stack ${v}\` is interactive, with no path an agent can drive`,
      remedy:
        'Use `gh stack up`, `down`, `top` or `bottom` to move, or rebuild with `gh stack unstack --local` and `gh stack init`.',
    };
  }
  if (STACK_PUSHES.has(v as 'push')) {
    if (fed || rest.some((w) => w.dynamic)) {
      return {
        kind: 'unread',
        why: `the arguments of \`gh stack ${v}\` are built at run time or come from its input`,
        remedy: WRITE_ARGS,
      };
    }
    const step = v as 'push' | 'sync' | 'submit' | 'link';
    if (context !== 'fixed') {
      return {
        kind: 'stack',
        step,
        where: {
          unread:
            context === 'beside'
              ? 'it runs beside other commands, which can change where it runs or what it pushes'
              : 'it runs in another directory or repository, which the gate does not read',
        },
      };
    }
    const named = rest.flatMap((w, i) =>
      w.text === '--remote'
        ? [rest[i + 1]?.text ?? '']
        : w.text.startsWith('--remote=')
          ? [w.text.slice(9)]
          : [],
    );
    const [remote, ...more] = named;
    if (more.length > 0 || remote === '') {
      return {
        kind: 'stack',
        step,
        where: { unread: '`--remote` is given more than once or with no remote' },
      };
    }
    if (step !== 'link') return { kind: 'stack', step, where: { remote: remote ?? null } };
    // Any other argument is a branch `link` pushes as `refs/heads/<name>`.
    // A URL is a pull request. A number is read as one too, though gh-stack
    // also pushes a local branch of that name: one only a digits-only default
    // branch would make matter.
    const branches = rest
      .filter(
        (w, i) =>
          !w.text.startsWith('-') &&
          !LINK_VALUED.has(rest[i - 1]?.text ?? '') &&
          !/^(https?:\/\/|\d+$)/i.test(w.text),
      )
      .map((w) => w.text);
    return { kind: 'stack', step, where: { remote: remote ?? null }, branches };
  }
  if (v === 'merge') {
    if (fed || rest.some((w) => w.dynamic)) {
      return {
        kind: 'unread',
        why: 'the arguments of `gh stack merge` are built at run time or come from its input',
        remedy: WRITE_ARGS,
      };
    }
    // gh-stack has no `--repo`: it merges where gh finds the repository.
    if (context !== 'fixed') return { kind: 'stack-merge', target: { cannot: context } };
    const target = rest.find(
      (w, i) => !w.text.startsWith('-') && rest[i - 1]?.text !== '--merge-method',
    );
    if (target === undefined) return { kind: 'stack-merge', target: { cannot: 'unnamed' } };
    if (!/^\d{1,9}$/.test(target.text)) {
      return {
        kind: 'unread',
        why: `\`gh stack merge ${target.text}\` names no stack or pull request by number`,
        remedy: 'Name it by number.',
      };
    }
    return { kind: 'stack-merge', target: Number(target.text) };
  }
  return {
    kind: 'unread',
    why: `\`gh stack ${v}\` is not a gh-stack command the gate reads`,
    remedy: '`gh stack --help` lists its commands; check the spelling.',
  };
}

// Whether the command runs `gh stack rebase` or `gh stack sync`, which rewrite
// commits as `git rebase` does: `alone` when it is the whole command, so the
// gate watches it as a history step; `joined` beside anything else.
function stackRewrite(
  command: string,
  aliases: ShellAliases = new Map(),
): 'alone' | 'joined' | null {
  const parsed = parse(command, aliases);
  if ('error' in parsed) return null;
  let found = false;
  let nested = false;
  every(parsed.statements, (st, inner) => {
    for (const [at, word] of st.words.entries()) {
      if (basename(word.text) !== 'gh') continue;
      // gh's own options before `stack`, skipped as ghAt skips them.
      const sub = pastOptions(st.words, at + 1, { repo: null });
      if (st.words[sub]?.text !== 'stack') continue;
      if (!STACK_REWRITES.has(st.words[sub + 1]?.text ?? '')) continue;
      // Only a bare help request is let off: any other argument, or input from
      // xargs, can turn help off (`-h=false`) and rebase after all.
      const args = st.words.slice(sub + 2);
      const fed = st.words.slice(0, at).some((w) => FROM_INPUT.has(basename(w.text)));
      if (!fed && args.length > 0 && args.every((w) => BARE_HELP.has(w.text))) continue;
      found = true;
      nested ||= inner;
    }
    return null;
  });
  if (!found) return null;
  const only = parsed.statements.length === 1 && !nested;
  const st = parsed.statements[0];
  return only && st !== undefined && (st.op === '' || st.op === '\n') ? 'alone' : 'joined';
}

// The gh command at `at`. An alias or extension is not read, so the agent
// writes gh's own words; `fed` is xargs or parallel supplying the rest.
function ghAt(
  words: Word[],
  at: number,
  context: GhContext,
  fed: boolean,
): GhAction | GhAction[] | null {
  const seen = { repo: null as Word | null };
  const sub = pastOptions(words, at + 1, seen);
  const group = words[sub]?.text;
  const fromInput = { kind: 'unread', why: 'its gh command comes from its input' } as const;
  if (group === undefined) return fed ? fromInput : null;
  if (words[sub]?.dynamic) return { kind: 'unread', why: 'its gh command is built at run time' };
  // `gh --hostname h …` sends it to another host.
  const host = words.slice(at + 1, sub).some((w) => /^--hostname(=|$)/.test(w.text));
  if (group === 'stack') {
    const moved = host || seen.repo !== null;
    return asksHelp(words.slice(at + 1), fed)
      ? null
      : stackAt(words, sub + 1, moved ? 'elsewhere' : context, fed);
  }
  if (!GH_COMMANDS.has(group)) {
    return {
      kind: 'unread',
      why: `\`gh ${group}\` is a gh alias or extension, which the gate does not read`,
    };
  }
  if (asksHelp(words.slice(at + 1), fed)) return null;
  if (group === 'api') {
    return apiActions(words.slice(sub + 1), host ? 'elsewhere' : context, fed);
  }
  const verbs = GH_VERBS[group];
  if (verbs === undefined) return null;
  const verbAt = pastOptions(words, sub + 1, seen);
  const verb = words[verbAt]?.text;
  if (verb === undefined) return fed ? fromInput : null;
  if (words[verbAt]?.dynamic) return { kind: 'unread', why: 'its gh command is built at run time' };
  if (!verbs.has(verb)) {
    return {
      kind: 'unread',
      why: `\`gh ${group} ${verb}\` is a gh alias, which the gate does not read`,
    };
  }
  const w = words;
  const rest = w.slice(verbAt + 1);
  const before = [...w.slice(at + 1, sub), ...w.slice(sub + 1, verbAt)];
  // A flag built at run time or fed by xargs could approve, merge with
  // --admin or point --repo elsewhere, which the words do not show.
  const unreadArgs = {
    kind: 'unread',
    why: `the arguments of \`gh pr ${verb}\` are built at run time or come from its input`,
    remedy: WRITE_ARGS,
  } as const;
  if (group === 'pr') {
    if (verb === 'revert') return { kind: 'pr', does: 'revert' };
    if (verb === 'create' || verb === 'new') {
      const fixed = context === 'fixed' && seen.repo === null && !fed;
      const head = fixed ? headOf(rest, before) : null;
      return head === null ? { kind: 'pr' } : { kind: 'pr', head };
    }
    if (verb === 'merge') {
      if (fed || builtArgs(rest, new Set([...MERGE_VALUE, '-R', '--repo']))) return unreadArgs;
      const hidden = hiddenTarget(rest);
      if (hidden) return { kind: 'unread', ...hidden };
      // gh reads merge's options before the verb too (`gh pr -db merge 46`).
      const early = before.find((x) => MERGE_VALUE.has(x.text) || valueInCluster(x.text));
      if (early) {
        return {
          kind: 'unread',
          why: `\`${early.text}\` before \`merge\` can take a later word as its value, which hides the pull request or repository it reaches`,
          remedy:
            'Put the options after `merge`, writing `-b`, `-F`, `-t`, `-A` and `-R` on their own.',
        };
      }
      return mergeOf(before, rest, seen.repo, context);
    }
    if (verb === 'review') {
      if (fed || builtArgs(rest, REVIEW_VALUE)) return unreadArgs;
      const approves = flagSet([...before, ...rest], 'approve', 'a', 'bFR');
      const lookup = lookupOf(rest, seen.repo, context, REVIEW_VALUE);
      return { kind: approves ? 'approve' : 'comment', lookup };
    }
    if (verb === 'comment') return commentOf(rest, seen.repo, context);
    // `--delete-branch` deletes the pull request's branch on GitHub too.
    if (verb === 'close') {
      if (!closeDeletes([...before, ...rest])) return null;
      const gone = asking("it deletes the pull request's branch", false, {
        unknown: true,
        remedy:
          'Close it without `--delete-branch`, then delete the branch with `git push origin --delete <branch>`, which asks the user by name.',
      });
      return { kind: 'push', ref: gone };
    }
    // `--undo` turns it back into a draft, which asks nobody to review it.
    if (verb === 'ready') {
      // A value built at run time may be `false`, which marks it ready.
      const built = rest.some((w) => w.dynamic && w.text.startsWith('--undo='));
      return flagSet(rest, 'undo', null, '') && !built ? null : { kind: 'pr', does: 'ready' };
    }
    // Merges or rebases the base into the pull request's own branch.
    if (verb === 'update-branch') {
      if (fed || builtArgs(rest, new Set(['-R', '--repo']))) return unreadArgs;
      if (flagSet(rest, 'rebase', null, '')) {
        const remedy =
          'Give the user the command to run themselves, or run it without `--rebase` if a merge of the base will do.';
        return {
          kind: 'push',
          ref: asking("it rebases the pull request's branch", true, { remedy }),
        };
      }
      const lookup = lookupOf(rest, seen.repo, context);
      return 'cannot' in lookup
        ? {
            kind: 'push',
            ref: asking('the pull request it updates cannot be looked up', false, {
              remedy: 'Run it on its own, with `--repo` when it is in another repository.',
            }),
          }
        : { kind: 'push', ref: { head: lookup } };
    }
  }
  // An issue shares its number space with pull requests, so a grant names either alike.
  if (group === 'issue' && verb === 'comment') return commentOf(rest, seen.repo, context);
  if (group === 'release' && RELEASE_WRITES.has(verb)) {
    const tag = fed ? null : releaseTagOf(before, rest);
    const cleans = rest.some((w) => /^--cleanup-tag(=|$)/.test(w.text));
    if (verb !== 'delete' || !cleans) return { kind: 'release', tag };
    const gone =
      tag === null
        ? asking("it deletes the release's tag, which the gate cannot name", false, {
            unknown: true,
          })
        : asking(`it deletes the tag \`${tag}\``, false, { tag, deletes: true });
    return [
      { kind: 'release', tag },
      { kind: 'push', ref: gone },
    ];
  }
  return null;
}

const LEADS = new Set(['!', '{', 'if', 'then', 'else', 'elif', 'do', 'while', 'until']);
const FIND_RUNS = /^-(exec|execdir|ok|okdir)$/;

// As for git, `gh` or a publisher at any word runs unless the first word is a data command:
// `timeout 60 gh pr create`, `sudo -u bot gh …`. Quoted text is not read, so
// `bash -c "gh pr create"` goes unseen: a well-meaning agent writes it plainly.
function ghActionsOf(st: Statement, alone: boolean): GhAction[] {
  // `if [ -x gh ]; then` tests as surely as `[ -x gh ]` does.
  const at = Math.max(
    0,
    st.words.findIndex((w) => !LEADS.has(w.text)),
  );
  const first = basename(st.words[at]?.text ?? '');
  // `gh` is a data command to the git check: what it is given never runs git.
  if (first !== 'gh' && DATA.has(first)) return [];
  // `for x in a gh b` lists words to the statement's end; zsh's `for x (a b)
  // gh pr merge 5` has no `in` and runs what follows.
  if ((first === 'for' || first === 'select') && st.words[at + 2]?.text === 'in') return [];
  const found: GhAction[] = [];
  const published = publishActionsOf(st.words);
  // `find` runs a program only after one of its actions: a path before them is
  // a file it searches (`find ~/.config/gh -name '*.yml'`).
  const program = programAt(st.words);
  const runsFrom =
    program !== null && basename(st.words[program]!.text) === 'find'
      ? st.words.findIndex((w, i) => i > program && FIND_RUNS.test(w.text))
      : 0;
  for (const [at, word] of st.words.entries()) {
    const publish = published.get(at);
    if (publish) found.push(publish);
    if (basename(word.text) !== 'gh') continue;
    if (runsFrom === -1 || at < runsFrom) continue;
    const before = st.words.slice(0, at);
    const fed = before.some((w) => FROM_INPUT.has(basename(w.text)));
    // `env -C dir`, `sudo -D dir`: the merge runs where the lookup does not.
    // gh finds its repository through git, so GIT_DIR= and the like move it too.
    const moved = before.some((w) => /^(GH_(REPO|HOST)|GIT_\w+)=|^-[CD]|^--chdir/.test(w.text));
    const context = moved ? 'elsewhere' : alone ? 'fixed' : 'beside';
    const action = ghAt(st.words, at, context, fed);
    if (Array.isArray(action)) found.push(...action);
    else if (action) found.push(action);
  }
  return found;
}

// A stack push or submit run after `cd <dir> &&`, set only when it is the
// command's one gh action, so placing it drops no other.
export type MovedStack = Readonly<{
  dir: string;
  // The action as read alone, which placing it at `dir` passes on unchanged.
  action: { kind: 'stack'; step: 'push' | 'submit'; where: { remote: string | null } };
}>;

// `cd <dir> && gh stack push|submit`, the one shape that moves a stack push, as
// `git push` takes its leading cd. `&&` only, so a failed cd never runs the push
// here; `sync` rewrites, so stackRewrite keeps it alone.
function movedStack(command: string, aliases: ShellAliases): MovedStack | null {
  const parsed = parse(command, aliases);
  if ('error' in parsed) return null;
  const all = parsed.statements.map((st) => ({ st, k: kindOf(st) }));
  const [cd, next] = all;
  if (beforeFilters(all) !== 2 || cd === undefined || next === undefined) return null;
  if (cd.k.kind !== 'cd' || cd.k.dir === null || cd.st.op !== '&&') return null;
  const [a, ...more] = ghActionsOf(next.st, true);
  if (a?.kind !== 'stack' || more.length > 0 || !('remote' in a.where)) return null;
  if (a.step !== 'push' && a.step !== 'submit') return null;
  return { dir: cd.k.dir, action: { kind: 'stack', step: a.step, where: a.where } };
}

// Every gh command or package publish in the command that opens, merges,
// approves, comments on, releases or pushes, read as text when the command
// does not parse.
function ghActions(command: string, aliases: ShellAliases = new Map()): GhAction[] {
  const parsed = parse(command, aliases);
  if ('error' in parsed) {
    const found: GhAction[] = [];
    if (GH_PR.test(parsed.text)) found.push({ kind: 'pr' });
    if (GH_WRITE.test(parsed.text) || PUBLISH_TEXT.test(parsed.text)) {
      found.push({ kind: 'unread', why: 'it does not parse', remedy: 'Write it so it parses.' });
    }
    return found;
  }
  const found: GhAction[] = [];
  const all = parsed.statements.map((st) => ({ st, k: kindOf(st) }));
  const alone = beforeFilters(all) === 1;
  every(parsed.statements, (st, nested) => {
    found.push(...ghActionsOf(st, alone && !nested));
    const runner = ghInCode(st, parsed.text, aliases);
    if (runner !== null) {
      found.push({
        kind: 'unread',
        why: `a gh command that writes, run by \`${runner}\``,
        remedy: 'Run the gh command itself, written out.',
      });
    }
    return null;
  });
  return found;
}

// The gh steps ghActionsOf reads that GH_WRITE and GH_PR leave out.
const GH_STEP =
  /\bgh\b[^|;&\n]*\b(stack\s+(push|sync|submit|link|merge)|pr\s+(?:[^\s;&|]+\s+)*?(update-branch|revert))\b/;

// Text has no argument boundaries to trust, so nothing in it, help included,
// exempts a match; `['gh', 'pr', 'merge']` reads as the command.
function ghWrites(code: string): boolean {
  const text = code
    .replaceAll(/\\\r?\n/g, ' ')
    .replaceAll(/['"]\s*,\s*['"]|\[\s*['"]|['"]\s*\]/g, ' ');
  return GH_WRITE.test(text) || GH_PR.test(text) || GH_STEP.test(text) || PUBLISH_TEXT.test(text);
}

// The program that runs a gh write as code it is given: a word holding a
// command line, or, for a shell given no script, the text piped to it. Shell
// code (`bash -c '…'`, `eval '…'`, `su -c '…'`) is parsed and read as a command
// written out would be; another language's (`python -c`, `node -e`) is matched
// as text. Plain words (`sudo gh pr merge 5`, `sudo npm publish`) are read
// where they stand.
function ghInCode(st: Statement, text: string, aliases: ShellAliases): string | null {
  // gh's own words and a data command's (`rg -e bash`, `gh pr comment -b bash`) run nothing.
  const command = st.words.find((w) => assignmentName(w) === null);
  const first = basename(command?.text ?? '');
  if (first === 'gh' || DATA.has(first)) return null;
  for (const [i, w] of st.words.entries()) {
    const name = basename(w.text);
    if (w.dynamic || name === 'gh' || FROM_INPUT.has(name)) continue;
    // A wrapper's program is read when the loop reaches it.
    if (WRAPS.has(name)) continue;
    // `.` runs a file only as the command, not as `find .`'s path.
    if (!interprets(name) || ((name === '.' || name === 'source') && w !== command)) continue;
    const rest = st.words.slice(i + 1);
    const shellCode = SHELLS.has(name) || SHELL_RUNNERS.has(name);
    // Each word is tested alone, so plain words (`sudo gh pr merge 5`) never join
    // into a match; code that runs a program holds a space or a string literal,
    // which a file name like `npm-publish.js` does not.
    const code = rest.filter((x) => (shellCode ? /\s/ : /[\s'"]/).test(x.text)).map((x) => x.text);
    if (code.some((c) => (shellCode ? ghActions(c, aliases).length > 0 : ghWrites(c)))) return name;
    // Given no script, it runs its heredoc or pipe (`python3 -`, `| node`).
    // A language only as the program run, not as `nvm use node`'s argument.
    const runs = st.words
      .slice(0, i)
      .every(
        (x) => assignmentName(x) !== null || x.text.startsWith('-') || WRAPS.has(basename(x.text)),
      );
    // Behind other words a bare `node` may be a path (`tee bin/node`), so it needs its `-`.
    const scriptless = SHELLS.has(name)
      ? rest.every((x) => x.text.startsWith('-') && x.text !== '-c')
      : runsLanguage(name) && (runs || rest.length > 0) && rest.every((x) => x.text === '-');
    if (!scriptless) continue;
    // Behind a wrapper the gate does not know (`uv run`, `timeout 60`), only the
    // statement's own heredoc is read, so `nvm use node && …` stays clean.
    const input = SHELLS.has(name) || runs ? text : st.heredocs.map((h) => h.body).join('\n');
    if (ghWrites(input)) return name;
  }
  return null;
}

// `mise exec -c` runs shell code in all its option forms, so mise keeps the text check.
const WRAPS = new Set(['sudo', 'doas', 'find', 'uv']);

// The command as the gate's push refusal quotes it: every line, runs of spaces
// collapsed, and characters that could hide or reorder text replaced. A
// command that uses shell aliases also shows their expansion, which is what runs.
export function shownCommand(command: string, aliases: ShellAliases = new Map()): string {
  const raw = tame(command);
  const expanded = tame(parse(command, aliases).text);
  return expanded === raw ? raw : `${raw} (aliases expanded: ${expanded})`;
}

export type AliasCall = Readonly<{ sub: string; inline: string | null }>;

// What the gate asks of a Bash command. `touchesGate` is whether it writes the
// gate's settings or removes the plugin from `marketplace`.
export type CommandReading = Readonly<{
  classification: Classification;
  gh: readonly GhAction[];
  movedStack: MovedStack | null;
  aliasCalls: readonly AliasCall[];
  stackRewrite: 'alone' | 'joined' | null;
  touchesGate: boolean;
}>;

function once<T>(read: () => T): () => T {
  let kept: { value: T } | null = null;
  return () => (kept ??= { value: read() }).value;
}

// Each answer is read when first asked for, so a caller that skips one never
// pays for it or for a throw inside it: the Bash hook's failure handler reads
// the command after the settings check threw, and must not run that check again.
export function readCommand(
  command: string,
  aliases: ShellAliases = new Map(),
  marketplace: string | null = null,
): CommandReading {
  const classification = once(() => classify(command, aliases));
  const gh = once(() => ghActions(command, aliases));
  const moved = once(() => (gh().length === 1 ? movedStack(command, aliases) : null));
  const calls = once(() => possibleAliases(command, aliases));
  const rewrite = once(() => stackRewrite(command, aliases));
  const touches = once(() => bashTouchesGate(command, marketplace, aliases));
  return {
    get classification() {
      return classification();
    },
    get gh() {
      return gh();
    },
    get movedStack() {
      return moved();
    },
    get aliasCalls() {
      return calls();
    },
    get stackRewrite() {
      return rewrite();
    },
    get touchesGate() {
      return touches();
    },
  };
}

// Whether a command the gate failed on holds no step it guards. A reading
// that throws counts as a step: the Bash hook's failure handler asks this, and
// a throw from that handler would let the command run.
export function quietReading(r: CommandReading): boolean {
  try {
    return (
      r.classification.kind === 'none' &&
      r.aliasCalls.length === 0 &&
      r.gh.length === 0 &&
      r.stackRewrite === null
    );
  } catch {
    return false;
  }
}

// The first of `calls` that runs a git alias which commits or pushes, read
// against `git config --get-regexp '^alias\.'` output. A call's own
// `-c alias.<sub>=…` overrides the configured one for that call alone.
export function committingAlias(config: string, calls: readonly AliasCall[]): string | null {
  const defined = new Map<string, string>();
  for (const line of config.split('\n')) {
    const m = /^alias\.(\S+)\s(.*)$/.exec(line);
    if (m?.[1] && m[2] !== undefined) defined.set(m[1], m[2]);
  }
  const lookup = (a: AliasCall) => (name: string) =>
    name === a.sub && a.inline !== null ? a.inline : (defined.get(name) ?? null);
  return calls.find((a) => aliasCommits(a.sub, lookup(a)))?.sub ?? null;
}
