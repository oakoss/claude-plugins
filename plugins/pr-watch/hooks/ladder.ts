// Whether review-cycle's stop-before setting lets Claude merge unasked. Pure.
//
// The same precedence review-cycle applies, repeated because a module imports
// only its own plugin's files: the local file's value, else the one review-cycle
// loaded with, made earlier by the project file's.

import { at } from './github';

const RUNGS = ['push', 'open PR', 'merge', 'release'] as const;
type Rung = (typeof RUNGS)[number];
// Rungs earlier versions offered, read as review-cycle reads them.
const RETIRED: Readonly<Record<string, Rung>> = { commit: 'push', 'never stop': 'release' };

const PLUGIN = /^review-cycle(@|$)/;
const DEFAULT: Rung = 'push';

const rank = (r: Rung): number => RUNGS.indexOf(r);

const rungOf = (value: unknown): Rung | null =>
  typeof value === 'string' && Object.hasOwn(RETIRED, value)
    ? (RETIRED[value] ?? null)
    : (RUNGS.find((r) => r === value) ?? null);

// The engine lists review-cycle's /config rows only while it is loaded; null
// when it is not, or its Publish gate is off (`follow` takes `enabled`).
export function loadedRung(rows: readonly { key: string; value: unknown }[]): Rung | null {
  const valueOf = (field: string) => rows.find((r) => r.key === `review-cycle.${field}`)?.value;
  const publish = valueOf('publish');
  const on = publish === 'on' ? true : publish === 'off' ? false : valueOf('enabled');
  if (on !== true) return null;
  return rungOf(valueOf('stopBefore')) ?? DEFAULT;
}

// A settings file's value for review-cycle, under its bare or qualified name;
// a value outside the options stops before every step, as review-cycle reads it.
export function configured(pluginConfigs: unknown): Rung | null {
  if (pluginConfigs === null || typeof pluginConfigs !== 'object') return null;
  let found: Rung | null = null;
  for (const [name, entry] of Object.entries(pluginConfigs)) {
    if (!PLUGIN.test(name) || entry === null || typeof entry !== 'object') continue;
    const options = at(entry, 'options');
    if (options === null || typeof options !== 'object' || !('stopBefore' in options)) continue;
    const value = rungOf(options.stopBefore) ?? RUNGS[0];
    if (found === null || rank(value) < rank(found)) found = value;
  }
  return found;
}

export function mergesUnasked({
  user,
  project,
  local,
}: {
  user: Rung;
  project: Rung | null;
  local: Rung | null;
}): boolean {
  let rung = local ?? user;
  if (local === null && project !== null && rank(project) < rank(rung)) rung = project;
  return rank('merge') < rank(rung);
}
