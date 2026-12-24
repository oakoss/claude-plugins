import { describe, expect, test } from 'vitest';

import type { Store } from '../../hooks/base/store';
import {
  costLine,
  cycleOf,
  cyclesIn,
  isIncomplete,
  isSummary,
  KEPT,
  measuredOf,
  readCycles,
  RECENT,
  recordCycle,
  rollupOf,
  type Cycle,
  type IterationCost,
} from '../../hooks/review/cycles';
import { NO_SPEND, NOTHING_TOOK } from '../../hooks/review/spend';
import type { KeptSpend, KeptTook } from '../../types';

const BLOCK = `Review cycle complete.

Tier: full
Iterations: 3 (ceiling of 3 reached, 2 findings held)
Convergence: iteration 2: 3 of 4 from this cycle's fixes, iteration 3: 1 of 1 from this cycle's fixes (confirmation pass)
Findings fixed inline: 3
  - hooks/a.ts:10 — misses the empty case (code-reviewer, above, iteration 1)
  - hooks/a.spec.ts — no test for the empty case (pr-test-analyzer, below, iteration 1)
  - hooks/b.ts:4 — swallows the error (codex, silent-failure-hunter, above, iteration 2)

Findings deferred: 1
  - hooks/c.ts:2 — narrows a union by cast (type-design, below, iteration 3)
    reason: held at the ceiling (maintainability, above)

Spec conformance (iteration 1): bead x
  - leaves out a line (spec-conformance-analyzer, above)

Structural suggestions (report-only — prompt to address the ones you want):
  - hooks/a.ts:1 — split the module (confidence: high)

Final state: clean`;

const ZERO = { above: 0, below: 0, unknown: 0 };

describe('the tier and its reason', () => {
  test.each([
    ['Tier: light (14 changed lines of code)', 'light', '14 changed lines of code'],
    ['Tier: full (raised: touches the gate)', 'full', 'raised: touches the gate'],
    ['Tier: light', 'light', undefined],
    ['Tier: none', null, undefined],
  ])('%s', async (line, tier, reason) => {
    const c = cycleOf(`Review cycle complete.\n\n${line}\nIterations: 1 (converged)`, 'd', null);
    expect([c.tier, c.tierReason]).toEqual([tier, reason]);
    const s = memoryStore();
    await recordCycle(s, '/r/.git', c, 1, 't');
    const [kept] = await readCycles(s, '/r/.git');
    expect(kept?.tierReason).toBe(reason);
    expect(rollupOf([c]).recent[0]?.tierReason).toBe(reason);
  });
});

describe('cycleOf', () => {
  test('reads the fields, and each bullet under the two findings fields', () => {
    expect(cycleOf(BLOCK, '2026-11-05', 'abc')).toEqual({
      date: '2026-11-05',
      head: 'abc',
      tier: 'full',
      iterations: 3,
      exit: 'ceiling',
      fixedCount: 3,
      deferredCount: 1,
      fixed: [
        { legs: ['code-reviewer'], side: 'above', iteration: 1 },
        { legs: ['pr-test-analyzer'], side: 'below', iteration: 1 },
        { legs: ['codex', 'silent-failure-hunter'], side: 'above', iteration: 2 },
      ],
      deferred: [{ legs: ['type-design-analyzer'], side: 'below', iteration: 3 }],
      later: 5,
      selfCaused: 4,
    });
  });
  test.each([
    ['converged', '2 (converged)'],
    ['converged', '2 (converged; ceiling of 3 not reached)'],
    ['own-work', '2 (generating its own work, 6 findings held)'],
    ['spec', '1 (stopped at iteration 1 for a spec decision)'],
    ['unknown', '2'],
  ])('reads an exit of %s from %j', (exit, line) => {
    expect(cycleOf(`Iterations: ${line}`, 'd', null).exit).toBe(exit);
  });
  test('reads a severity word as a side, and skips a bullet naming no leg and no side', () => {
    const c = cycleOf(
      [
        'Findings fixed inline: 4',
        '  - a (codex, medium)',
        '  - b (Important)',
        '  - c (review-cycle:code-reviewer)',
        '  - d (an inspector)',
        '  - none',
      ].join('\n'),
      'd',
      null,
    );
    expect(c.fixed).toEqual([
      { legs: ['codex'], side: 'below', iteration: null },
      { legs: [], side: 'above', iteration: null },
      { legs: ['code-reviewer'], side: 'unknown', iteration: null },
    ]);
  });
  test('names a source it does not know as other, matched whole', () => {
    expect(cycleOf('Findings fixed inline: 1\n  - a (inspector, above)', 'd', null).fixed).toEqual([
      { legs: ['other'], side: 'above', iteration: null },
    ]);
  });
  test('ends a field at the next one, and reads flush-left bullets', () => {
    const c = cycleOf(
      'Findings fixed inline: 1\n- a (codex, above)\nFindings deferred: 1\n  - b (cleanup, below)\n',
      'd',
      null,
    );
    expect(c.fixed).toEqual([{ legs: ['codex'], side: 'above', iteration: null }]);
    expect(c.deferred).toEqual([{ legs: ['cleanup'], side: 'below', iteration: null }]);
  });
  test('ends a field at a blank line', () => {
    const c = cycleOf(
      'Findings fixed inline: 2\n  - a (codex, above)\n\n  - b (codex, above)\n',
      'd',
      null,
    );
    expect(c.fixed).toHaveLength(1);
  });
  test('keeps the stated count when the bullets fold findings together', () => {
    const c = cycleOf(
      'Findings fixed inline: 14\n  - iteration 1: five fixes (codex)\n\nFindings deferred: none\n',
      'd',
      null,
    );
    expect([c.fixedCount, c.fixed.length, c.deferredCount]).toEqual([14, 1, 0]);
  });
  test.each([
    [
      "iteration 2: 1 of 3 from this cycle’s fixes, iteration 3: 0 of 1 from this cycle's fixes",
      [4, 1],
    ],
    ['iteration 1 only', [0, 0]],
    ["iteration 2: 5 of 2 from this cycle's fixes", [null, null]],
    ['iteration 2: 3 of 4 from own fixes', [null, null]],
    [
      "iteration 2: 0 of 2 from this cycle's fixes, iteration 3: 1 of unknown from this cycle's fixes",
      [null, null],
    ],
    [
      "iteration 2: 1 of 2 from this cycle's fixes, iteration 3 (confirmation pass): 0 of 1 from this cycle's fixes",
      [null, null],
    ],
    ["iteration 2: 1 of 2 from this cycle's fixes; iteration 3: unclear", [null, null]],
    ["iteration 2: 1 of 2 from this cycle's fixes and 7 more elsewhere", [null, null]],
    ['', [null, null]],
    ["see iteration 2: 1 of 2 from this cycle's fixes", [null, null]],
    ['see iteration 1 only', [null, null]],
    ["iteration 1 only, iteration 2: 0 of 1 from this cycle's fixes", [null, null]],
  ])('reads the Convergence line %j as later and self-caused %j', (line, expected) => {
    const c = cycleOf(`Convergence: ${line}`, 'd', null);
    expect([c.later, c.selfCaused]).toEqual(expected);
  });
  test.each([
    ['iteration 1 only', 1, [0, 0]],
    ['iteration 1 only', 2, [null, null]],
    ["iteration 2: 1 of 2 from this cycle's fixes", 3, [null, null]],
    [
      "iteration 2: 1 of 2 from this cycle's fixes, iteration 3: 0 of 1 from this cycle's fixes",
      3,
      [3, 1],
    ],
  ])('reads %j after %i iterations as later and self-caused %j', (line, n, expected) => {
    const c = cycleOf(`Iterations: ${n} (converged)\nConvergence: ${line}`, 'd', null);
    expect([c.later, c.selfCaused]).toEqual(expected);
  });
  test('reads a finding at iteration 0 as having no iteration', () => {
    expect(
      cycleOf('Findings fixed inline: 1\n  - a (codex, above, iteration 0)', 'd', null).fixed,
    ).toEqual([{ legs: ['codex'], side: 'above', iteration: null }]);
  });
  test('reads a block missing every field as nothing, not a failure', () => {
    expect(cycleOf('Final state: clean', 'd', null)).toMatchObject({
      tier: null,
      iterations: null,
      exit: 'unknown',
      fixedCount: null,
      deferredCount: null,
      fixed: [],
      deferred: [],
      later: null,
      selfCaused: null,
    });
    expect(cycleOf('Iterations: 0 (converged)', 'd', null).iterations).toBeNull();
  });
});

const tookOf = (spend: KeptSpend, runs: KeptTook['runs'] = [], untimed = 0): KeptTook => ({
  runs,
  untimed,
  spend,
});

const tiered = (tier: string) =>
  `Tier: ${tier}\nIterations: 1 (converged)\nFindings fixed inline: 1\n  - a (codex, above, iteration 1)\nFindings deferred: 1\n  - b (codex, below, iteration 1)`;

const UNSPENT = { steps: null, input: null, cacheWrite: null, cacheRead: null, output: null };

// A cycle kept while the agent still wrote its own Cost line.
const costed = (head: string, ...cost: Partial<IterationCost>[]): Cycle => ({
  ...cycleOf(
    'Tier: full\nIterations: 1 (converged)\nFindings fixed inline: 2\nFindings deferred: 1',
    '2026-11-12',
    head,
  ),
  ...(cost.length > 0 && {
    cost: cost.map((c, i) => ({
      iteration: i + 1,
      minutes: null,
      legs: null,
      subagentTokens: null,
      codexTokens: null,
      isPartial: false,
      ...c,
    })),
  }),
});

test('a Cost line the agent wrote is not read', () => {
  const block = `${BLOCK}\nCost: iteration 1: 3 min wall-clock, 2 legs`;
  expect(cycleOf(block, 'd', null)).not.toHaveProperty('cost');
});

describe('costLine', () => {
  const spend = { steps: 3, input: 6, cacheWrite: 40, cacheRead: 500, output: 1234 };
  test('says what the gate measured', () => {
    const { measured } = measuredOf(tookOf(spend, [[0, 90_000]]), [865_508], 0);
    expect(costLine(measured)).toBe(
      '1.5 min with a reviewer running, 1 run, 1,234 output tokens, 865,508 Codex tokens',
    );
    expect(costLine(measuredOf(tookOf(spend, [[0, 90_000]]), [], 0).measured)).not.toContain(
      'Codex',
    );
  });
  test('says what it could not time, and that the rest is too low', () => {
    const { measured } = measuredOf(
      tookOf(
        spend,
        [
          [0, 60_000],
          [60_000, 120_000],
        ],
        1,
      ),
      [],
      2,
    );
    expect(costLine(measured)).toBe(
      'at least 2 min with a reviewer running, 2 runs, 1 ended unseen, 2 still running, 1,234 output tokens',
    );
  });
  test('says no reviewer ran when none did', () => {
    expect(costLine(measuredOf(NOTHING_TOOK, [], 0).measured)).toMatch(/^none measured \(/);
  });
});

test('a block is a summary when it has an Iterations line', () => {
  expect([isSummary(BLOCK), isSummary('Iterations:'), isSummary('Tier: full')]).toEqual([
    true,
    true,
    false,
  ]);
});

describe('isIncomplete', () => {
  const COMPLETE = [
    'Iterations: 2 (converged)',
    "Convergence: iteration 2: 0 of 1 from this cycle's fixes",
    'Findings fixed inline: 1',
    '  - a (codex, above, iteration 1)',
    '',
    'Findings deferred: 0',
  ].join('\n');
  test('is false for a block read whole', () => {
    expect(isIncomplete(cycleOf(COMPLETE, 'd', null))).toBe(false);
  });
  test.each([
    ['an unread iteration count', COMPLETE.replace('Iterations: 2', 'Iterations: several')],
    ['an unread fixed count', COMPLETE.replace('inline: 1', 'inline: not recorded')],
    ['no deferred count', COMPLETE.replace('Findings deferred: 0', '')],
    ['an unread Convergence line', COMPLETE.replace("this cycle's", 'own')],
    ['fewer readable bullets than stated', COMPLETE.replace('inline: 1', 'inline: 2')],
    ['a bullet with text after its source', COMPLETE.replace('iteration 1)', 'iteration 1) — 85')],
    ['a finding with no iteration', COMPLETE.replace(', iteration 1', '')],
  ])('is true for %s', (_name, block) => {
    expect(isIncomplete(cycleOf(block, 'd', null))).toBe(true);
  });
});

const keptOn = (date: string) => cycleOf('Iterations: 1 (converged)', date, null);
const datesOf = (cs: readonly Cycle[]) => cs.map((c) => c.date);

describe('cyclesIn', () => {
  const kept = ['2026-11-30', '2026-12-05', '2026-12-06', '2026-12-07'].map((d) => keptOn(d));
  const dates = datesOf;

  test('keeps the cycles from one day up to, not including, another', () => {
    expect(dates(cyclesIn(kept, { from: '2026-12-05', before: '2026-12-07' }))).toEqual([
      '2026-12-05',
      '2026-12-06',
    ]);
    expect(dates(cyclesIn(kept, { from: '2026-12-06' }))).toEqual(['2026-12-06', '2026-12-07']);
    expect(dates(cyclesIn(kept, { before: '2026-12-01' }))).toEqual(['2026-11-30']);
    expect(cyclesIn(kept, {})).toEqual(kept);
  });

  test.each(['2026-12', '12/06/2026', '2026-12-06T00:00:00Z', '', 'x2026-12-06'])(
    'refuses %j as a day, naming the form it takes',
    (day) => {
      expect(() => cyclesIn(kept, { from: day })).toThrow('YYYY-MM-DD');
      expect(() => cyclesIn(kept, { before: day })).toThrow('YYYY-MM-DD');
    },
  );
});

describe('rollupOf', () => {
  test('totals the cycles, a finding counted once overall and once per leg', () => {
    const a = cycleOf(BLOCK, 'd', null);
    const b = cycleOf(
      'Iterations: 1 (converged)\nConvergence: iteration 1 only\nFindings fixed inline: 0\nFindings deferred: 0',
      'd',
      null,
    );
    const r = rollupOf([a, b]);
    expect(r).toMatchObject({
      cycles: 2,
      incomplete: 0,
      meanIterations: 2,
      exits: { converged: 1, ceiling: 1, 'own-work': 0, spec: 0, unknown: 0 },
      fixedCount: 3,
      deferredCount: 1,
      fixed: { above: 2, below: 1, unknown: 0 },
      droveRounds: { above: 2, below: 1, unknown: 0 },
      deferred: { above: 0, below: 1, unknown: 0 },
      later: 5,
      selfCaused: 4,
    });
    const drove = (side: 'above' | 'below') => ({ ...ZERO, [side]: 1 });
    expect(r.byLeg).toEqual({
      'code-reviewer': { fixed: drove('above'), droveRounds: drove('above'), deferred: ZERO },
      'pr-test-analyzer': { fixed: drove('below'), droveRounds: drove('below'), deferred: ZERO },
      codex: { fixed: drove('above'), droveRounds: drove('above'), deferred: ZERO },
      'silent-failure-hunter': {
        fixed: drove('above'),
        droveRounds: drove('above'),
        deferred: ZERO,
      },
      'type-design-analyzer': { fixed: ZERO, droveRounds: ZERO, deferred: drove('below') },
    });
  });
  test('counts a fix as driving a round only when another iteration followed it', () => {
    const r = rollupOf([
      cycleOf(
        [
          'Iterations: 2 (converged)',
          '  - x',
          'Findings fixed inline: 3',
          '  - a (codex, above, iteration 1)',
          '  - b (codex, above, iteration 2)',
          '  - c (codex, above)',
        ].join('\n'),
        'd',
        null,
      ),
    ]);
    expect([r.fixed.above, r.droveRounds.above]).toEqual([3, 1]);
  });
  test('counts an incomplete cycle, its null counts adding nothing', () => {
    const r = rollupOf([
      cycleOf('Iterations: 2 (converged)\n- a (codex, above)', 'd', null),
      cycleOf(BLOCK, 'd', null),
    ]);
    expect([r.cycles, r.incomplete, r.fixedCount, r.later]).toEqual([2, 1, 3, 5]);
  });
  test('splits its cycles by tier, an unread tier in neither', () => {
    const { measured } = measuredOf(tookOf(NO_SPEND, [[0, 120_000]]), [], 0);
    const r = rollupOf([
      { ...cycleOf(tiered('light (prose)'), 'd', null), measured },
      cycleOf(tiered('full'), 'd', null),
      cycleOf(tiered('full'), 'd', null),
      cycleOf(tiered('heavy'), 'd', null),
    ]);
    const one = { fixed: { ...ZERO, above: 1 }, deferred: { ...ZERO, below: 1 } };
    expect(r.byTier.light).toEqual({ cycles: 1, minutes: 2, ...one });
    expect(r.byTier.full).toEqual({
      cycles: 2,
      minutes: 0,
      fixed: { ...ZERO, above: 2 },
      deferred: { ...ZERO, below: 2 },
    });
  });
  test('has no mean with no counted iterations', () => {
    expect(rollupOf([]).meanIterations).toBeNull();
  });

  test('totals what the costed cycles spent, and counts the partial ones', () => {
    const r = rollupOf([
      costed(
        'a1',
        { minutes: 12, legs: 5, subagentTokens: 1000, codexTokens: 9000 },
        { minutes: 3.5, legs: 1, subagentTokens: 200 },
      ),
      costed(
        'b2',
        { minutes: 0.1, legs: 2, subagentTokens: 300 },
        { minutes: 0.2, legs: 1, isPartial: true },
      ),
      costed('c3'),
    ]);
    expect(r.recent.map((c) => c.cost?.minutes)).toEqual([15.5, 0.3, undefined]);
    expect(r.recent.map((c) => c.cost?.isPartial)).toEqual([false, true, undefined]);
    expect(r.cost).toEqual({
      cycles: 2,
      partial: 1,
      minutes: 15.8,
      legs: 9,
      subagentTokens: 1500,
      codexTokens: 9000,
      steps: 0,
      input: 0,
      cacheWrite: 0,
      cacheRead: 0,
      output: 0,
    });
  });
  test('lists the newest cycles with their commit, cost and findings, oldest first', () => {
    const r = rollupOf([
      costed('a1', { minutes: 12, legs: 5, subagentTokens: 1000 }),
      costed('b2'),
    ]);
    const row = { date: '2026-11-12', tier: 'full', iterations: 1, fixed: 2, deferred: 1 };
    expect(r.recent).toEqual([
      {
        ...row,
        head: 'a1',
        cost: {
          minutes: 12,
          legs: 5,
          subagentTokens: 1000,
          codexTokens: null,
          ...UNSPENT,
          isPartial: false,
        },
      },
      { ...row, head: 'b2', cost: null },
    ]);
  });
  test('totals the largest token count it keeps without rounding it', () => {
    const r = rollupOf([costed('a1', { subagentTokens: 9_007_199_254_740_991 })]);
    expect(r.recent[0]?.cost?.subagentTokens).toBe(Number.MAX_SAFE_INTEGER);
  });
  test(`lists at most the newest ${RECENT}`, () => {
    const many = Array.from({ length: RECENT + 2 }, (_, i) => costed(`h${i}`));
    const heads = rollupOf(many).recent.map((c) => c.head);
    expect([heads.length, heads[0], heads.at(-1)]).toEqual([RECENT, 'h2', `h${RECENT + 1}`]);
  });
});

function memoryStore(): Store {
  const data = new Map<string, unknown>();
  return {
    get: (k) => Promise.resolve(structuredClone(data.get(k))),
    set: (k, v) => {
      data.set(k, structuredClone(v));
      return Promise.resolve();
    },
    keys: () => Promise.resolve([...data.keys()]),
    delete: (k) => {
      data.delete(k);
      return Promise.resolve();
    },
  };
}

const cycle = (n: number): Cycle => ({ ...cycleOf(BLOCK, 'd', null), iterations: n });
const never = (): never => {
  throw new Error('nothing measured');
};
const iterationsIn = async (s: Store) => {
  const kept = await readCycles(s, '/r/.git');
  return kept.map((c) => c.iterations);
};

describe("the gate's own count", () => {
  const legSpend = { steps: 3, input: 6, cacheWrite: 40, cacheRead: 500, output: 70 };
  test('is the total, with the Codex logs read', () => {
    const took = tookOf(
      legSpend,
      [
        [0, 60_000],
        [30_000, 90_000],
      ],
      1,
    );
    expect(measuredOf(took, [100, 250], 2).measured).toEqual({
      codexTokens: 350,
      minutes: 1.5,
      runs: 2,
      untimed: 1,
      running: 2,
      ...legSpend,
    });
  });
  test.each([
    ['ended unseen', 1, 0],
    ['still running', 0, 1],
  ])('a cycle with a leg %s is partial', (_, untimed, running) => {
    const { measured } = measuredOf(tookOf(legSpend, [[0, 60_000]], untimed), [], running);
    const r = rollupOf([{ ...cycleOf(BLOCK, 'd', null), measured }]);
    expect([r.cost.partial, r.recent[0]?.cost?.isPartial]).toEqual([1, true]);
  });
  test('says nothing of Codex when no log was read, and nothing at all with neither', () => {
    expect(measuredOf(tookOf(legSpend), [], 0).measured?.codexTokens).toBeNull();
    expect(measuredOf(NOTHING_TOOK, [], 0)).toEqual({});
  });
  test('counts a cycle whose summary states no cost', () => {
    const { measured } = measuredOf(tookOf(legSpend, [[0, 60_000]]), [], 0);
    const r = rollupOf([{ ...cycleOf(BLOCK, 'd', null), cost: undefined, measured }]);
    expect(r.cost).toMatchObject({ cycles: 1, steps: 3, minutes: 1, legs: 1 });
    expect(r.recent[0]?.cost).toMatchObject({ steps: 3, minutes: 1 });
  });
  test('stands for what an older summary stated, but a time it did not measure', () => {
    const stated = costed('a1', { minutes: 3, legs: 2, codexTokens: 5 });
    const { measured } = measuredOf(tookOf(legSpend, [[0, 60_000]]), [900], 0);
    const now = rollupOf([{ ...stated, measured }]).recent[0]?.cost;
    expect(now).toMatchObject({ minutes: 1, legs: 1, steps: 3, codexTokens: 900 });
    const { minutes: _m, runs: _r, untimed: _u, running: _n, ...older } = measured ?? never();
    const then = rollupOf([{ ...stated, measured: older }]).recent[0]?.cost;
    expect(then).toMatchObject({ minutes: 3, legs: 2, steps: 3, codexTokens: 900 });
  });
});

describe('the cycle store', () => {
  test('keeps cycles per repository, oldest first', async () => {
    const s = memoryStore();
    await recordCycle(s, '/r/.git', cycle(1), 1, 't');
    await recordCycle(s, '/r/.git', cycle(2), 2, 't');
    await recordCycle(s, '/other/.git', cycle(3), 3, 't');
    expect(await iterationsIn(s)).toEqual([1, 2]);
  });
  test('keeps a cycle with its tree, and reads one kept before trees were', async () => {
    const s = memoryStore();
    const tree = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
    await recordCycle(s, '/r/.git', { ...cycle(1), tree }, 1, 't');
    await recordCycle(s, '/r/.git', cycle(2), 2, 't');
    const kept = await readCycles(s, '/r/.git');
    expect(kept.map((c) => c.tree)).toEqual([tree, undefined]);
  });
  test('drops a kept cycle whose tree is no object id', async () => {
    const s = memoryStore();
    await recordCycle(s, '/r/.git', { ...cycle(1), tree: 'HEAD' }, 1, 't');
    expect(await iterationsIn(s)).toEqual([]);
  });
  test(`keeps the newest ${KEPT}`, async () => {
    const s = memoryStore();
    for (let i = 1; i <= KEPT + 2; i++) await recordCycle(s, '/r/.git', cycle(i), i, 't');
    const kept = await readCycles(s, '/r/.git');
    expect([kept.length, kept[0]?.iterations]).toEqual([KEPT, 3]);
  });
  test(`keeps the newest ${KEPT} across every repository, and nothing else in the store`, async () => {
    const s = memoryStore();
    await s.set('rounds:#x@0-t', 1);
    await s.set('cycles:#x@junk-t', 1);
    for (let i = 2; i <= KEPT; i++) await recordCycle(s, '/busy/.git', cycle(i), i, 't');
    // Written after the busy ones but timed before them, so only ordering by
    // when each was kept prunes it first.
    await recordCycle(s, '/quiet/.git', cycle(1), 1, 't');
    await recordCycle(s, '/busy/.git', cycle(KEPT + 1), KEPT + 1, 't');
    expect(await readCycles(s, '/quiet/.git')).toEqual([]);
    const busy = await readCycles(s, '/busy/.git');
    expect([busy.length, busy[0]?.iterations]).toEqual([KEPT, 2]);
    expect(await s.get('rounds:#x@0-t')).toBe(1);
    expect(await s.get('cycles:#x@junk-t')).toBe(1);
  });
  test('names both errors when the prune and then the write fail', async () => {
    const s = memoryStore();
    for (let i = 1; i <= KEPT; i++) await recordCycle(s, '/r/.git', cycle(i), i, 't');
    const full = new Error('disk full');
    const failing: Store = {
      ...s,
      delete: () => Promise.reject(new Error('delete refused')),
      set: () => Promise.reject(full),
    };
    const thrown = await recordCycle(failing, '/r/.git', cycle(KEPT + 1), KEPT + 1, 't').catch(
      (error: unknown) => error,
    );
    expect(thrown).toMatchObject({
      message: 'disk full; removing older cycles failed first: delete refused',
    });
    expect((thrown as Error).cause).toBe(full);
  });
  test('throws the write error itself when only the write fails', async () => {
    const full = new Error('disk full');
    const failing: Store = { ...memoryStore(), set: () => Promise.reject(full) };
    await expect(recordCycle(failing, '/r/.git', cycle(1), 1, 't')).rejects.toBe(full);
  });
  test('keeps the cycle, and returns the error, when the prune fails', async () => {
    const s = memoryStore();
    for (let i = 1; i <= KEPT; i++) await recordCycle(s, '/r/.git', cycle(i), i, 't');
    const refused = new Error('delete refused');
    const failing: Store = { ...s, delete: () => Promise.reject(refused) };
    const pruned = await recordCycle(failing, '/r/.git', cycle(KEPT + 1), KEPT + 1, 't');
    expect(pruned?.pruneError).toBe(refused);
    const over = await s.keys();
    expect(over.length).toBe(KEPT + 1);
    expect(await recordCycle(s, '/r/.git', cycle(KEPT + 2), KEPT + 2, 't')).toBeNull();
    const back = await s.keys();
    const kept = await readCycles(s, '/r/.git');
    expect([back.length, kept.at(-1)?.iterations]).toEqual([KEPT, KEPT + 2]);
  });
  test('frees room before the write, so a store full of cycles takes the next one', async () => {
    const s = memoryStore();
    for (let i = 1; i <= KEPT + 1; i++) await s.set(`cycles:#x@${i}-t`, cycle(i));
    const full: Store = {
      ...s,
      set: async (k, v) => {
        const keys = await s.keys();
        if (keys.length > KEPT) throw new Error('store over 4 MiB');
        await s.set(k, v);
      },
    };
    await expect(recordCycle(full, '/r/.git', cycle(1), KEPT + 2, 't')).resolves.toBeNull();
  });
  test('keeps a cycle whose clock reads older than every cycle kept', async () => {
    const s = memoryStore();
    for (let i = 1; i <= KEPT; i++) await recordCycle(s, '/r/.git', cycle(i), 100 + i, 't');
    await recordCycle(s, '/r/.git', cycle(KEPT + 1), 1, 't');
    const kept = await readCycles(s, '/r/.git');
    expect(kept[0]?.iterations).toBe(KEPT + 1);
  });
  const finding = { legs: ['codex'], side: 'above', iteration: 1 };
  const spent = {
    iteration: 1,
    minutes: 2.5,
    legs: 2,
    subagentTokens: 10,
    codexTokens: null,
    isPartial: false,
  };
  test('keeps an entry with a cost, and one written before costs were kept', async () => {
    const s = memoryStore();
    await recordCycle(s, '/r/.git', cycle(1), 1, 't');
    const unstated = { ...spent, iteration: 2, minutes: null, legs: null, subagentTokens: null };
    await recordCycle(s, '/r/.git', { ...cycle(2), cost: [spent, unstated] }, 2, 't');
    const kept = await readCycles(s, '/r/.git');
    expect(kept.map((c) => c.cost)).toEqual([undefined, [spent, unstated]]);
  });
  test("keeps the gate's own count beside the stated cost, and drops a malformed one", async () => {
    const s = memoryStore();
    const legSpend = { steps: 3, input: 6, cacheWrite: 40, cacheRead: 500, output: 70 };
    const { measured } = measuredOf(tookOf(legSpend, [[0, 60_000]]), [900], 0);
    await recordCycle(s, '/r/.git', { ...cycle(1), cost: [spent], measured }, 1, 't');
    for (const [i, part] of [
      { steps: -1 },
      { minutes: -1 },
      { minutes: null },
      { runs: 1.5 },
      { untimed: -1 },
      { running: 0.5 },
    ].entries()) {
      const bad = { ...measured, ...part } as Cycle['measured'];
      await recordCycle(s, '/r/.git', { ...cycle(2), cost: [spent], measured: bad }, 2 + i, 't');
    }
    const kept = await readCycles(s, '/r/.git');
    expect(kept.map((c) => c.measured)).toEqual([measured]);
  });
  test("reads the gate's own count kept before it measured time", async () => {
    const s = memoryStore();
    const measured = { codexTokens: null, ...NO_SPEND, steps: 3 };
    await recordCycle(s, '/r/.git', { ...cycle(1), measured }, 1, 't');
    const kept = await readCycles(s, '/r/.git');
    expect(kept.map((c) => c.measured)).toEqual([measured]);
  });
  test.each([
    ['an unknown exit', { exit: 'gone' }],
    ['an unknown tier', { tier: 'heavy' }],
    ['a date that is no string', { date: 0 }],
    ['a string iteration count', { iterations: '2' }],
    ['zero iterations', { iterations: 0 }],
    ['a negative later count', { later: -1 }],
    ['a fractional self-caused count', { selfCaused: 1.5 }],
    ['more self-caused than later', { later: 1, selfCaused: 2 }],
    ['later missing, self-caused zero', { later: null, selfCaused: 0 }],
    ['later set, self-caused missing', { later: 3, selfCaused: null }],
    ['an unsafe count', { fixedCount: 1e300 }],
    ['deferred that is no list', { deferred: 'abc' }],
    ['legs that are no list', { fixed: [{ ...finding, legs: 'codex' }] }],
    ['an unknown leg', { fixed: [{ ...finding, legs: ['__proto__'] }] }],
    ['a leg twice', { fixed: [{ ...finding, legs: ['codex', 'codex'] }] }],
    ['an unknown side', { deferred: [{ ...finding, side: 'x' }] }],
    ['an iteration of zero', { fixed: [{ ...finding, iteration: 0 }] }],
    ['a cost that is no list', { cost: 'cheap' }],
    ['an empty cost', { cost: [] }],
    ['one bad clause among good ones', { cost: [spent, { ...spent, iteration: 0 }] }],
    ['negative legs', { cost: [{ ...spent, legs: -1 }] }],
    ['fractional Codex tokens', { cost: [{ ...spent, codexTokens: 1.5 }] }],
    ['a cost clause with no iteration', { cost: [{ ...spent, iteration: 0 }] }],
    ['negative minutes', { cost: [{ ...spent, minutes: -1 }] }],
    ['fractional tokens', { cost: [{ ...spent, subagentTokens: 1.5 }] }],
    ['a partial flag that is no boolean', { cost: [{ ...spent, isPartial: 'yes' }] }],
  ])('leaves out an entry with %s', async (_name, broken) => {
    const s = memoryStore();
    await recordCycle(s, '/r/.git', cycle(1), 1, 't');
    await recordCycle(s, '/r/.git', { ...cycle(2), ...broken } as unknown as Cycle, 2, 't');
    expect(await iterationsIn(s)).toEqual([1]);
  });
  test('keeps an entry whose stated counts are missing', async () => {
    const s = memoryStore();
    await recordCycle(
      s,
      '/r/.git',
      { ...cycle(1), fixedCount: null, later: null, selfCaused: null },
      1,
      't',
    );
    expect(await iterationsIn(s)).toEqual([1]);
  });
});
