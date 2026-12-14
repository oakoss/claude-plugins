// Decides whether a change to a settings file switches or configures
// review-cycle. Pure.
//
// Claude Code reloads a plugin when user settings change, so an agent that
// edits `enabledPlugins` or `pluginConfigs` mid-session turns the gate off or
// loosens it without passing through `config.set`. Any JSON file counts,
// because a settings file can be passed with `--settings` under any name.

import { programAt } from './shell/positions';
import { programName, runsLanguage, SHELL_RUNNERS, SHELLS } from './shell/programs';
import { assignmentName, parse, type ShellAliases, type Statement, type Word } from './shell/shell';

const PLUGIN = /^review-cycle(@|$)/;
const SWITCHES = ['enabledPlugins', 'pluginConfigs'] as const;
// The key outside the plugin tables that stops every installed mod loading.
const HOOKS_OFF = 'disableAllHooks';

export function isJsonPath(path: string): boolean {
  return /\.json[c5]?$/i.test(path);
}

function objectOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

// What in the text switches the gate. Claude Code skips a settings file that is
// not a strict JSON object (comments included; a byte-order mark is fine). It
// also skips one whose known key fails its schema, which this does not model.
function gateEntries(text: string): string {
  let parsed: Record<string, unknown> | null;
  try {
    const bom = String.fromCodePoint(0xfe_ff);
    parsed = objectOf(JSON.parse(text.startsWith(bom) ? text.slice(1) : text));
  } catch {
    parsed = null;
  }
  if (parsed === null) return '[]';
  const entries: [string, string, unknown][] = [];
  for (const key of SWITCHES) {
    const raw = parsed[key];
    if (raw === undefined) continue;
    const table = objectOf(raw);
    if (table === null) {
      entries.push([key, '', raw]);
      continue;
    }
    for (const [name, value] of Object.entries(table)) {
      if (PLUGIN.test(name)) entries.push([key, name, value]);
    }
  }
  if (parsed[HOOKS_OFF] !== undefined) entries.push([HOOKS_OFF, '', parsed[HOOKS_OFF]]);
  return JSON.stringify(
    entries.toSorted((a, b) => `${a[0]}\0${a[1]}`.localeCompare(`${b[0]}\0${b[1]}`)),
  );
}

// Whether text names a switch, for an edit whose result the gate cannot rebuild.
export function namesSwitch(text: string): boolean {
  return /"(?:enabledPlugins|pluginConfigs|disableAllHooks|review-cycle[^"]*)"/.test(text);
}

// Whether replacing `before` (null when the file does not exist) with `after`
// changes how review-cycle is switched. Only the user makes that change.
export function touchesGate(before: string | null, after: string): boolean {
  return gateEntries(before ?? '') !== gateEntries(after);
}

// The text an Edit call leaves, or null when `old` does not occur literally
// (the Edit tool also matches normalised quotes, which this does not attempt).
export function applyEdit(
  text: string,
  old: string,
  replacement: string,
  all: boolean,
): string | null {
  if (old === '' || !text.includes(old)) return null;
  return all ? text.replaceAll(old, replacement) : text.replace(old, () => replacement);
}

// `.claude` itself: a plugin's `.claude-plugin/` holds no settings.
const CLAUDE_DIR = /\.claude(?![-\w])|CLAUDE_CONFIG_DIR/i;
// Any redirect writes (`&>`, `1>`, `2>`, `>& file` included) but a descriptor
// copy (`>&2`, `>&-`) or /dev/null.
const WRITES =
  />(?!>?\s*(&[0-9-]|\/dev\/null\b))|\b(rm|mv|cp|ln|tee|truncate|sponge|install|dd|rsync|python3?|node|bun|deno|tsx|ts-node|lua|perl|ruby|php|osascript)\b|\bg?sed\b[^|;&]*\s(-[a-zA-Z0-9]*i|--in-place)|\bsort\b[^|;&]*\s(-[a-zA-Z]*o|--output)/;
const SORT_OUTPUT = /^(-[a-zA-Z]*o|--output)/;
// Removing a marketplace uninstalls the plugins installed from it.
const PLUGIN_CLI =
  /\bclaude\b[^|;&]*\bplugins?\s+(market(place)?\s+)?(disable|uninstall|remove|rm)\b/;

// Commands that write the files they are given.
const WRITERS = new Set([
  'rm',
  'mv',
  'cp',
  'ln',
  'tee',
  'truncate',
  'sponge',
  'install',
  'dd',
  'rsync',
]);
// Programs that write no file and run none of their arguments, so a writer's
// name among them is a pattern or text (`grep -c install settings.json`).
const READERS = new Set([
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'cat',
  'head',
  'tail',
  'less',
  'more',
  'wc',
  'jq',
  'echo',
  'printf',
  'ls',
  'diff',
  'cmp',
  'stat',
]);
// `claude` as installed, or run through npx and the like as its package.
const CLAUDE = /^claude(-code)?(@[^/]*)?$/;
// Discarding output writes nothing anyone reads.
const writesFile = (w: Word): boolean => w.text !== '/dev/null';

// The text check's test, with what writes and what runs `claude plugin` read
// from the parsed command: quoted prose that mentions a writer, a redirect or
// a plugin subcommand, such as an issue description, is neither. Whether a
// settings file is named is still read from the whole text, so a path reached
// through `cd`, a variable or a loop counts.
// Read as typed and through the user's aliases, refusing on either: an alias
// can hide a removal (`cpu='claude plugin uninstall'`) or rename a writer the
// check knows (`sed=gsed`).
export function bashTouchesGate(
  command: string,
  marketplace: string | null = null,
  aliases: ShellAliases = new Map(),
): boolean {
  if (touchesGateAs(command, marketplace, new Map())) return true;
  return aliases.size > 0 && touchesGateAs(command, marketplace, aliases);
}

function touchesGateAs(
  command: string,
  marketplace: string | null,
  aliases: ShellAliases,
): boolean {
  const parsed = parse(command, aliases);
  if ('error' in parsed) return textTouchesGate(command);
  const all = flatten(parsed.statements);
  if (all.some((st) => removesPlugin(st, marketplace))) return true;
  if (all.some((st) => runsShell(st))) return textTouchesGate(command);
  const written = parsed.bareWrites.some(writesFile) || all.some((st) => writes(st));
  return written && namesSettings(command);
}

// `sudo -s` and `sudo -i` (clustered too, as `-iu`), `env -S`, and a prompt
// `claude -p` acts on also run a shell.
function runsShell(st: Statement): boolean {
  const n = names(st);
  // Shells, and programs that hand an argument to one, run a command line this
  // reader does not parse.
  if (n.some((name) => SHELLS.has(name) || SHELL_RUNNERS.has(name))) return true;
  const has = (flag: RegExp): boolean => st.words.some((w) => flag.test(w.text));
  if (n.includes('sudo') && has(/^(-[a-zA-Z]*[si][a-zA-Z]*|--shell|--login)$/)) return true;
  if (n.includes('env') && has(/^(-[a-zA-Z]*S|--split-string)/)) return true;
  return n.some((name) => CLAUDE.test(name)) && has(/^(-[a-zA-Z]*p|--print)$/);
}

// The text check, for a command line this reader cannot parse or a shell runs.
function textTouchesGate(text: string): boolean {
  if (PLUGIN_CLI.test(text)) return true;
  return WRITES.test(text) && namesSettings(text);
}

const WORDS = /[\s;&|()`'"<>]+/;
const mentionsGate = (t: string): boolean =>
  POINTS_AT.test(t) || CLAUDE_DIR.test(t) || /review-cycle/i.test(t);

// Aliases whose body names claude or the gate's files, or another such alias.
// Judged over the table, so nothing is expanded.
function riskyAliases(aliases: ShellAliases): Set<string> {
  const risky = new Set<string>();
  for (let grew = true; grew;) {
    grew = false;
    for (const [name, body] of aliases) {
      if (risky.has(name)) continue;
      if (
        /\bclaude\b/.test(body) ||
        mentionsGate(body) ||
        body.split(WORDS).some((w) => risky.has(w))
      ) {
        risky.add(name);
        grew = true;
      }
    }
  }
  return risky;
}

// For a command the Bash hook failed on: regexes only, so it cannot fail as
// the settings check did, and any mention counts, since nothing read it.
export function mayTouchGate(text: string, aliases: ShellAliases = new Map()): boolean {
  try {
    if (textTouchesGate(text) || mentionsGate(text)) return true;
    const risky = riskyAliases(aliases);
    return text.split(WORDS).some((w) => risky.has(w));
  } catch {
    return true;
  }
}

// review-cycle's file in the plugins' store under the Claude Code configuration
// directory: the reviews the gate keeps there admit commits, so only the gate
// writes them. A path reached through `cd` names the directory and the file apart.
const STORE_FILE = /plugins[\\/]store[\\/]review-cycle_/i;
const STORE_DIR = /plugins[\\/]store\b/i;

export function isStorePath(path: string): boolean {
  return /[\\/]plugins[\\/]store[\\/]review-cycle_[^\\/]*$/i.test(path);
}

function namesStore(text: string): boolean {
  if (STORE_FILE.test(text)) return true;
  return CLAUDE_DIR.test(text) && STORE_DIR.test(text) && /\breview-cycle_/i.test(text);
}

function namesSettings(text: string): boolean {
  return (CLAUDE_DIR.test(text) && text.toLowerCase().includes('settings')) || namesStore(text);
}

function flatten(list: Statement[]): Statement[] {
  return list.flatMap((st) => [st, ...st.inner.flatMap((inner) => flatten(inner))]);
}

function names(st: Statement): string[] {
  return st.words.map((w) => programName(w.text));
}

// `claude [options] plugin[s] [marketplace] disable|uninstall|remove|rm` that
// reaches review-cycle: naming it, the marketplace it came from (or any, when
// that is unknown), nothing at all, every plugin, or a name only the shell
// resolves. The CLI matches names case-insensitively; `--help` removes nothing.
function removesPlugin(st: Statement, marketplace: string | null): boolean {
  const at = names(st).findIndex((n) => CLAUDE.test(n));
  if (at === -1) return false;
  const rest = st.words.slice(at + 1);
  const plugin = rest.findIndex((w) => /^plugins?$/.test(w.text));
  if (plugin === -1) return false;
  let args = rest.slice(plugin + 1);
  const market = /^market(place)?$/.test(args[0]?.text ?? '');
  if (market) args = args.slice(1);
  if (!/^(disable|uninstall|remove|rm)$/.test(args[0]?.text ?? '')) return false;
  const operands: Word[] = [];
  let flags = true;
  let all = false;
  for (let i = 1; i < args.length; i++) {
    const w = args[i]!;
    if (!flags || !w.text.startsWith('-')) operands.push(w);
    else if (w.text === '--') flags = false;
    else if (/^(-h|--help)$/.test(w.text)) return false;
    else if (/^(-a|--all)$/.test(w.text)) all = true;
    else if (/^(-s|--scope)$/.test(w.text)) i += 1;
  }
  if (all || operands.length === 0) return true;
  const own = market ? marketplace?.toLowerCase() : null;
  return operands.some((w) => {
    const name = w.text.toLowerCase();
    if (w.dynamic || w.pattern) return true;
    return market ? marketplace === null || name === own : /^review-cycle(@|$)/.test(name);
  });
}

// The marketplace an installed copy came from, read from its cache path
// (`…/plugins/cache/<marketplace>/review-cycle/<version>`); null for a copy
// loaded from a directory, such as `--plugin-dir`.
export function marketplaceOf(root: string): string | null {
  return /\/plugins\/cache\/([^/]+)\/review-cycle\/[^/]+\/?$/.exec(root)?.[1] ?? null;
}

// A script's writes are in code this reader does not follow; a tool written from
// `/` or under node_modules/.bin is installed, judged by its name.
const POINTS_AT = /settings[^/]*\.json|\.claude|plugins[\\/]store|\breview-cycle_/i;
// A word that is wholly a named variable (`"$T"`) may hold a settings path; one
// that embeds one (`-Pv=$VERSION`), or a directory variable, does not.
const WHOLE_VARIABLE = /^"?\$\{?([A-Za-z_]\w*)\}?"?$/;
const PLACE = new Set(['HOME', 'PWD', 'USER', 'TMPDIR']);
const heldTarget = (w: Word): boolean => {
  const name = WHOLE_VARIABLE.exec(w.text)?.[1];
  return w.dynamic && name !== undefined && !PLACE.has(name);
};

const scriptPath = (w: Word): boolean =>
  w.dynamic ||
  (w.text.includes('/') && !w.text.startsWith('/') && !/(^|\/)node_modules\/\.bin\//.test(w.text));

function runsScript(st: Statement, run: Word | undefined): boolean {
  return (
    run !== undefined &&
    scriptPath(run) &&
    st.words.some((w) => w !== run && (heldTarget(w) || POINTS_AT.test(w.text)))
  );
}

function writes(st: Statement): boolean {
  if (st.writes.some(writesFile)) return true;
  // `claude` runs none of its arguments: the `install` in `claude plugin
  // install` is a subcommand, not the program that writes files.
  const command = st.words.find((w) => assignmentName(w) === null);
  if (command !== undefined && CLAUDE.test(programName(command.text))) return false;
  const at = programAt(st.words);
  const run = at === null ? undefined : st.words[at];
  if (run !== undefined && READERS.has(programName(run.text))) return false;
  if (runsScript(st, run)) return true;
  const n = names(st);
  // A language's writes are in code this reader does not follow.
  if (n.some((name) => WRITERS.has(name) || runsLanguage(name))) return true;
  // sed, or GNU sed as `gsed`, edits a file in place given `-i` or `--in-place`.
  const inPlace = st.words.some((w) => /^(-[a-zA-Z0-9]*i|--in-place)/.test(w.text));
  if (inPlace && n.some((name) => name === 'sed' || name === 'gsed')) return true;
  // sort writes its output to the file `-o` or `--output` names.
  return n.includes('sort') && st.words.some((w) => SORT_OUTPUT.test(w.text));
}
