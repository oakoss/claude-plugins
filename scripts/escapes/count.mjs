// Counts what review missed on merged pull requests, from GitHub's record of
// them. Pure: escapes.mjs fetches, this counts, and tests/escapes.spec.ts pins
// the counts against a recorded response.

// A cancelled run is a duplicate concurrency stopped, not a failure.
const FAILED = new Set(['FAILURE', 'TIMED_OUT', 'ERROR', 'STARTUP_FAILURE']);
// A review that opens so found nothing (Pullfrog's convention, measured on 49
// of its reviews); any other review with a body has notes.
const CLEAN = /^>\s*✅\s+No new issues found/;
const REVIEWER_CHECK = /^pullfrog/i;
// GraphQL drops an app's `[bot]` suffix from its login; its type still says Bot.
const isBot = (author) => author?.__typename === 'Bot';
const isRelease = (pr) => /version-packages|^renovate\/|^dependabot\//.test(pr.headRefName);

// A review's first line of text, its quote marker and comments off.
export function openingOf(body) {
  const line = (body ?? '')
    .replaceAll(/<!--[\s\S]*?(?:-->|$)/g, '')
    .split('\n')
    .map((l) => l.replace(/^>\s*/, '').trim())
    .find((l) => l !== '');
  return line ?? '';
}

// The findings a review lists: bullets under a findings heading.
export function findingsOf(body) {
  return (body ?? '')
    .split(/^#{2,4} /m)
    .slice(1)
    .filter((section) => /^(Blocking|Non-blocking|Important|Issues?|Findings?)\b/i.test(section))
    .flatMap((section) => section.match(/^- \*\*[^*]+\*\*/gm) ?? [])
    .map((b) => b.slice(4, -2));
}

// One merged pull request's escapes.
export function escapesOf(pr) {
  const opened = Date.parse(pr.createdAt);
  const commits = pr.commits.nodes.map((n) => n.commit);
  // A rebase dates the whole branch after opening; that is no fix push.
  const after = commits.filter((c) => Date.parse(c.committedDate) > opened);
  const later = after.length === commits.length ? [] : after;
  const failing = [];
  for (const c of commits) {
    const runs = c.statusCheckRollup?.contexts.nodes ?? [];
    const passed = new Set(
      runs.filter((x) => (x.conclusion ?? x.state) === 'SUCCESS').map((x) => x.name ?? x.context),
    );
    for (const x of runs) {
      const name = x.name ?? x.context;
      // A reviewer's own check mirrors its review, which the notes count.
      if (REVIEWER_CHECK.test(name)) continue;
      if (FAILED.has(x.conclusion ?? x.state) && !passed.has(name)) failing.push(name);
    }
  }
  // An answer counts only before the merge, so a past pull request's count stays
  // what it was when it shipped; one given later is told apart.
  const merged = Date.parse(pr.mergedAt);
  const between = (t, from) => t > from && t <= merged;
  // A reply on a review's inline thread answers it as much as a top-level one.
  const replies = [
    ...pr.comments.nodes,
    ...(pr.reviewThreads?.nodes ?? []).flatMap((t) => t.comments.nodes),
  ].filter((c) => !isBot(c.author));
  const notes = pr.reviews.nodes
    .filter((r) => isBot(r.author) && openingOf(r.body) !== '' && !CLEAN.test(r.body ?? ''))
    .map((r) => {
      const at = Date.parse(r.submittedAt);
      const commitAfter = commits.some((c) => between(Date.parse(c.committedDate), at));
      const replyAfter = replies.some((c) => between(Date.parse(c.createdAt), at));
      const afterMerge = replies.some((c) => Date.parse(c.createdAt) > Math.max(at, merged));
      // A review with notes but no bullets states its finding as prose (#461's
      // [!IMPORTANT]), which counts once.
      return {
        opening: openingOf(r.body),
        findings: Math.max(1, findingsOf(r.body).length),
        answered: commitAfter || replyAfter,
        answeredLater: !(commitAfter || replyAfter) && afterMerge,
      };
    });
  const human = pr.reviews.nodes.filter(
    (r) => !isBot(r.author) && r.author?.login !== pr.author?.login,
  ).length;
  return {
    number: pr.number,
    title: pr.title,
    release: isRelease(pr),
    later: later.length,
    failing: [...new Set(failing)],
    notes,
    human,
    revert: /^revert/i.test(pr.title),
  };
}

// The rates across `prs`, release pull requests left out.
export function ratesOf(prs) {
  const all = prs.map((pr) => escapesOf(pr));
  const work = all.filter((r) => !r.release);
  const findings = work.flatMap((r) => r.notes);
  const count = (f) => work.filter((r) => f(r)).length;
  return {
    pulls: work.length,
    left: all.length - work.length,
    later: count((r) => r.later > 0),
    noted: count((r) => r.notes.length > 0),
    findings: findings.reduce((n, f) => n + f.findings, 0),
    answered: findings.filter((f) => f.answered).reduce((n, f) => n + f.findings, 0),
    answeredLater: findings.filter((f) => f.answeredLater).reduce((n, f) => n + f.findings, 0),
    failing: count((r) => r.failing.length > 0),
    human: count((r) => r.human > 0),
    reverts: count((r) => r.revert),
    rows: all,
  };
}
