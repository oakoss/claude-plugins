import type { Caught, CatchHandler, MatchedHook } from 'claude-code';

import {
  currentText,
  ensureRoot,
  gitOf,
  type $,
  type Input,
  type NextOf,
  type Output,
} from '../engine';
import { messageOf, reviewablePaths, worktreeTree, type Repo } from '../git';
import { deny } from '../refusal';
import {
  applyEdit,
  isJsonPath,
  isStorePath,
  marketplaceOf,
  namesSwitch,
  touchesGate,
} from '../settings';
import { loadShellAliases } from '../shell/aliases-io';
import { readCommand } from '../shell/command';
import { baseState } from '../state';
import { editsSkipped, mayWrite, measureEdits } from './edits';

export type BashHook = MatchedHook<'tool.call', { tool: 'Bash' }>;
type EditHook = MatchedHook<'tool.call', { tool: 'Edit' }>;
type WriteHook = MatchedHook<'tool.call', { tool: 'Write' }>;
type MonitorHook = MatchedHook<'tool.call', { tool: 'Monitor' }>;

export const SWITCHED_BY_USER =
  'review-cycle is switched on and off only by the user, in /config. Ask them; to read a settings file, use the Read tool. The reviews it keeps under plugins/store are written only by the gate.';

export async function onEdit(
  $: $,
  e: Input<EditHook>,
  next: NextOf<EditHook>,
): Promise<Output<EditHook>> {
  if (isStorePath(e.file_path)) return deny(SWITCHED_BY_USER);
  if (!isJsonPath(e.file_path)) return next(e);
  const before = await currentText($, e.file_path);
  // An edit to a missing file creates it with the new text.
  if (before === null) return touchesGate(null, e.new_string) ? deny(SWITCHED_BY_USER) : next(e);
  const after = applyEdit(before, e.old_string, e.new_string, e.replace_all === true);
  // An edit the gate cannot replay passes only when neither the file, which
  // holds the text it replaces, nor its new text names a switch.
  const touches =
    after === null ? namesSwitch(before) || namesSwitch(e.new_string) : touchesGate(before, after);
  return touches ? deny(SWITCHED_BY_USER) : next(e);
}

export async function onWrite(
  $: $,
  e: Input<WriteHook>,
  next: NextOf<WriteHook>,
): Promise<Output<WriteHook>> {
  if (isStorePath(e.file_path)) return deny(SWITCHED_BY_USER);
  if (!isJsonPath(e.file_path)) return next(e);
  if (touchesGate(await currentText($, e.file_path), e.content)) return deny(SWITCHED_BY_USER);
  return next(e);
}

// A settings file the gate could not read may be switching it off.
function fileCheckFailed(path: string, next: Caught): { deny: string } | null {
  if (next.called || !isJsonPath(path)) return null;
  return deny(
    `the gate could not check whether this changes its own switch (${next.error.message ?? next.error.kind}), so it is refused.`,
  );
}

export function onEditError(
  $: $,
  e: Input<EditHook>,
  next: NextOf<EditHook> & Caught,
): ReturnType<CatchHandler<EditHook>> {
  return fileCheckFailed(e.file_path, next) ?? next(e);
}

export function onWriteError(
  $: $,
  e: Input<WriteHook>,
  next: NextOf<WriteHook> & Caught,
): ReturnType<CatchHandler<WriteHook>> {
  return fileCheckFailed(e.file_path, next) ?? next(e);
}

// Monitor runs a shell command the Bash hooks never see, so one that the gate
// would judge, or that touches its switch, goes through Bash instead.
export async function onMonitor(
  $: $,
  e: Input<MonitorHook>,
  next: NextOf<MonitorHook>,
): Promise<Output<MonitorHook>> {
  if (e.command === undefined) return next(e);
  await loadShellAliases($);
  const r = readCommand(e.command, baseState.shellAliases, marketplaceOf($.plugin.root));
  const judged =
    r.touchesGate ||
    r.classification.kind !== 'none' ||
    r.gh.length > 0 ||
    r.aliasCalls.length > 0 ||
    r.stackRewrite !== null;
  if (!judged) return next(e);
  return deny(
    'Monitor runs commands the gate does not check. Run a command that commits, pushes, opens, merges, approves or comments on a pull request, releases, rewrites a gh stack, calls a git alias or writes settings with the Bash tool.',
  );
}

export function onMonitorError(
  $: $,
  e: Input<MonitorHook>,
  next: NextOf<MonitorHook> & Caught,
): ReturnType<CatchHandler<MonitorHook>> {
  if (next.called || e.command === undefined) return next(e);
  return deny(
    `the gate could not check this command (${next.error.message ?? next.error.kind}), so it is refused.`,
  );
}

// A note, never a refusal: the command has already run. Reviewer legs are
// compared by the gate already, and a background command is still running
// when the call returns. Never throws, so the gate's own notes always arrive.
export async function onBashEdits(
  $: $,
  e: Input<BashHook>,
  next: NextOf<BashHook>,
  isReviewerLeg: (agentId: string | undefined) => boolean,
): Promise<Output<BashHook>> {
  const skip =
    isReviewerLeg(e.agentId) ||
    e.run_in_background === true ||
    !mayWrite(e.command, baseState.shellAliases);
  if (skip) return next(e);
  let root: Repo | null;
  // onBash, registered first, has already looked the root up; this guards a
  // registration order where it has not.
  try {
    root = await ensureRoot($);
  } catch (error) {
    return withNote(next(e), editsSkipped(messageOf(error)));
  }
  if (root === null) return next(e);
  const { top } = root;
  const git = gitOf($);
  const { result, note } = await measureEdits(
    () => worktreeTree(git, top),
    (before, after) => reviewablePaths(git, top, before, after, 'listing what the command changed'),
    () => next(e),
  );
  return note === null ? result : withNote(result, note);
}

export async function withNote(
  result: Output<BashHook> | Promise<Output<BashHook>>,
  note: string,
): Promise<Output<BashHook>> {
  const r = await result;
  if (r.deny !== undefined) return r;
  return { ...r, context: [...(r.context ?? []), note] };
}
