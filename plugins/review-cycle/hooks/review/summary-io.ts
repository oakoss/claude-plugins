import { ensureRoot, gitOf, STORE_TAG, storeOf, within, type $ } from '../base/engine';
import { headOf, messageOf, treeOf } from '../base/git';
import { EMPTY_TREE } from '../base/repo-config';
import { cycleOf, isSummary, measuredOf, recordCycle } from './cycles';
import { keepReview } from './keep';
import { endCycle, reviewState } from './state';
import { summaryText } from './summary';

export async function registerSummary($: $): Promise<void> {
  try {
    await $.tool.register({
      name: 'summary',
      description:
        "Shows a review cycle's summary block in the transcript, folded to its first lines, and answers with it. Pass the whole block as `text`.",
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string', description: 'The summary block, as written.' } },
        required: ['text'],
      },
    });
  } catch {
    // Without it, the skill prints the block in its reply.
  }
}

// Answers with the block, and keeps what it says for the status tool's rollup;
// when it kept nothing, the reason follows the block. What it could not read
// shows in the rollup's `incomplete`.
export async function onSummary($: $, e: unknown): Promise<{ result: string }> {
  const text = summaryText(e);
  if (text === '') return { result: 'review-cycle summary: `text` is empty.' };
  let note: string | null;
  try {
    note = await within($, recordSummary($, text), 'recording the review cycle');
  } catch (error) {
    note = `review-cycle may not have kept this cycle for its rollup (${messageOf(error)}).`;
  }
  return { result: note === null ? text : `${text}\n\n${note}` };
}

// Orders this session's cycles as `roundsAt` orders its rounds.
let cyclesAt = 0;

async function recordSummary($: $, text: string): Promise<string | null> {
  if (!isSummary(text)) {
    return 'review-cycle did not keep this cycle for its rollup: the block has no `Iterations:` line.';
  }
  const root = await ensureRoot($);
  if (!root) return 'review-cycle did not keep this cycle for its rollup: not in a git repository.';
  const now = await $.clock.now();
  const at = (cyclesAt = Math.max(now, cyclesAt + 1));
  // HEAD names the commit Phase 10 made, or the one before when it made none;
  // unread, the cycle is kept without one.
  const commit = await headOf(gitOf($), root.top).then(
    (h) => (h === EMPTY_TREE ? null : h),
    () => null,
  );
  const head = commit?.slice(0, 12) ?? null;
  // The tree of that commit, not HEAD's again, so a commit made meanwhile
  // cannot pair one commit with another's tree.
  const tree = commit === null ? null : await treeOf(gitOf($), root.top, commit).catch(() => null);
  const cycle = { ...cycleOf(text, new Date(now).toISOString().slice(0, 10), head), tree };
  // Taken with no await between, so a summary running beside this one cannot
  // count the same legs, and put back if the cycle is not kept.
  const finished = [...reviewState.legs].filter(([, l]) => l.counts && l.done);
  const codex = [...reviewState.codexRead];
  for (const [id] of finished) reviewState.legs.delete(id);
  reviewState.codexRead.clear();
  const measured = measuredOf(
    finished.map(([, l]) => l.spend ?? null),
    codex.map(([, n]) => n),
  );
  try {
    await recordCycle(storeOf($), root.common, { ...cycle, ...measured }, at, STORE_TAG);
  } catch (error) {
    for (const [id, leg] of finished) reviewState.legs.set(id, leg);
    for (const [path, n] of codex) reviewState.codexRead.set(path, n);
    throw error;
  }
  endCycle();
  void keepReview($);
  return null;
}
