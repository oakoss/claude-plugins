// The repository's review-cycle config and the git constants both gates read.
// Pure.

export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

// State and editor preferences, not reviewable code: changes here never need a
// review, and never count against a commit.
export const EXCLUDES = [
  ':(exclude,glob).beads/**',
  ':(exclude,glob)**/.beads/**',
  ':(exclude,glob).trekker/**',
  ':(exclude,glob)**/.trekker/**',
  ':(exclude,glob).vscode/**',
  ':(exclude,glob)**/.vscode/**',
  ':(exclude,glob).idea/**',
  ':(exclude,glob)**/.idea/**',
  ':(exclude,glob).zed/**',
  ':(exclude,glob)**/.zed/**',
  ':(exclude,glob).cursor/**',
  ':(exclude,glob)**/.cursor/**',
  ':(exclude,glob).fleet/**',
  ':(exclude,glob)**/.fleet/**',
];

// The config is always reviewable: an unreviewed `ignore` entry could hide the
// very change it was added alongside.
export const CONFIG_PATH = '.claude/review-cycle.json';

export function ignoresOf(configText: string | null): string[] {
  if (!configText) return [];
  try {
    const cfg = JSON.parse(configText) as { ignore?: unknown };
    if (!Array.isArray(cfg.ignore)) return [];
    return cfg.ignore
      .filter((p): p is string => typeof p === 'string' && p.length > 0)
      .map((p) => `:(exclude,glob)${p}`);
  } catch {
    return [];
  }
}

// A repository whose own commits go to its default branch opts in with
// `"pushToDefaultBranch": true`; anything else, or no file, is off, and null
// is a file that is not JSON.
export function pushesToDefaultOf(configText: string | null): boolean | null {
  if (!configText) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(configText);
  } catch {
    return null;
  }
  return (
    typeof parsed === 'object' &&
    parsed !== null &&
    (parsed as { pushToDefaultBranch?: unknown }).pushToDefaultBranch === true
  );
}
