// Where the agent stops to ask the user before an outward step. Pure.
//
// One setting, review-cycle's `stopBefore`: a step below the chosen rung runs
// without asking, one at or above it needs the user's request. Claude Code
// passes the register options only from user and managed settings, so the
// gate reads the project's and the local file's pluginConfigs itself.

import { covers, type Grant } from './consent';

// A release always asks, so no rung lets one through.
export const RUNGS = ['push', 'open PR', 'merge', 'release'] as const;
export type StopBefore = (typeof RUNGS)[number];
export const DEFAULT_STOP: StopBefore = 'push';
// What a setting the gate cannot trust falls back to.
export const STRICTEST: StopBefore = 'push';
// Rungs earlier versions offered, read as the nearest one kept: commits need
// neither a review nor a request, and nothing lets a release through.
const RETIRED: Readonly<Record<string, StopBefore>> = { commit: 'push', 'never stop': 'release' };

// The steps the gate judges, in rung order.
export type Step = 'push' | 'pr' | 'comment' | 'merge' | 'approve' | 'release';
const STEP_RUNG: Record<Step, StopBefore> = {
  push: 'push',
  pr: 'open PR',
  // A comment is as public as the pull request it lands on, and as easy to take back.
  comment: 'open PR',
  merge: 'merge',
  // An approval can be all a merge waits for.
  approve: 'merge',
  release: 'release',
};

export type Source = 'default' | 'user' | 'project' | 'local' | 'mandate' | 'off';
// A job's rung is always merge; a setting's is any.
export type Ladder =
  | Readonly<{ stopBefore: StopBefore; source: Exclude<Source, 'mandate' | 'off'> }>
  | Readonly<{ stopBefore: typeof MANDATE; source: 'mandate' }>
  | Readonly<{ stopBefore: 'release'; source: 'off' }>;

export const PUBLISH_OFF: Ladder = { stopBefore: 'release', source: 'off' };

// The Publish gate is off: only a release, a force push, a remote delete and a
// merge with --admin still need the user.
export const isCore = (ladder: Ladder): boolean => ladder.source === 'off';

const PLUGIN = /^review-cycle(@|$)/;

const rank = (r: StopBefore): number => RUNGS.indexOf(r);

// A value outside the options counts as unset, as Claude Code documents for
// the options it passes.
export function stopBeforeOf(value: unknown): StopBefore | null {
  if (typeof value === 'string' && Object.hasOwn(RETIRED, value)) return RETIRED[value] ?? null;
  return RUNGS.find((r) => r === value) ?? null;
}

// A retired rung a value names, as the status tool shows it, or null.
export function retiredOf(value: unknown): string | null {
  if (typeof value !== 'string' || !Object.hasOwn(RETIRED, value)) return null;
  return `"${value}" read as "${RETIRED[value] ?? STRICTEST}"`;
}

// The same for a settings file's pluginConfigs, read as configured reads them.
export function retiredIn(pluginConfigs: unknown): string | null {
  if (pluginConfigs === null || typeof pluginConfigs !== 'object') return null;
  for (const [name, entry] of Object.entries(pluginConfigs)) {
    if (!PLUGIN.test(name) || entry === null || typeof entry !== 'object') continue;
    const options: unknown = (entry as { options?: unknown }).options;
    if (options === null || typeof options !== 'object' || !('stopBefore' in options)) continue;
    const retired = retiredOf(options.stopBefore);
    if (retired !== null) return retired;
  }
  return null;
}

// The value a settings file's pluginConfigs gives review-cycle, under its bare
// name or a marketplace-qualified one (`review-cycle@oakoss`). A value outside
// the options stops before every step: a typo meant to stop earlier must not
// leave a looser rung in force.
export function configured(pluginConfigs: unknown): StopBefore | null {
  if (pluginConfigs === null || typeof pluginConfigs !== 'object') return null;
  let found: StopBefore | null = null;
  for (const [name, entry] of Object.entries(pluginConfigs)) {
    if (!PLUGIN.test(name) || entry === null || typeof entry !== 'object') continue;
    const options: unknown = (entry as { options?: unknown }).options;
    if (options === null || typeof options !== 'object' || !('stopBefore' in options)) continue;
    const value = stopBeforeOf(options.stopBefore) ?? STRICTEST;
    if (found === null || rank(value) < rank(found)) found = value;
  }
  return found;
}

// The local file is the user's own and gitignored, so it may set any rung. A
// committed project file only stops earlier than the user's own value.
export function effective(
  user: StopBefore | null,
  project: StopBefore | null,
  local: StopBefore | null,
): Ladder {
  if (local !== null) return { stopBefore: local, source: 'local' };
  // Claude Code fills in the option's default, so a user value equal to it
  // cannot be told from no value at all.
  const mine: Ladder =
    user === null || user === DEFAULT_STOP
      ? { stopBefore: DEFAULT_STOP, source: 'default' }
      : { stopBefore: user, source: 'user' };
  if (project !== null && rank(project) < rank(mine.stopBefore)) {
    return { stopBefore: project, source: 'project' };
  }
  return mine;
}

// A typed /pr-kit:do-epic lets pushes and pull requests run until the job
// ends, as a setting of merge would; a setting that stops later stands.
export const MANDATE = 'merge' satisfies StopBefore;

export function withMandate(ladder: Ladder, epic: string | null): Ladder {
  if (epic === null || rank(ladder.stopBefore) >= rank(MANDATE)) return ladder;
  return { stopBefore: MANDATE, source: 'mandate' };
}

export function atOrAbove(step: Step, floor: Step): boolean {
  return rank(STEP_RUNG[step]) >= rank(STEP_RUNG[floor]);
}

// Whether the step needs the user's request under this ladder.
export function asks(ladder: Ladder, step: Step): boolean {
  return rank(STEP_RUNG[step]) >= rank(ladder.stopBefore);
}

// `unreadable` names the settings file that could not be read, and why.
// `retired` names a retired rung the setting in force was read from.
export type InForce = Ladder & { unreadable?: string; retired?: string };
// A step that runs without the user asking for it directly, by the ladder.
export type Unasked = { step: Step; ladder: Ladder };

type Allowed = Readonly<Record<Step, boolean>>;
export function permitted(granted: Grant, ladder: Ladder): Allowed {
  const free = (step: Step) => !asks(ladder, step);
  return {
    push: covers(granted, 'push') || free('push'),
    pr: granted.pr || free('pr'),
    comment: granted.comment || free('comment'),
    merge: granted.merge || free('merge'),
    approve: granted.approve || free('approve'),
    release: granted.release || free('release'),
  };
}

export const ASKED_FOR: Readonly<Record<Step, string>> = {
  push: 'a push',
  pr: 'a pull request',
  merge: 'a merge',
  approve: 'an approval',
  release: 'a release',
  comment: 'a comment on GitHub',
};

export function notAsked(step: Step, ladder: InForce): string {
  const why = `the user has not asked for ${ASKED_FOR[step]}`;
  return ladder.unreadable === undefined
    ? why
    : `could not read ${ladder.unreadable}, so the gate stops before every step, and ${why}`;
}

const WHERE: Record<Source, string> = {
  default: 'the default',
  user: '/config',
  project: '.claude/settings.json',
  local: '.claude/settings.local.json',
  mandate: 'raised by the user\'s typed "/pr-kit:do-epic"',
  off: 'the Publish gate switched off in /config',
};

export const where = (source: Source): string => WHERE[source];
