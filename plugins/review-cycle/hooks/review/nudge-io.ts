import type { HookFor } from 'claude-code';

import { ensureRoot, gitOf, type $, type Input } from '../base/engine';
import { messageOf, reviewablePaths, reviewBase, worktreeTree } from '../base/git';
import { baseState } from '../base/state';
import { coverageOf, type Coverage } from './coverage-git';
import { asksUser, nudgeOf, nudgeOn } from './nudge';
import { explain, reviewState } from './state';
import { uncoveredOf } from './witness';

// A queued prompt keeps its turn, updated in place: nudgeReview tells a new
// turn from this one by identity. An owed reminder already covers its changes.
export function queuedTurn(): void {
  reviewState.turn.nudged = reviewState.owed !== null;
}

// No starting tree means no nudge this message; the commit gate still holds.
export async function turnTree($: $): Promise<string | null> {
  try {
    const root = await ensureRoot($);
    if (root !== null) return await worktreeTree(gitOf($), root.top);
  } catch {
    return null;
  }
  return null;
}

// A slash command may never reach the agent, so the reminder waits for the
// next message; typing the review skill is the review itself.
export function freshTurn(
  tree: string | null,
  command: string | undefined,
): { owed: { since: string } | null; waits: boolean; reviews: boolean } {
  const owed = reviewState.owed;
  const reviews = command === 'review-cycle:review';
  const waits = owed !== null && command !== undefined && !reviews;
  reviewState.turn = { tree, nudged: waits || reviews, prWindow: false };
  return { owed, waits, reviews };
}

// A refused or failed prompt leaves it owed, as does one a newer reminder replaced.
export function settleOwed(owed: { since: string }, accepted: boolean): void {
  if (accepted && reviewState.owed === owed) reviewState.owed = null;
}

// What changed between two trees that no reviewer has seen, or null when
// nothing did. Throws when git cannot say, so a failure never reads as clean.
async function unreviewedSince(
  $: $,
  top: string,
  since: string,
  tree: string,
): Promise<Coverage | null> {
  const paths = await reviewablePaths(gitOf($), top, since, tree);
  if (paths === null) throw new Error('git could not list what changed');
  const c = await coverageOf(
    gitOf($),
    top,
    await reviewBase(gitOf($), top),
    tree,
    reviewState.reviews,
  );
  if (c === null) throw new Error('git could not compare the tree with the reviewed ones');
  const touched = new Set(paths);
  const rows = c.rows.filter((row) => touched.has(row.path));
  return uncoveredOf(rows).length === 0 ? null : { ...c, rows };
}

// Built when the prompt is sent, so a review, an edit or the nudge turned off
// since the turn ended counts. When git cannot check, the reminder says so.
export async function reminderFor(
  $: $,
  since: string,
  tree: string | null,
): Promise<string | null> {
  if (!(await nudgeWanted($))) return null;
  try {
    const root = baseState.root;
    if (!root || tree === null) throw new Error('the working tree could not be read');
    const c = await unreviewedSince($, root.top, since, tree);
    if (c === null) return null;
    return `review-cycle: your last turn left changes no reviewer has seen (${explain(c)}). Invoke /review-cycle:review via the Skill tool before anything else, then carry on with this message. Skip it only if this message says not to review, or answers a question you asked that must come first.`;
  } catch (error) {
    return `review-cycle: could not check whether your last turn's changes were reviewed (${messageOf(error)}). Invoke /review-cycle:review via the Skill tool before anything else, unless this message says not to review.`;
  }
}

// The nudge as the settings set it. A file that cannot be read sets nothing,
// so the others decide: the nudge only prompts a review.
export async function nudgeWanted($: $): Promise<boolean> {
  const set: Partial<Record<'project' | 'local', boolean | null>> = {};
  for (const source of ['project', 'local'] as const) {
    let settings: { pluginConfigs?: unknown } | null;
    try {
      settings = await $.settings.read({ source });
    } catch {
      continue;
    }
    set[source] = nudgeOf(settings?.pluginConfigs);
  }
  return nudgeOn(reviewState.nudge, set.project ?? null, set.local ?? null);
}

// The agent reviews on the user's next prompt rather than asking whether to.
// Once per user message, and not while a review is under way.
export async function nudgeReview($: $, e: Input<HookFor<'turn.complete'>>): Promise<void> {
  const turn = reviewState.turn;
  if (turn.nudged || e.reason !== 'answer' || asksUser(e.answer)) return;
  const root = baseState.root;
  const since = turn.tree;
  if (!root || since === null) return;
  const pending = [...reviewState.legs].filter(([, leg]) => leg.counts && !leg.done);
  if (pending.length > 0) {
    // A leg that ended without a turn.complete would otherwise hold this off for good.
    const agents = await $.agent.list();
    const live = new Set(agents.filter((a) => a.status === 'running').map((a) => a.id));
    for (const [id, leg] of pending) if (!live.has(id)) leg.done = true;
    if (pending.some(([, leg]) => !leg.done)) return;
  }
  // Checked from where the reminder will measure, an older one's tree if owed.
  const owedAtStart = reviewState.owed;
  const from = owedAtStart?.since ?? since;
  try {
    const tree = await worktreeTree(gitOf($), root.top);
    if (tree === since) return;
    if ((await unreviewedSince($, root.top, from, tree)) === null) return;
  } catch {
    // A turn git cannot check still owes a reminder, which the next prompt
    // rebuilds or reports as unchecked.
  }
  if (!(await nudgeWanted($))) return;
  // A prompt that arrived meanwhile started from a tree holding these changes,
  // so the reminder is still owed and the next prompt carries it, unless that
  // prompt reviewed them or settled what was owed when this check began.
  if (reviewState.turn !== turn && (reviewState.turn.nudged || reviewState.owed !== owedAtStart)) {
    return;
  }
  if (reviewState.turn === turn) turn.nudged = true;
  // An older reminder still owed measures from further back, so it stays.
  reviewState.owed ??= { since };
}
