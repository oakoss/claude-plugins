import { run, within, type $ } from '../base/engine';
import { firstLine, messageOf } from '../base/git';
import { findingsOf, issueOf, recordOf, type Review } from './findings';
import type { NewEntry } from './ledger/ledger';

// How long the user waits on tm for the summary; an import takes about 50 ms
// (measured on tm 0.7.0).
const TM_WAIT_MS = 2500;

// A review as it was kept, and the repository it was kept for.
export type Kept = Omit<Review, 'issue'> & { top: string };

// Sends a kept review's findings to tm, and answers with the line to show, or
// null when there is nothing to say: the repository has no tm, or the review
// no findings. Never throws, since a review stands whatever tm does.
export async function sendFindings(
  $: $,
  { top, ...kept }: Kept,
  text: string,
  recorded: readonly NewEntry[],
): Promise<string | null> {
  try {
    const mapped = $.fs.exists(`${top}/.config/tm.toml`);
    if (!(await within($, mapped, 'looking for .config/tm.toml'))) return null;
    const { found, unread } = findingsOf(text, recorded);
    const left =
      unread === 0
        ? ''
        : ` ${unread} left out: not written as \`path:line — finding (source)\`, or with a path or length tm refuses.`;
    if (found.length === 0)
      return left === '' ? null : `review-cycle sent no findings to tm.${left}`;
    // tm names the writer from its environment, and a hook's lacks what Claude's
    // own commands carry: without it, tm's log has the user write the review.
    const session = await within($, $.session.id(), 'reading the session').catch(() => null);
    const importing = async (issue: string | null) => {
      const r = await run($, ['tm', 'import', '--findings', '-'], {
        cwd: top,
        ...(session !== null && { env: { CLAUDE_CODE_SESSION_ID: session } }),
        stdin: recordOf({ ...kept, issue }, found),
        timeoutMs: TM_WAIT_MS,
      });
      return r.exitCode === 0 ? null : firstLine(r.stderr) || `tm exited ${r.exitCode}`;
    };
    const issue = issueOf(text);
    let on = issue === null ? '' : ` on ${issue}`;
    let failed = await importing(issue);
    // An Issue tm does not know refuses the whole file. Any other failure may
    // pass, and tm would then hold the findings on no Issue for good.
    if (failed?.includes(`no Issue is ${issue}`)) {
      on = `, on no Issue (${failed})`;
      failed = await importing(null);
    }
    if (failed !== null) return `review-cycle sent no findings to tm: ${failed}`;
    const count = `${found.length} ${found.length === 1 ? 'finding' : 'findings'}`;
    return `review-cycle sent ${count} to tm${on}.${left}`;
  } catch (error) {
    // One that ran out of time may have written them first.
    return `review-cycle may not have sent its findings to tm: ${messageOf(error)}`;
  }
}
