// The review tier of a diff, from its changed paths and line counts. Pure.

export type Tier = 'light' | 'full';

// One changed file as git's numstat names it: `added` and `deleted` null for
// a binary file, `from` the old path of a rename.
export type Change = Readonly<{
  path: string;
  from?: string;
  added: number | null;
  deleted: number | null;
}>;

// `roots`: the directories holding `.claude-plugin/plugin.json` in the
// reviewed tree, '' for its top. `generated`: paths `.gitattributes` marks
// linguist-generated; `kept`: those it marks -linguist-generated.
export type Facts = Readonly<{
  roots: readonly string[];
  generated: ReadonlySet<string>;
  kept: ReadonlySet<string>;
}>;

export type Verdict = Readonly<{ tier: Tier; reason: string; lines: number }>;

export const LIGHT_LINES = 25;

// Lockfiles, left out of the line count unless -linguist-generated.
export const LOCKFILES: ReadonlySet<string> = new Set([
  'bun.lock',
  'bun.lockb',
  'Cargo.lock',
  'composer.lock',
  'Gemfile.lock',
  'go.sum',
  'package-lock.json',
  'Pipfile.lock',
  'pnpm-lock.yaml',
  'poetry.lock',
  'uv.lock',
  'yarn.lock',
]);

const base = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

const LEGAL = /^(?:LICENSE|LICENCE|NOTICE|CHANGELOG)(?:[.-].*)?$/i;
const INSTRUCTIONS = new Set(['SKILL.md', 'AGENTS.md', 'CLAUDE.md']);

// What a plugin root holds as prose: the rest of it a tool loads or runs.
function pluginProse(rel: string): boolean {
  return rel === 'README.md' || LEGAL.test(rel) || rel.startsWith('tests/');
}

// Images and fonts, which no reviewer reads, wherever they sit.
const MEDIA = /\.(?:png|jpe?g|gif|svg|webp|avif|ico|bmp|woff2?|ttf|otf)$/i;

// Prose or inert metadata. Markdown a tool loads as instructions is code:
// the instruction files, anything under `.claude/`, and anything in a plugin
// but its README, legal files and tests.
export function isProse(path: string, roots: readonly string[]): boolean {
  const name = base(path);
  if (MEDIA.test(name)) return true;
  if (!/\.(?:md|markdown|mdx|txt|rst|adoc)$/i.test(name) && !LEGAL.test(name)) return false;
  if (INSTRUCTIONS.has(name) || /(?:^|\/)\.claude\//.test(path)) return false;
  const root = roots
    .filter((r) => r === '' || path.startsWith(`${r}/`))
    .toSorted((a, b) => b.length - a.length)[0];
  return root === undefined || pluginProse(root === '' ? path : path.slice(root.length + 1));
}

const uncounted = (path: string, facts: Facts): boolean =>
  facts.generated.has(path) || (LOCKFILES.has(base(path)) && !facts.kept.has(path));

const pathsOf = (c: Change): string[] => (c.from === undefined ? [c.path] : [c.from, c.path]);

// null for an empty diff. Prose lines stay out of the tier's count but in
// `lines`, which sizes the cleanup.
export function tierOf(changes: readonly Change[], facts: Facts): Verdict | null {
  if (changes.length === 0) return null;
  const paths = changes.flatMap((c) => pathsOf(c));
  const isCode = (c: Change) => pathsOf(c).some((p) => !isProse(p, facts.roots));
  let lines = 0;
  let codeLines = 0;
  const code: string[] = [];
  const binary: string[] = [];
  const skipped: string[] = [];
  for (const c of changes) {
    if (isCode(c)) code.push(c.path);
    if (uncounted(c.path, facts)) skipped.push(c.path);
    else if (c.added === null || c.deleted === null) {
      if (isCode(c)) binary.push(c.path);
    } else {
      lines += c.added + c.deleted;
      if (isCode(c)) codeLines += c.added + c.deleted;
    }
  }
  const left = skipped.length === 0 ? '' : `; not counted: ${list(skipped)}`;
  if (code.length === 0) {
    return { tier: 'light', reason: `every path is prose: ${list(paths)}`, lines };
  }
  if (binary.length > 0) {
    return { tier: 'full', reason: `${list(binary)} is binary${left}`, lines };
  }
  const counted = `${codeLines} changed lines of code`;
  if (codeLines <= LIGHT_LINES) {
    return { tier: 'light', reason: `${counted}${left}`, lines };
  }
  return { tier: 'full', reason: `${counted}, in ${list(code)}${left}`, lines };
}

function list(paths: readonly string[]): string {
  const shown = paths.slice(0, 3).join(', ');
  return paths.length > 3 ? `${shown} and ${paths.length - 3} more` : shown;
}
