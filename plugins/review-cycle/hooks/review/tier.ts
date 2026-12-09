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

// Directories holding `.claude-plugin/plugin.json` and `SKILL.md`, '' the top.
export type Layout = Readonly<{ roots: readonly string[]; skills: readonly string[] }>;

// A path is weighed under each tree's layout, heaviest kept. `kept`: paths
// marked -linguist-generated.
export type Facts = Readonly<{
  layouts: readonly Layout[];
  generated: ReadonlySet<string>;
  kept: ReadonlySet<string>;
  // A bump counts two lines whatever it pulls in upstream.
  submodules?: ReadonlySet<string>;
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

const PROSE = /\.(?:md|markdown|mdx|txt|rst|adoc)$/i;
// A legal file by its upper-case name, with no extension or a prose one:
// `LICENSE`, `LICENSE-mit`, `NOTICE.txt`, never `license-check.ts`.
const LEGAL = /^(?:LICEN[CS]E|NOTICE|COPYING|CHANGELOG)(?:-[\w-]+)?(?:\.(?:md|txt|rst))?$/;
const INSTRUCTIONS = new Set([
  'SKILL.md',
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
  'copilot-instructions.md',
]);
const TOOL_DIRS =
  /(?:^|\/)(?:\.(?:claude|agents|cursor|windsurf|clinerules)\/|\.github\/(?:instructions|prompts)\/)/;
// Build inputs named like notes.
const BUILD_TEXT = /^(?:CMakeLists|requirements[\w.-]*|constraints[\w.-]*)\.txt$/;

// Images and fonts, which no reviewer reads, wherever they sit.
const MEDIA = /\.(?:png|jpe?g|gif|svg|webp|avif|ico|bmp|woff2?|ttf|otf)$/i;

const under = (dirs: readonly string[], path: string): string | undefined =>
  dirs
    .filter((d) => d === '' || path.startsWith(`${d}/`))
    .toSorted((a, b) => b.length - a.length)[0];

// What a plugin root holds as prose: the rest of it a tool loads or runs.
function pluginProse(rel: string): boolean {
  return rel === 'README.md' || LEGAL.test(rel) || rel.startsWith('tests/');
}

// What a path is, lightest first: media no reviewer reads, prose, or code.
// Markdown a tool loads as instructions is code: the instruction files,
// anything under a tool's own directory, markdown beside a SKILL.md, and
// anything in a plugin but its README, legal files and tests.
export type Kind = 'media' | 'prose' | 'code';
const WEIGHT: Record<Kind, number> = { media: 0, prose: 1, code: 2 };
const MARKDOWN = /\.(?:md|markdown|mdx)$/i;

export function kindOf(path: string, facts: Layout): Kind {
  const name = base(path);
  if (MEDIA.test(name)) return 'media';
  if ((!PROSE.test(name) && !LEGAL.test(name)) || BUILD_TEXT.test(name)) return 'code';
  if (INSTRUCTIONS.has(name) || TOOL_DIRS.test(path)) return 'code';
  if (MARKDOWN.test(name) && under(facts.skills, path) !== undefined) return 'code';
  const root = under(facts.roots, path);
  if (root === undefined) return 'prose';
  return pluginProse(root === '' ? path : path.slice(root.length + 1)) ? 'prose' : 'code';
}

export const isProse = (path: string, facts: Layout): boolean => kindOf(path, facts) !== 'code';

const uncounted = (path: string, facts: Facts): boolean =>
  facts.generated.has(path) || (LOCKFILES.has(base(path)) && !facts.kept.has(path));

export const pathsOf = (c: Change): string[] =>
  c.from === undefined ? [c.path] : [c.from, c.path];

// A rename is as heavy as the heavier of its two paths, under either tree.
export function changeKind(c: Change, facts: Facts): Kind {
  let heaviest: Kind = 'media';
  for (const p of pathsOf(c)) {
    for (const layout of facts.layouts) {
      const k = kindOf(p, layout);
      if (WEIGHT[k] > WEIGHT[heaviest]) heaviest = k;
    }
  }
  return heaviest;
}

// null for an empty diff. Prose lines stay out of the tier's count but in
// `lines`, which sizes the cleanup.
export function tierOf(changes: readonly Change[], facts: Facts): Verdict | null {
  if (changes.length === 0) return null;
  const paths = changes.flatMap((c) => pathsOf(c));
  const kind = (c: Change): Kind => changeKind(c, facts);
  const isCode = (c: Change) => kind(c) === 'code';
  let lines = 0;
  let codeLines = 0;
  const code: string[] = [];
  const binary: string[] = [];
  const skipped: string[] = [];
  for (const c of changes) {
    if (isCode(c)) code.push(c.path);
    if (uncounted(c.path, facts)) skipped.push(c.path);
    else if (c.added === null || c.deleted === null) {
      if (kind(c) !== 'media') binary.push(c.path);
    } else {
      lines += c.added + c.deleted;
      if (isCode(c)) codeLines += c.added + c.deleted;
    }
  }
  const left = skipped.length === 0 ? '' : `; not counted: ${list(skipped)}`;
  const bumped = changes.filter((c) => facts.submodules?.has(c.path)).map((c) => c.path);
  if (bumped.length > 0) {
    return { tier: 'full', reason: `${list(bumped)} is a submodule${left}`, lines };
  }
  if (binary.length > 0) {
    return { tier: 'full', reason: `${list(binary)} is binary${left}`, lines };
  }
  if (code.length === 0) {
    return { tier: 'light', reason: `every path is prose: ${list(paths)}`, lines };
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
