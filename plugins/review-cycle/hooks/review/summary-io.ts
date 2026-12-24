import { ensureRoot, gitOf, STORE_TAG, storeOf, within, type $ } from '../base/engine';
import { currentBranchOf, headOf, messageOf, treeOf, worktreeTree, type Repo } from '../base/git';
import { EMPTY_TREE } from '../base/repo-config';
import { churnLines, readChurn } from './churn';
import { takeCost } from './cost';
import { costLine, cycleOf, isSummary, missingFields, recordCycle, withLines } from './cycles';
import { sendFindings, type Kept } from './findings-io';
import { keepReview } from './keep';
import { churnUnread, endChurn, endCycle, reviewState, settleEndedLegs } from './state';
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
  const given = summaryText(e);
  if (given === '') return { result: 'review-cycle summary: `text` is empty.' };
  if (!isSummary(given)) return { result: `${given}\n\n${NOT_A_SUMMARY}` };
  // Found once, before the cost and the ledger's entries are taken: a move to
  // another worktree clears the ones the cycle it left behind had.
  const found: Found = await within($, ensureRoot($), 'finding the repository').then(
    (root) => ({ root }),
    (error: unknown) => ({ error: messageOf(error) }),
  );
  const lines = await within($, churnFor($, found), "reading the cycle's churn").catch(
    (error: unknown) => unknown(messageOf(error)),
  );
  await within($, settle($), 'listing the agents').catch(() => null);
  const taken = takeCost();
  const cost = costLine(taken.measured);
  const text = withLines(given, { cost, ...lines });
  const read = !lines.churn.startsWith('unknown (');
  const wrote =
    text === given
      ? []
      : [
          read
            ? 'review-cycle wrote the Cost line from the reviewers it saw run, and the Churn and Growth lines from the trees its review rounds were given.'
            : 'review-cycle wrote the Cost line from the reviewers it saw run, and the Churn and Growth lines as unknown: it could not read them from its review rounds.',
        ];
  const missing = missingFields(text, reviewState.held);
  if (missing.length > 0 && !reviewState.summaryWarned) {
    reviewState.summaryWarned = true;
    taken.putBack();
    void keepReview($);
    const ask = `review-cycle did not keep this cycle yet: it needs ${missing.join('; ')}. Pass the summary again with those filled in, or as it is to keep it without.`;
    return { result: [text, ...wrote, ask].join('\n\n') };
  }
  // The warning is spent on this pass, whether or not the cycle is kept.
  reviewState.summaryWarned = false;
  const seen: Seen = { pruneError: null };
  const { note, kept }: Recorded = await within(
    $,
    recordSummary($, found, text, seen, taken).catch((error: unknown) => {
      taken.putBack();
      void keepReview($);
      throw error;
    }),
    'recording the review cycle',
  ).catch((error: unknown) => {
    const first =
      seen.pruneError === null ? '' : `; removing older cycles failed first: ${seen.pruneError}`;
    return {
      note: `review-cycle may not have kept this cycle for its rollup (${messageOf(error)}${first}).`,
    };
  });
  const sent =
    kept && reviewState.sendsToTm ? await sendFindings($, kept, text, taken.recorded) : null;
  return { result: [text, ...wrote, note, sent].filter((l) => l !== null).join('\n\n') };
}

// The repository the summary is for, or why it could not be found.
type Found = { root: Repo | null; error?: never } | { root?: never; error: string };

// `kept` once the cycle is in the store.
type Recorded = { note: string | null; kept?: Kept };

async function settle($: $): Promise<void> {
  settleEndedLegs(await $.agent.list());
}

const NOT_A_SUMMARY =
  'review-cycle did not keep this cycle for its rollup: the block has no `Iterations:` line.';

const unknown = (why: string) => ({ churn: `unknown (${why})`, growth: `unknown (${why})` });

// The cycle's churn and growth from its rounds' trees to the working tree, or
// why they could not be read.
async function churnFor(
  $: $,
  { root, error: lost }: Found,
): Promise<{ churn: string; growth: string }> {
  const unread = churnUnread();
  if (unread !== null) return unknown(unread);
  if (lost !== undefined) return unknown(lost);
  try {
    if (!root) return unknown('not in a git repository');
    const now = await worktreeTree(gitOf($), root.top);
    return churnLines(await readChurn(gitOf($), root.top, reviewState.roundTrees, now));
  } catch (error) {
    return unknown(messageOf(error));
  }
}

// Orders this session's cycles as `roundsAt` orders its rounds.
let cyclesAt = 0;

// What a recording that never answers had met, null once its own error says it.
type Seen = { pruneError: string | null };

async function recordSummary(
  $: $,
  { root, error }: Found,
  text: string,
  seen: Seen,
  { measured, putBack }: ReturnType<typeof takeCost>,
): Promise<Recorded> {
  if (error !== undefined) throw new Error(error);
  if (!root) {
    putBack();
    return {
      note: 'review-cycle did not keep this cycle for its rollup: not in a git repository.',
    };
  }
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
  const branch = await currentBranchOf(gitOf($), root.top).catch(() => null);
  const cycle = {
    ...cycleOf(text, new Date(now).toISOString().slice(0, 10), head),
    tree,
    ...(branch === null ? {} : { branch }),
  };
  const recorded = await recordCycle(
    storeOf($),
    root.common,
    { ...cycle, ...(measured && { measured }) },
    at,
    STORE_TAG,
    (error) => {
      seen.pruneError = messageOf(error);
    },
  ).catch((error: unknown) => {
    seen.pruneError = null;
    throw error;
  });
  endCycle();
  endChurn();
  void keepReview($);
  return {
    note:
      recorded === null
        ? null
        : `review-cycle kept this cycle but could not remove older ones (${messageOf(recorded.pruneError)}); a later cycle removes them.`,
    kept: {
      top: root.top,
      id: `review-cycle-${at}-${STORE_TAG}`,
      at: new Date(at).toISOString(),
      commit,
    },
  };
}
