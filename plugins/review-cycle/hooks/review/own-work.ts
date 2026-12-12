// Whether a review round's findings came mostly from the cycle's own fixes,
// the review skill's Phase 6 stop: a finding is the fixes' when it cites a
// line those fixes added or changed, or says one of them is wrong. Pure.

// The new-side lines of `git diff -U0`, by path relative to the repository.
export type Ranges = ReadonlyMap<string, readonly (readonly [number, number])[]>;

export function parseRanges(diff: string): Ranges {
  const ranges = new Map<string, [number, number][]>();
  let current: [number, number][] | null = null;
  // A hunk's own lines, which may read like a header (an added `++x`).
  let body = 0;
  for (const line of diff.split('\n')) {
    if (body > 0) {
      if (!line.startsWith('\\')) body -= 1;
      continue;
    }
    if (line.startsWith('+++ ')) {
      // git ends a path holding a space with a tab.
      const path = line.slice(4).replace(/\t$/, '');
      current = path.startsWith('b/') ? [] : null;
      if (current !== null) ranges.set(path.slice(2), current);
      continue;
    }
    const m = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!m) continue;
    const start = Number(m[2]);
    const count = m[3] === undefined ? 1 : Number(m[3]);
    body = (m[1] === undefined ? 1 : Number(m[1])) + count;
    if (current === null) continue;
    // A pure deletion adds no line, but a finding at the seam it left is the fix's.
    current.push(count === 0 ? [start, start + 1] : [start, start + count - 1]);
  }
  return ranges;
}

export type Cited = Readonly<{ path: string; line?: number; fixWrong?: boolean }>;

const inside = (ranges: Ranges, { path, line }: Cited) =>
  line !== undefined && (ranges.get(path) ?? []).some(([a, b]) => line >= a && line <= b);

export type OwnWork = {
  fromFixes: number;
  findings: number;
  // The Convergence clause for this round, without its iteration number.
  counted: string;
  hold: boolean;
  next: string;
};

// In round 1 the diff is empty, so nothing counts as the fixes'.
export function ownWorkOf(cited: readonly Cited[], ranges: Ranges, confirmation: boolean): OwnWork {
  const fromFixes = cited.filter((c) => c.fixWrong === true || inside(ranges, c)).length;
  const findings = cited.length;
  const hold = !confirmation && fromFixes * 2 > findings;
  const counted = `${fromFixes} of ${findings} from this cycle's fixes${confirmation ? ' (confirmation pass)' : ''}`;
  return {
    fromFixes,
    findings,
    counted,
    hold,
    next: hold
      ? "apply none of this round's fixes: hold every finding, one showing a fix is wrong included, as at the ceiling; then, before the structural fix in this branch (Phase 10), write down the premise the held fixes shared and run what tests it, for the summary's Premise line"
      : 'apply the fixes Phase 6’s bar admits',
  };
}

// Reads a caller's findings, or says what is wrong with them.
export function citedOf(input: unknown): Cited[] | string {
  if (!Array.isArray(input)) return 'findings must be a list';
  const out: Cited[] = [];
  for (const f of input as unknown[]) {
    if (typeof f !== 'object' || f === null) return 'each finding is an object with a path';
    const { path, line, fixWrong } = f as Record<string, unknown>;
    if (typeof path !== 'string' || path === '') return 'each finding needs its path';
    if (line !== undefined && !(Number.isInteger(line) && (line as number) > 0)) {
      return `the line of ${path} must be a positive whole number`;
    }
    if (fixWrong !== undefined && typeof fixWrong !== 'boolean') {
      return `fixWrong on ${path} must be true or false`;
    }
    out.push({
      path,
      ...(line !== undefined && { line: line as number }),
      ...(fixWrong !== undefined && { fixWrong }),
    });
  }
  return out;
}
