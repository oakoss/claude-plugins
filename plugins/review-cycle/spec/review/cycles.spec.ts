import { describe, expect, test } from 'vitest';

import type { Store } from '../../hooks/base/store';
import {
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
} from '../../hooks/review/cycles';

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

const costOf = (line: string) => cycleOf(`Iterations: 1 (converged)\n${line}`, 'd', null).cost;

const clause = (text: string) => costOf(`Cost: iteration 1: ${text}`)?.[0];

const costed = (head: string, cost: string) =>
  cycleOf(
    `Tier: full\nIterations: 1 (converged)\nFindings fixed inline: 2\nFindings deferred: 1\nCost: ${cost}`,
    '2026-11-12',
    head,
  );

const UNSPENT = { steps: null, input: null, cacheWrite: null, cacheRead: null, output: null };

describe('the Cost line', () => {
  const one = {
    iteration: 1,
    minutes: 12,
    legs: 5,
    subagentTokens: 253_086,
    codexTokens: 1_812_691,
    ...UNSPENT,
    isPartial: false,
  };

  test.each([
    [
      'the template’s commas',
      'Cost: iteration 1: 12 min wall-clock, 5 legs, 253086 subagent tokens, 1812691 Codex tokens, iteration 2: 3 min wall-clock, 1 leg, 36458 subagent tokens',
    ],
    [
      'a semicolon and thousands separators',
      'Cost: iteration 1: 12 min wall-clock, 5 legs, 253,086 subagent tokens, 1,812,691 Codex tokens; iteration 2: 3 min wall-clock, 1 leg, 36,458 subagent tokens',
    ],
  ])('reads each iteration’s clause, joined by %s', (_, line) => {
    expect(costOf(line)).toEqual([
      one,
      { ...one, iteration: 2, minutes: 3, legs: 1, subagentTokens: 36_458, codexTokens: null },
    ]);
  });

  test('reads a number a clause leaves out as null, and names a partial clause', () => {
    expect(
      costOf(
        'Cost: iteration 1: 8.5 min wall-clock, 2 legs, 78474 subagent tokens, not reported: codex',
      ),
    ).toEqual([
      {
        iteration: 1,
        minutes: 8.5,
        legs: 2,
        subagentTokens: 78_474,
        codexTokens: null,
        ...UNSPENT,
        isPartial: true,
      },
    ]);
  });

  test("reads the legs' spend, as legSpend sums it", () => {
    const [cost] =
      costOf(
        'Cost: iteration 1: 9 min wall-clock, 4 legs, 77,355 subagent tokens, 85 steps, 152 input, 214,834 cache-write, 4,135,370 cache-read, 45,148 output tokens',
      ) ?? [];
    expect(cost).toMatchObject({
      subagentTokens: 77_355,
      steps: 85,
      input: 152,
      cacheWrite: 214_834,
      cacheRead: 4_135_370,
      output: 45_148,
    });
  });

  test('reads no spend from a number outside the run of five', () => {
    const [cost] =
      costOf(
        'Cost: iteration 1: 2 legs, 900 subagent tokens, not reported: codex (stopped after 20 steps), review-2 output-checker',
      ) ?? [];
    expect(cost).toMatchObject(UNSPENT);
  });

  test.each([
    ['Codex tokens unavailable (no session id)', true],
    ['2 legs, not reported: codex', true],
    ['2 legs, not reported: none', false],
    ['2 legs, 10 subagent tokens', false],
  ])('reads %j as missing usage: %s', (text, isPartial) => {
    expect(clause(text)?.isPartial).toBe(isPartial);
  });

  test.each([
    ['.5 min wall-clock', { minutes: null }],
    ['1,234.5 min wall-clock', { minutes: 1234.5 }],
    ['1.5 subagent tokens', { subagentTokens: null }],
    ['1 leg, 500 Codex tokens', { subagentTokens: null, codexTokens: 500 }],
    ['20 codex tokens', { codexTokens: 20 }],
    [
      '2 min wall-clock,2 legs,500 subagent tokens,800 Codex tokens',
      { minutes: 2, legs: 2, subagentTokens: 500, codexTokens: 800 },
    ],
    ['1,234 subagent tokens', { subagentTokens: 1234 }],
    [
      '99999999999999999999 subagent tokens, 7 Codex tokens',
      { subagentTokens: null, codexTokens: 7 },
    ],
  ])('reads %j whole or not at all', (text, read) => {
    expect(clause(text)).toMatchObject(read);
  });

  test('skips a clause whose iteration number is too large to keep', () => {
    expect(costOf('Cost: iteration 99999999999999999999: 2 min wall-clock')).toBeUndefined();
  });

  test.each([
    ['no Cost line', 'Tier: full'],
    ['not recorded', 'Cost: not recorded (the legs reported no usage)'],
    ['no iteration clause', 'Cost: 12 min wall-clock, 5 legs'],
    ['iteration 0', 'Cost: iteration 0: 12 min wall-clock'],
  ])('keeps no cost for %s', (_, line) => {
    expect(costOf(line)).toBeUndefined();
    expect(cycleOf(`Iterations: 1 (converged)\n${line}`, 'd', null)).not.toHaveProperty('cost');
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
  test('has no mean with no counted iterations', () => {
    expect(rollupOf([]).meanIterations).toBeNull();
  });

  test('totals what the costed cycles spent, and counts the partial ones', () => {
    const r = rollupOf([
      costed(
        'a1',
        'iteration 1: 12 min wall-clock, 5 legs, 1000 subagent tokens, 9000 Codex tokens, iteration 2: 3.5 min wall-clock, 1 leg, 200 subagent tokens',
      ),
      costed(
        'b2',
        'iteration 1: 0.1 min wall-clock, 2 legs, 300 subagent tokens, iteration 2: 0.2 min wall-clock, 1 leg, not reported: codex',
      ),
      costed('c3', 'not recorded (no usage reported)'),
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
      costed('a1', 'iteration 1: 12 min wall-clock, 5 legs, 1000 subagent tokens'),
      costed('b2', 'not recorded (no usage reported)'),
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
    const r = rollupOf([costed('a1', 'iteration 1: 9007199254740991 subagent tokens')]);
    expect(r.recent[0]?.cost?.subagentTokens).toBe(Number.MAX_SAFE_INTEGER);
  });
  test(`lists at most the newest ${RECENT}`, () => {
    const many = Array.from({ length: RECENT + 2 }, (_, i) => costed(`h${i}`, 'not recorded'));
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
const iterationsIn = async (s: Store) => {
  const kept = await readCycles(s, '/r/.git');
  return kept.map((c) => c.iterations);
};

describe("the gate's own count", () => {
  const legSpend = { steps: 3, input: 6, cacheWrite: 40, cacheRead: 500, output: 70 };
  test('sums the legs, a leg with no spend counting as one that spent nothing seen', () => {
    expect(measuredOf([legSpend, legSpend, null], [100, 250])).toEqual({
      measured: {
        codexTokens: 350,
        steps: 6,
        input: 12,
        cacheWrite: 80,
        cacheRead: 1000,
        output: 140,
      },
    });
  });
  test('says nothing of Codex when no log was read, and nothing at all with neither', () => {
    expect(measuredOf([legSpend], []).measured?.codexTokens).toBeNull();
    expect(measuredOf([], [])).toEqual({});
  });
  test('counts a cycle whose summary states no cost', () => {
    const { measured } = measuredOf([legSpend], []);
    const r = rollupOf([{ ...cycleOf(BLOCK, 'd', null), cost: undefined, measured }]);
    expect(r.cost).toMatchObject({ cycles: 1, steps: 3, minutes: 0 });
    expect(r.recent[0]?.cost).toMatchObject({ steps: 3, minutes: null });
  });
  test('stands for the spend and Codex tokens the summary states', () => {
    const block = `${BLOCK}\nCost: iteration 1: 3 min wall-clock, 2 legs, 50 subagent tokens, 1 steps, 1 input, 1 cache-write, 1 cache-read, 1 output tokens`;
    const stated = cycleOf(block, 'd', null);
    const { measured } = measuredOf([legSpend], [900]);
    const cost = rollupOf([{ ...stated, measured }]).recent[0]?.cost;
    expect(cost).toMatchObject({ minutes: 3, legs: 2, steps: 3, cacheRead: 500, codexTokens: 900 });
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
    const { measured } = measuredOf([legSpend, null], [900]);
    await recordCycle(s, '/r/.git', { ...cycle(1), cost: [spent], measured }, 1, 't');
    const bad = { ...measured, steps: -1 } as Cycle['measured'];
    await recordCycle(s, '/r/.git', { ...cycle(2), cost: [spent], measured: bad }, 2, 't');
    const kept = await readCycles(s, '/r/.git');
    expect(kept.map((c) => c.measured)).toEqual([measured]);
  });
  test('keeps a cycle whose Cost line states a number too large to keep', async () => {
    const s = memoryStore();
    const block = `${BLOCK}\nCost: iteration 1: 2 min wall-clock, 99999999999999999999 subagent tokens`;
    await recordCycle(s, '/r/.git', cycleOf(block, 'd', null), 1, 't');
    const kept = await readCycles(s, '/r/.git');
    expect(kept.map((c) => c.cost?.[0]?.subagentTokens)).toEqual([null]);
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
