import type { MatchedHook } from 'claude-code';

import { ensureRoot, type $, type Input, type NextOf, type Output } from '../base/engine';
import { deny } from '../base/refusal';
import { insideRepo } from './containment';
import { runningLeg } from './state';

type EditHook = MatchedHook<'tool.call', { tool: 'Edit' }>;
type WriteHook = MatchedHook<'tool.call', { tool: 'Write' }>;
type NotebookHook = MatchedHook<'tool.call', { tool: 'NotebookEdit' }>;

// A reviewer changing the tree it reviews voids its own review and can land in
// the user's commit; scratch work belongs outside the repository.
async function containedEdit(
  $: $,
  agentId: string | undefined,
  path: string,
): Promise<{ deny: string } | null> {
  const leg = runningLeg(agentId);
  if (leg === null) return null;
  let top: string | null;
  try {
    const session = leg.spawnTop === undefined ? await ensureRoot($) : null;
    top = leg.spawnTop ?? session?.top ?? null;
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return deny(
      `the gate could not find the repository under review (${why}), so it refuses a reviewer's edits. Report back instead.`,
    );
  }
  if (top === null || !insideRepo(path, top)) return null;
  return deny(
    `reviewers do not edit the repository under review (${top}). Copy what you need into a private directory from mktemp -d and change the copy.`,
  );
}

export async function onEditContained(
  $: $,
  e: Input<EditHook>,
  next: NextOf<EditHook>,
): Promise<Output<EditHook>> {
  return (await containedEdit($, e.agentId, e.file_path)) ?? next(e);
}

export async function onWriteContained(
  $: $,
  e: Input<WriteHook>,
  next: NextOf<WriteHook>,
): Promise<Output<WriteHook>> {
  return (await containedEdit($, e.agentId, e.file_path)) ?? next(e);
}

export async function onNotebookEdit(
  $: $,
  e: Input<NotebookHook>,
  next: NextOf<NotebookHook>,
): Promise<Output<NotebookHook>> {
  return (await containedEdit($, e.agentId, e.notebook_path)) ?? next(e);
}
