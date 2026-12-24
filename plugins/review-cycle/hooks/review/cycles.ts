// What each review cycle's summary block says it did, kept per repository so a
// change to the loop can be measured: how many iterations it ran, how it ended,
// which legs' findings it fixed or deferred, in which iteration and on which
// side of Phase 6's bar, and how many later findings its own fixes caused.
// Pure; `storeOf` in base/engine.ts binds the store.

import type { KeptTook } from '../../types';
import { messageOf } from '../base/git';
import { entryName, readJournal, writeEntry } from '../base/journal';
import type { Store } from '../base/store';
import { hashOf } from './ledger/ledger';
import { minutesOf } from './spend';

export const LEGS = [
  'code-reviewer',
  'codex',
  'pr-test-analyzer',
  'silent-failure-hunter',
  'type-design-analyzer',
  'spec-conformance-analyzer',
  'maintainability-auditor',
  'cleanup',
] as const;
export type Leg = (typeof LEGS)[number] | 'other';
export type Side = 'above' | 'below' | 'unknown';
export type Exit = 'converged' | 'ceiling' | 'own-work' | 'spec' | 'unknown';
export type Finding = Readonly<{ legs: readonly Leg[]; side: Side; iteration: number | null }>;

// One iteration's clause of the Cost line; a number it does not state is null.
export type IterationCost = Readonly<{
  iteration: number;
  minutes: number | null;
  legs: number | null;
  // The legs' final context sizes, as their notifications report them.
  subagentTokens: number | null;
  codexTokens: number | null;
  // The legs' model calls as the status tool's legSpend sums them; absent on
  // a cycle kept before they were recorded.
  steps?: number | null;
  input?: number | null;
  cacheWrite?: number | null;
  cacheRead?: number | null;
  output?: number | null;
  // The clause names legs whose usage was not reported.
  isPartial: boolean;
}>;

const SPEND_KEYS = ['steps', 'input', 'cacheWrite', 'cacheRead', 'output'] as const;

export type Cycle = Readonly<{
  date: string;
  head: string | null;
  // HEAD's tree when kept: an autosquash or a rebase that changes nothing keeps
  // it, so a pushed commit still finds the cycle that reviewed it. Absent on
  // cycles kept before it was recorded.
  tree?: string | null;
  // The branch checked out when it was kept; absent on a detached HEAD and on
  // cycles kept before it was recorded.
  branch?: string;
  tier: 'light' | 'full' | null;
  // What the Tier line gave in parentheses after the tier; absent when none.
  tierReason?: string;
  iterations: number | null;
  exit: Exit;
  // The counts the summary states; its bullets, which may fold findings
  // together, are what name the legs, sides and iterations.
  fixedCount: number | null;
  deferredCount: number | null;
  fixed: readonly Finding[];
  deferred: readonly Finding[];
  // Findings in iterations after the first, and those of them this cycle's
  // fixes caused; null when the Convergence line says neither.
  later: number | null;
  selfCaused: number | null;
  // What the agent's own Cost line stated, on cycles kept before the summary
  // tool wrote the line itself.
  cost?: readonly IterationCost[];
  // The gate's own count, every phase included: its reviewer legs, and the
  // Codex logs codex_log read.
  measured?: Measured;
}>;

export type Measured = Readonly<
  // `minutes` a reviewer leg was running, over `runs` that ended; `untimed`
  // ended unseen and `running` had not ended, so either makes the rest too
  // low. Absent on cycles kept before they were measured.
  {
    codexTokens: number | null;
    minutes?: number;
    runs?: number;
    untimed?: number;
    running?: number;
  } & Record<(typeof SPEND_KEYS)[number], number>
>;

// A source as the summary names it, `review-cycle:` dropped, matched whole.
const ALIASES: readonly (readonly [RegExp, Leg])[] = [
  [/^codex$/, 'codex'],
  [/^code[- ]reviewer$/, 'code-reviewer'],
  [/^(?:pr-)?test[- ]analyzer$/, 'pr-test-analyzer'],
  [/^silent[- ]failure(?:[- ]hunter)?$/, 'silent-failure-hunter'],
  [/^type[- ]design(?:[- ]analyzer)?$/, 'type-design-analyzer'],
  [/^spec(?:[- ]conformance)?(?:[- ]analyzer)?$/, 'spec-conformance-analyzer'],
  [/^maintainability(?:[- ]auditor)?$/, 'maintainability-auditor'],
  [/^cleanup$/, 'cleanup'],
];

const partsOf = (tail: string): string[] =>
  tail
    .split(/,|\+|\band\b/)
    .map((p) =>
      p
        .trim()
        .toLowerCase()
        .replace(/^review-cycle:/, ''),
    )
    .filter((p) => p !== '');

const legOf = (part: string): Leg => ALIASES.find(([re]) => re.test(part))?.[1] ?? 'other';

// The reviewers a source names, each by the one name every record uses.
export const reviewersOf = (source: string): Leg[] => [
  ...new Set(partsOf(source).map((p) => legOf(p))),
];

// A leg's own severity word beside its name, as summaries written before the
// side was asked for sometimes put it, read against Phase 6's bar.
const ABOVE = /^(?:above|critical|important|high)$/;
const BELOW = /^(?:below|medium|low|minor|nit|suggestion)$/;

// A bullet's trailing `(source, above | below, iteration N)`. A bullet that
// names neither a leg nor a side, such as `- none`, is no finding.
export function findingOf(line: string): Finding | null {
  if (!/^\s*-\s/.test(line)) return null;
  const tail = /\(([^()]*)\)\s*$/.exec(line)?.[1] ?? '';
  const legs = new Set<Leg>();
  let side: Side = 'unknown';
  let iteration: number | null = null;
  for (const p of partsOf(tail)) {
    const n = /^iteration (\d+)$/.exec(p)?.[1];
    if (n !== undefined) iteration = Number(n) >= 1 ? Number(n) : null;
    else if (ABOVE.test(p)) side = 'above';
    else if (BELOW.test(p)) side = 'below';
    else legs.add(legOf(p));
  }
  if (side === 'unknown' && [...legs].every((l) => l === 'other')) return null;
  return { legs: [...legs], side, iteration };
}

// The lines under `heading`, up to a blank line or the next field.
export function linesUnder(text: string, heading: string): string[] {
  const at = text.search(new RegExp(`^${heading}:`, 'm'));
  if (at === -1) return [];
  const lines = text.slice(at).split('\n').slice(1);
  const end = lines.findIndex((l) => l.trim() === '' || (/^\S/.test(l) && !l.startsWith('- ')));
  return end === -1 ? lines : lines.slice(0, end);
}

// A deferred bullet's `reason:` line is no bullet.
const bulletsUnder = (text: string, heading: string): Finding[] =>
  linesUnder(text, heading)
    .map((l) => findingOf(l))
    .filter((f) => f !== null);

function exitOf(iterations: string): Exit {
  if (/ceiling of \d+ reached/.test(iterations)) return 'ceiling';
  if (iterations.includes('own work')) return 'own-work';
  if (iterations.includes('spec decision')) return 'spec';
  if (iterations.includes('converged')) return 'converged';
  return 'unknown';
}

export const fieldOf = (text: string, name: string) =>
  new RegExp(`^${name}: *([^\\n]*)`, 'm').exec(text)?.[1];

// A block with no `Iterations:` line is no review cycle's summary.
export const isSummary = (text: string) => fieldOf(text, 'Iterations') !== undefined;

// The fields a kept summary needs that it left out or wrote unreadably.
// `held`: a round of this cycle held, whatever its Iterations line says.
export function missingFields(text: string, held = false): string[] {
  const c = cycleOf(text, '', null);
  const premise = fieldOf(text, 'Premise')?.trim() ?? '';
  return [
    ...((held || c.exit === 'own-work') && premise === ''
      ? [
          '`Premise:` naming the assumption the held fixes shared and the run that tested it, or `none shared` and why',
        ]
      : []),
    ...(c.tier === null ? ['`Tier:` opening with light or full'] : []),
    ...(c.fixedCount === null ? ['`Findings fixed inline:` opening with a count'] : []),
    ...(c.deferredCount === null ? ['`Findings deferred:` opening with a count'] : []),
  ];
}

const grouped = (n: number) => n.toLocaleString('en-US');

const isShort = (m: Measured) => (m.untimed ?? 0) + (m.running ?? 0) > 0;

// The Cost line from what the gate measured.
export function costLine(m: Measured | undefined): string {
  if (m === undefined) return 'none measured (no reviewer ran since the last summary)';
  const runs = m.runs ?? 0;
  const missing = [
    ...(m.untimed ? [`${m.untimed} ended unseen`] : []),
    ...(m.running ? [`${m.running} still running`] : []),
  ];
  return [
    `${isShort(m) ? 'at least ' : ''}${m.minutes ?? 0} min with a reviewer running`,
    `${runs} ${runs === 1 ? 'run' : 'runs'}`,
    ...missing,
    `${grouped(m.output)} output tokens`,
    ...(m.codexTokens === null ? [] : [`${grouped(m.codexTokens)} Codex tokens`]),
  ].join(', ');
}

// Puts `lines` in place of the block's own lines of those names, or before its
// findings when it has none.
export function withLines(
  text: string,
  lines: { cost: string; churn: string; growth: string },
): string {
  let out = text;
  for (const [name, value] of [
    ['Cost', lines.cost],
    ['Churn', lines.churn],
    ['Growth', lines.growth],
  ] as const) {
    const line = `${name}: ${value}`;
    const re = new RegExp(`^${name}:[^\\n]*`, 'm');
    if (re.test(out)) out = out.replace(re, () => line);
    else {
      const at = out.search(/^Findings fixed inline:/m);
      out = at === -1 ? `${out}\n${line}` : `${out.slice(0, at)}${line}\n${out.slice(at)}`;
    }
  }
  return out;
}

function countOf(value: string | undefined): number | null {
  if (value === undefined) return null;
  const n = /^\s*(\d+)/.exec(value)?.[1];
  if (n !== undefined) return Number(n);
  return /^\s*none\b/.test(value) ? 0 : null;
}

// Reads a summary block as the review skill's Phase 9 template writes it; a
// field it cannot find reads as null or unknown rather than failing.
export function cycleOf(text: string, date: string, head: string | null): Cycle {
  const tierLine = /^(light|full)\b(?:\s*\((.+)\))?/.exec(fieldOf(text, 'Tier') ?? '');
  const tier = tierLine?.[1];
  const tierReason = tierLine?.[2]?.trim();
  const iterationsLine = fieldOf(text, 'Iterations') ?? '';
  const n = /^\s*(\d+)/.exec(iterationsLine)?.[1];
  // Read only as the template writes it: `iteration 1 only` for one iteration,
  // or an `iteration N: X of Y from this cycle's fixes` clause, each read whole,
  // for every iteration after the first. Anything else is unread, not zero.
  const convergence = fieldOf(text, 'Convergence') ?? '';
  const iterations = n === undefined ? null : Number(n);
  const isOne = /^\s*iteration 1 only\s*$/.test(convergence);
  const counts = isOne
    ? []
    : convergence.split(',').map((clause) => {
        const c =
          /^iteration \d+: (\d+) of (\d+) from this cycle['’]s fixes(?: \(confirmation pass\))?$/.exec(
            clause.trim(),
          );
        return c ? ([Number(c[1]), Number(c[2])] as const) : null;
      });
  const isRead = isOne
    ? iterations === null || iterations === 1
    : counts.every((c) => c !== null && c[0] <= c[1]) &&
      (iterations === null || counts.length >= iterations - 1);
  const read = isRead ? counts.filter((c) => c !== null) : [];
  const later = isRead ? read.reduce((s, [, of]) => s + of, 0) : null;
  const selfCaused = isRead ? read.reduce((s, [caused]) => s + caused, 0) : null;
  return {
    date,
    head,
    tier: tier === 'light' || tier === 'full' ? tier : null,
    ...(tierReason ? { tierReason } : {}),
    iterations: n === undefined || Number(n) < 1 ? null : Number(n),
    exit: exitOf(iterationsLine),
    fixedCount: countOf(fieldOf(text, 'Findings fixed inline')),
    deferredCount: countOf(fieldOf(text, 'Findings deferred')),
    fixed: bulletsUnder(text, 'Findings fixed inline'),
    deferred: bulletsUnder(text, 'Findings deferred'),
    later,
    selfCaused,
  };
}

const SIDES: ReadonlySet<string> = new Set<Side>(['above', 'below', 'unknown']);
const KNOWN_LEGS: ReadonlySet<string> = new Set<string>([...LEGS, 'other']);
const EXITS: ReadonlySet<string> = new Set<Exit>([
  'converged',
  'ceiling',
  'own-work',
  'spec',
  'unknown',
]);

const isCount = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;
const isCountOrNull = (x: unknown) => x === null || isCount(x);

const isFinding = (x: unknown): x is Finding => {
  if (typeof x !== 'object' || x === null) return false;
  const f = x as Finding;
  return (
    Array.isArray(f.legs) &&
    f.legs.every((l: unknown) => typeof l === 'string' && KNOWN_LEGS.has(l)) &&
    new Set(f.legs).size === f.legs.length &&
    SIDES.has(f.side) &&
    (f.iteration === null || (isCount(f.iteration) && f.iteration >= 1))
  );
};

const isAmount = (x: unknown) =>
  x === null || (typeof x === 'number' && Number.isFinite(x) && x >= 0);

const isIterationCost = (x: unknown): x is IterationCost => {
  if (typeof x !== 'object' || x === null) return false;
  const c = x as IterationCost;
  return (
    isCount(c.iteration) &&
    c.iteration >= 1 &&
    isAmount(c.minutes) &&
    isCountOrNull(c.legs) &&
    isCountOrNull(c.subagentTokens) &&
    isCountOrNull(c.codexTokens) &&
    SPEND_KEYS.every((k) => c[k] === undefined || isCountOrNull(c[k])) &&
    typeof c.isPartial === 'boolean'
  );
};

const isCycle = (x: unknown): x is Cycle => {
  if (typeof x !== 'object' || x === null) return false;
  const c = x as Cycle;
  return (
    typeof c.date === 'string' &&
    (c.head === null || typeof c.head === 'string') &&
    (c.tree === undefined || c.tree === null || /^[0-9a-f]{40}$/.test(c.tree)) &&
    (c.tier === null || c.tier === 'light' || c.tier === 'full') &&
    (c.tierReason === undefined || typeof c.tierReason === 'string') &&
    (c.branch === undefined || typeof c.branch === 'string') &&
    (c.iterations === null || (isCount(c.iterations) && c.iterations >= 1)) &&
    EXITS.has(c.exit) &&
    isCountOrNull(c.fixedCount) &&
    isCountOrNull(c.deferredCount) &&
    Array.isArray(c.fixed) &&
    c.fixed.every((f) => isFinding(f)) &&
    Array.isArray(c.deferred) &&
    c.deferred.every((f) => isFinding(f)) &&
    isCountOrNull(c.later) &&
    isCountOrNull(c.selfCaused) &&
    (c.later === null) === (c.selfCaused === null) &&
    (c.selfCaused ?? 0) <= (c.later ?? 0) &&
    (c.cost === undefined ||
      (Array.isArray(c.cost) && c.cost.length > 0 && c.cost.every((i) => isIterationCost(i)))) &&
    (c.measured === undefined || isMeasured(c.measured))
  );
};

// `running`: legs still at work, whose part so far has no end.
export function measuredOf(
  took: KeptTook,
  codex: readonly number[],
  running: number,
): { measured?: Measured } {
  const { runs, untimed, spend } = took;
  if (runs.length + untimed + spend.steps + codex.length + running === 0) return {};
  return {
    measured: {
      codexTokens: codex.length === 0 ? null : codex.reduce((s, n) => s + n, 0),
      minutes: minutesOf(runs),
      runs: runs.length,
      untimed,
      running,
      ...spend,
    },
  };
}

const isMeasured = (x: unknown): x is Measured => {
  if (typeof x !== 'object' || x === null) return false;
  const m = x as Measured;
  return (
    (m.minutes === undefined || (m.minutes !== null && isAmount(m.minutes))) &&
    [m.runs, m.untimed, m.running].every((n) => n === undefined || isCount(n)) &&
    isCountOrNull(m.codexTokens) &&
    SPEND_KEYS.every((k) => isCount(m[k]))
  );
};

// The newest cycles kept across every repository: about 800 bytes each, so
// they stay well inside the plugin store's 4 MiB, which every gate record shares.
export const KEPT = 1000;

const CYCLES = 'cycles:';
const baseOf = (common: string) => `${CYCLES}${hashOf(common)}@`;

export function readCycles(store: Store, common: string): Promise<Cycle[]> {
  return readJournal(store, baseOf(common), isCycle, KEPT);
}

// Prunes to make room, then writes, so a failed write means the cycle was not
// kept. A failed prune does not stop the write: its error comes back, and the
// store runs over `KEPT` until a later prune succeeds. When both fail, the
// thrown error names both. `onPruneError` hears it before the write, for a
// caller that stops waiting on a write that hangs.
export async function recordCycle(
  store: Store,
  common: string,
  cycle: Cycle,
  at: number,
  tag: string,
  onPruneError?: (error: unknown) => void,
): Promise<{ pruneError: unknown } | null> {
  const pruned = await pruneEvery(store, KEPT - 1).then(
    () => null,
    (error: unknown) => {
      onPruneError?.(error);
      return { pruneError: error };
    },
  );
  await writeEntry(store, baseOf(common), entryName(at, tag), cycle).catch((error: unknown) => {
    if (pruned === null) throw error;
    throw new Error(
      `${messageOf(error)}; removing older cycles failed first: ${messageOf(pruned.pruneError)}`,
      { cause: error },
    );
  });
  return pruned;
}

// The oldest cycles of every repository go first, so a busy repository's
// history displaces a quiet one's.
async function pruneEvery(store: Store, kept: number): Promise<void> {
  const keys = await store.keys();
  const named = keys.flatMap((k): [number, string][] => {
    const at = Number(k.slice(k.indexOf('@') + 1).split('-')[0]);
    return k.startsWith(CYCLES) && Number.isSafeInteger(at) ? [[at, k]] : [];
  });
  const oldest = named.toSorted(([a], [b]) => a - b).slice(0, Math.max(0, named.length - kept));
  await Promise.all(oldest.map(([, k]) => store.delete(k)));
}

// Whether a cycle left anything unread: a count or Convergence line it could
// not read, fewer readable bullets than a stated count, or a finding with no
// iteration.
export function isIncomplete(c: Cycle): boolean {
  return (
    c.iterations === null ||
    c.fixedCount === null ||
    c.deferredCount === null ||
    c.later === null ||
    c.fixed.length < c.fixedCount ||
    c.deferred.length < c.deferredCount ||
    [...c.fixed, ...c.deferred].some((f) => f.iteration === null)
  );
}

type Sides = Record<Side, number>;
const sides = (): Sides => ({ above: 0, below: 0, unknown: 0 });
export type TierTotals = { cycles: number; fixed: Sides; deferred: Sides; minutes: number };
type LegTotals = { fixed: Sides; droveRounds: Sides; deferred: Sides };

export type Rollup = {
  cycles: number;
  // The same cycles by tier, to compare what light and full reviews find.
  byTier: Record<'light' | 'full', TierTotals>;
  // Cycles that left something unread (`isIncomplete`); a null count adds
  // nothing to its total.
  incomplete: number;
  meanIterations: number | null;
  exits: Record<Exit, number>;
  fixedCount: number;
  deferredCount: number;
  // Every bullet by side; `droveRounds` holds those fixed in an iteration
  // another followed, since each such fix was reviewed again.
  fixed: Sides;
  droveRounds: Sides;
  deferred: Sides;
  later: number;
  selfCaused: number;
  byLeg: Partial<Record<Leg, LegTotals>>;
  // Over the cycles that have a cost, measured or, on older ones, stated;
  // `partial` counts those known to be too low. `legs` counts runs that ended.
  cost: { cycles: number; partial: number } & Spent<number>;
  // The newest cycles, oldest first: the commit each reviewed, what it cost
  // and what it found.
  recent: readonly Recent[];
};

type Spent<T> = { minutes: T; legs: T; subagentTokens: T; codexTokens: T } & Record<
  (typeof SPEND_KEYS)[number],
  T
>;

export type Recent = Pick<Cycle, 'date' | 'head' | 'tier' | 'tierReason' | 'iterations'> & {
  fixed: number | null;
  deferred: number | null;
  // An amount no iteration states is null, not zero.
  cost: (Spent<number | null> & { isPartial: boolean }) | null;
};

// Few, since the status tool is read several times a cycle.
export const RECENT = 5;

const tierTotals = (): TierTotals => ({
  cycles: 0,
  fixed: sides(),
  deferred: sides(),
  minutes: 0,
});

const tenths = (n: number) => Math.round(n * 10) / 10;

function spentOf(
  cost: readonly IterationCost[],
  measured?: Measured,
): Spent<number | null> & { isPartial: boolean } {
  const stated = statedOf(cost);
  if (measured === undefined) return stated;
  return {
    ...stated,
    minutes: measured.minutes ?? stated.minutes,
    legs: measured.runs ?? stated.legs,
    isPartial: stated.isPartial || isShort(measured),
    codexTokens: measured.codexTokens ?? stated.codexTokens,
    ...Object.fromEntries(SPEND_KEYS.map((k) => [k, measured[k]])),
  };
}

function statedOf(cost: readonly IterationCost[]): Spent<number | null> & { isPartial: boolean } {
  const total = (pick: (i: IterationCost) => number | null) => {
    const stated = cost.map((i) => pick(i)).filter((n) => n !== null);
    return stated.length === 0 ? null : stated.reduce((s, n) => s + n, 0);
  };
  const minutes = total((i) => i.minutes);
  return {
    minutes: minutes === null ? null : tenths(minutes),
    legs: total((i) => i.legs),
    subagentTokens: total((i) => i.subagentTokens),
    codexTokens: total((i) => i.codexTokens),
    steps: total((i) => i.steps ?? null),
    input: total((i) => i.input ?? null),
    cacheWrite: total((i) => i.cacheWrite ?? null),
    cacheRead: total((i) => i.cacheRead ?? null),
    output: total((i) => i.output ?? null),
    isPartial: cost.some((i) => i.isPartial),
  };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

// The cycles kept on `from` or later and before `before`, so a change to the
// loop can be compared with the cycles before it. A cycle keeps only its UTC day.
export function cyclesIn(
  cycles: readonly Cycle[],
  { from, before }: { from?: string; before?: string },
): readonly Cycle[] {
  for (const day of [from, before]) {
    if (day !== undefined && !DAY.test(day)) {
      throw new TypeError(`${JSON.stringify(day)} is no day: give it as YYYY-MM-DD`);
    }
  }
  return cycles.filter(
    (c) => (from === undefined || c.date >= from) && (before === undefined || c.date < before),
  );
}

// Totals over the kept cycles. A finding two legs raised counts once in the
// totals, and once for each leg in `byLeg`.
export function rollupOf(cycles: readonly Cycle[]): Rollup {
  const byLeg = new Map<Leg, LegTotals>();
  const r: Rollup = {
    cycles: cycles.length,
    byTier: { light: tierTotals(), full: tierTotals() },
    incomplete: 0,
    meanIterations: null,
    exits: { converged: 0, ceiling: 0, 'own-work': 0, spec: 0, unknown: 0 },
    fixedCount: 0,
    deferredCount: 0,
    fixed: sides(),
    droveRounds: sides(),
    deferred: sides(),
    later: 0,
    selfCaused: 0,
    byLeg: {},
    cost: {
      cycles: 0,
      partial: 0,
      minutes: 0,
      legs: 0,
      subagentTokens: 0,
      codexTokens: 0,
      ...Object.fromEntries(SPEND_KEYS.map((k) => [k, 0])),
    } as Rollup['cost'],
    recent: cycles.slice(-RECENT).map((c) => ({
      date: c.date,
      head: c.head,
      tier: c.tier,
      ...(c.tierReason === undefined ? {} : { tierReason: c.tierReason }),
      iterations: c.iterations,
      fixed: c.fixedCount,
      deferred: c.deferredCount,
      cost: c.cost || c.measured ? spentOf(c.cost ?? [], c.measured) : null,
    })),
  };
  const counted = cycles.filter((c) => c.iterations !== null);
  if (counted.length > 0) {
    const total = counted.reduce((s, c) => s + (c.iterations ?? 0), 0);
    r.meanIterations = Math.round((total / counted.length) * 100) / 100;
  }
  for (const c of cycles) {
    r.exits[c.exit]++;
    const tier = c.tier === null ? null : r.byTier[c.tier];
    if (tier) tier.cycles++;
    if (isIncomplete(c)) r.incomplete++;
    r.fixedCount += c.fixedCount ?? 0;
    r.deferredCount += c.deferredCount ?? 0;
    r.later += c.later ?? 0;
    r.selfCaused += c.selfCaused ?? 0;
    if (c.cost || c.measured) {
      const spent = spentOf(c.cost ?? [], c.measured);
      r.cost.cycles++;
      if (spent.isPartial) r.cost.partial++;
      r.cost.minutes = tenths(r.cost.minutes + (spent.minutes ?? 0));
      if (tier) tier.minutes = tenths(tier.minutes + (spent.minutes ?? 0));
      r.cost.legs += spent.legs ?? 0;
      r.cost.subagentTokens += spent.subagentTokens ?? 0;
      r.cost.codexTokens += spent.codexTokens ?? 0;
      for (const k of SPEND_KEYS) r.cost[k] += spent[k] ?? 0;
    }
    for (const [list, key] of [
      [c.fixed, 'fixed'],
      [c.deferred, 'deferred'],
    ] as const) {
      for (const f of list) {
        const drove =
          key === 'fixed' &&
          f.iteration !== null &&
          c.iterations !== null &&
          f.iteration < c.iterations;
        r[key][f.side]++;
        if (tier) tier[key][f.side]++;
        if (drove) r.droveRounds[f.side]++;
        for (const leg of f.legs) {
          let l = byLeg.get(leg);
          if (!l) byLeg.set(leg, (l = { fixed: sides(), droveRounds: sides(), deferred: sides() }));
          l[key][f.side]++;
          if (drove) l.droveRounds[f.side]++;
        }
      }
    }
  }
  r.byLeg = Object.fromEntries(byLeg);
  return r;
}
