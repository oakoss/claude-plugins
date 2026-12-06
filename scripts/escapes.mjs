#!/usr/bin/env node
// What review missed on this repository's merged pull requests: fix commits
// pushed after a pull request opened, bot reviews with notes and whether each
// was answered, and CI checks that failed with no passing run. Read-only; it
// reads GitHub through gh as you.
//
//   node scripts/escapes.mjs                  the last 30 merged pull requests, by merge time
//   node scripts/escapes.mjs --count 50       the last 50
//   node scripts/escapes.mjs --until 473      the last 30 up to #473
//   node scripts/escapes.mjs --save f.json    also keep the response read
//   node scripts/escapes.mjs --from f.json    count a kept response instead
//   node scripts/escapes.mjs --json           the counts as JSON
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { ratesOf } from './escapes/count.mjs';

const QUERY = `query($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: MERGED, last: 50, before: $cursor, orderBy: {field: CREATED_AT, direction: ASC}) {
      pageInfo { hasPreviousPage startCursor }
      nodes {
        number title createdAt mergedAt headRefName author { __typename login }
        commits(first: 100) { nodes { commit { oid committedDate
          statusCheckRollup { contexts(first: 50) { nodes {
            ... on CheckRun { name conclusion }
            ... on StatusContext { context state }
          } } } } } }
        reviews(first: 50) { nodes { id author { __typename login } state submittedAt body } }
        comments(first: 50) { nodes { author { __typename login } createdAt } }
        reviewThreads(first: 50) { nodes { comments(first: 50) { nodes {
          author { __typename login } createdAt body pullRequestReview { id }
        } } } }
      }
    }
  }
}`;

function fetchPulls(count, until) {
  const [owner, name] = execFileSync(
    'gh',
    ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'],
    {
      encoding: 'utf8',
    },
  )
    .trim()
    .split('/');
  const found = [];
  let cursor = null;
  for (;;) {
    const args = [
      'api',
      'graphql',
      '-f',
      `query=${QUERY}`,
      '-F',
      `owner=${owner}`,
      '-F',
      `name=${name}`,
    ];
    if (cursor) args.push('-F', `cursor=${cursor}`);
    const page = JSON.parse(
      execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }),
    ).data.repository.pullRequests;
    found.unshift(...page.nodes);
    const kept = found.filter((pr) => until === undefined || pr.number <= until);
    // Pages run by creation, so one more page catches a pull request opened
    // long before it merged; the last by merge time are then taken.
    if (kept.length >= count + 50 || !page.pageInfo.hasPreviousPage) {
      return kept.toSorted((a, b) => Date.parse(a.mergedAt) - Date.parse(b.mergedAt)).slice(-count);
    }
    cursor = page.pageInfo.startCursor;
  }
}

function positive(value, what) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) {
    console.error(`escapes: ${what} takes a whole number above 0, not ${JSON.stringify(value)}`);
    process.exit(2);
  }
  return n;
}

const { values } = parseArgs({
  options: {
    count: { type: 'string', default: '30' },
    until: { type: 'string' },
    save: { type: 'string' },
    from: { type: 'string' },
    json: { type: 'boolean', default: false },
  },
});
const pulls = values.from
  ? JSON.parse(readFileSync(values.from, 'utf8'))
  : fetchPulls(
      positive(values.count, '--count'),
      values.until === undefined ? undefined : positive(values.until, '--until'),
    );
if (values.save) writeFileSync(values.save, `${JSON.stringify(pulls, null, 1)}\n`);
const r = ratesOf(pulls);
if (values.json) {
  console.log(JSON.stringify(r, null, 2));
} else {
  const of = (n) => `${n}/${r.pulls}`;
  console.log(`merged pull requests: ${r.pulls} (${r.left} release or bot left out)`);
  console.log(`escapes:                           ${r.escapes} (blocking, or merged unanswered)`);
  console.log(`a fix commit pushed after opening: ${of(r.later)}`);
  console.log(
    `a bot review with notes:           ${of(r.noted)} (${r.blocking} blocking; ${r.findings} non-blocking, ${r.answered} answered before merge, ${r.answeredLater} after)`,
  );
  console.log(`a CI check that failed:            ${of(r.failing)}`);
  console.log(`a human review:                    ${of(r.human)}`);
  console.log(`reverts:                           ${r.reverts}`);
  for (const row of r.rows.filter(
    (x) => !x.release && (x.later > 0 || x.notes.length > 0 || x.failing.length > 0),
  )) {
    console.log(`\n#${row.number} ${row.title}`);
    if (row.later) console.log(`  ${row.later} commit(s) after opening`);
    for (const n of row.notes) {
      console.log(
        `  notes (${n.blocking ? `${n.blocking} blocking, ` : ''}${n.findings}, ${n.answered ? 'answered' : n.answeredLater ? 'answered after merge' : 'UNANSWERED'}): ${n.opening}`,
      );
    }
    if (row.failing.length > 0) console.log(`  failed: ${row.failing.join(', ')}`);
  }
}
