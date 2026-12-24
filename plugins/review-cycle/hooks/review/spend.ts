import type { KeptSpend, KeptTook } from '../../types';

export const NO_SPEND: KeptSpend = { steps: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };

export const NOTHING_TOOK: KeptTook = { runs: [], untimed: 0, spend: NO_SPEND };

// The four counts as the API reports one response's usage (ModelUsage).
type Usage = Readonly<{
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
}>;

export const spentWith = (s: KeptSpend, u: Usage): KeptSpend => ({
  steps: s.steps + 1,
  input: s.input + u.input_tokens,
  cacheWrite: s.cacheWrite + u.cache_creation_input_tokens,
  cacheRead: s.cacheRead + u.cache_read_input_tokens,
  output: s.output + u.output_tokens,
});

const KEYS = ['steps', 'input', 'cacheWrite', 'cacheRead', 'output'] as const;

const addSpend = (a: KeptSpend, b: KeptSpend): KeptSpend => ({
  steps: a.steps + b.steps,
  input: a.input + b.input,
  cacheWrite: a.cacheWrite + b.cacheWrite,
  cacheRead: a.cacheRead + b.cacheRead,
  output: a.output + b.output,
});

export const addTook = (a: KeptTook, b: KeptTook): KeptTook => ({
  runs: [...a.runs, ...b.runs],
  untimed: a.untimed + b.untimed,
  spend: addSpend(a.spend, b.spend),
});

export type Span = readonly [number, number];

export const isSpan = (x: unknown): x is Span =>
  Array.isArray(x) && x.length === 2 && x.every((n) => Number.isFinite(n)) && x[0] <= x[1];

// The time at least one span covers, in minutes to a tenth: legs that ran side
// by side count once, and a wait between rounds not at all.
export function minutesOf(spans: readonly Span[]): number {
  let covered = 0;
  let until = -Infinity;
  for (const [from, to] of spans.toSorted(([a], [b]) => a - b)) {
    covered += Math.max(0, to - Math.max(from, until));
    until = Math.max(until, to);
  }
  return Math.round(covered / 6000) / 10;
}

export function isSpend(x: unknown): x is KeptSpend {
  if (typeof x !== 'object' || x === null) return false;
  const o = x as Record<string, unknown>;
  return KEYS.every((k) => Number.isSafeInteger(o[k]) && (o[k] as number) >= 0);
}

export function isTook(x: unknown): x is KeptTook {
  if (typeof x !== 'object' || x === null) return false;
  const t = x as Record<string, unknown>;
  return (
    Array.isArray(t.runs) &&
    t.runs.every(isSpan) &&
    typeof t.untimed === 'number' &&
    Number.isSafeInteger(t.untimed) &&
    t.untimed >= 0 &&
    isSpend(t.spend)
  );
}
