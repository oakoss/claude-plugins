// Counts what review missed on merged pull requests, from GitHub's record of
// them. Pure: escapes.mjs fetches, this counts, and tests/escapes.spec.ts pins
// the counts against a recorded response.

// A cancelled run is a duplicate concurrency stopped, not a failure.
const FAILED = new Set(['FAILURE', 'TIMED_OUT', 'ERROR', 'STARTUP_FAILURE']);
// A review that opens so found nothing (Pullfrog's convention: of 160 such
// reviews, one, #400, had a minor note below); any other review with a body has notes.
const CLEAN = /^>[^\S\n]*✅[^\S\n]+No new issues found\./;
const REVIEWER_CHECK = /^pullfrog/i;
// Pullfrog's severities (https://pullfrog.com/docs/pr-reviews#severity): P0 and P1
// block its approval; P2 is a bullet in a review's Non-blocking list.
// Before badges (#447), a blocking review opened [!IMPORTANT] or [!CAUTION].
const IMPORTANT = /^\[!(IMPORTANT|CAUTION)\]/;
const BLOCKING_BADGE = /alt="P[01]"/g;
// GraphQL drops an app's `[bot]` suffix from its login; its type still says Bot.
const isBot = (author) => author?.__typename === 'Bot';
const isRelease = (pr) => /version-packages|^renovate\/|^dependabot\//.test(pr.headRefName);

// A picture badge as its alt text, as pr-watch's github.ts reads one.
const unbadged = (body) =>
  (body ?? '')
    .replaceAll(/<a href="[^"\n]*">(?=<picture>)|(?<=<\/picture>)<\/a>/g, '')
    .replaceAll(/<picture>[\s\S]*?<\/picture>/g, (p) => /\salt="([^"]*)"/.exec(p)?.[1] ?? '');

// A review's first line of text, its quote marker and comments off.
export function openingOf(body) {
  const line = unbadged(body)
    .replaceAll(/<!--[\s\S]*?(?:-->|$)/g, '')
    .split('\n')
    .map((l) => l.replace(/^>\s*/, '').trim())
    .find((l) => l !== '');
  return line ?? '';
}

// The non-blocking findings a review lists: bullets under a findings heading.
export function findingsOf(body) {
  return (body ?? '')
    .split(/^#{2,4} /m)
    .slice(1)
    .filter((section) => /^(Non-blocking|Issues?|Findings?)\b/i.test(section))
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
  const inline = (pr.reviewThreads?.nodes ?? []).flatMap((t) => t.comments.nodes);
  // A reply on a review's inline thread answers it as much as a top-level one.
  const replies = [...pr.comments.nodes, ...inline].filter((c) => !isBot(c.author));
  const notes = pr.reviews.nodes
    .filter((r) => isBot(r.author) && openingOf(r.body) !== '' && !CLEAN.test(unbadged(r.body)))
    .map((r) => {
      const at = Date.parse(r.submittedAt);
      const commitAfter = commits.some((c) => between(Date.parse(c.committedDate), at));
      const replyAfter = replies.some((c) => between(Date.parse(c.createdAt), at));
      const afterMerge = replies.some((c) => Date.parse(c.createdAt) > Math.max(at, merged));
      const own = inline.filter((c) => isBot(c.author) && c.pullRequestReview?.id === r.id);
      // A blocking review badges each P0 or P1 finding, in its body or its inline
      // comments; one with no badge counts once.
      const badges = [r.body, ...own.map((c) => c.body)]
        .map((b) => (b ?? '').match(BLOCKING_BADGE)?.length ?? 0)
        .reduce((n, k) => n + k, 0);
      const blocking = IMPORTANT.test(openingOf(r.body)) ? Math.max(1, badges) : 0;
      // A note with no bullets gives its findings inline, or as prose, which counts once.
      const listed = findingsOf(r.body).length;
      return {
        opening: openingOf(r.body),
        blocking,
        findings: listed || (blocking ? 0 : Math.max(1, own.length)),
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
    // A re-review repeats a blocking finding still open, so the most any one review
    // reports; a new one raised after a fix is missed.
    blocking: Math.max(0, ...notes.map((n) => n.blocking)),
    human,
    revert: /^revert/i.test(pr.title),
  };
}

// The rates across `prs`, release pull requests left out.
export function ratesOf(prs) {
  const all = prs.map((pr) => escapesOf(pr));
  const work = all.filter((r) => !r.release);
  const notes = work.flatMap((r) => r.notes);
  const count = (f) => work.filter((r) => f(r)).length;
  const sum = (key, f = () => true) => notes.filter((n) => f(n)).reduce((t, n) => t + n[key], 0);
  const findings = sum('findings');
  const answered = sum('findings', (n) => n.answered);
  const blocking = work.reduce((t, r) => t + r.blocking, 0);
  return {
    pulls: work.length,
    left: all.length - work.length,
    later: count((r) => r.later > 0),
    noted: count((r) => r.notes.length > 0),
    blocking,
    findings,
    answered,
    answeredLater: sum('findings', (n) => n.answeredLater),
    // What got past review: every blocking finding, and a non-blocking one merged unanswered.
    escapes: blocking + findings - answered,
    failing: count((r) => r.failing.length > 0),
    human: count((r) => r.human > 0),
    reverts: count((r) => r.revert),
    rows: all,
  };
}
