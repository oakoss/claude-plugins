// A fake GitHub for the gh oracle, served on a unix socket that gh reaches
// through its http_unix_socket setting. It answers each GraphQL query with
// exactly the fields it selects, since gh refuses a reply holding any other,
// and appends every request to a log as one JSON line.
import { appendFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';

const [socket, log] = process.argv.slice(2);
rmSync(socket, { force: true });

const pullRequest = (n) => {
  const pr = {
    __typename: 'PullRequest',
    id: `PR_${n}`,
    number: n,
    title: 't',
    body: '',
    state: 'OPEN',
    isDraft: false,
    closed: false,
    merged: false,
    url: `https://github.com/o/r/pull/${n}`,
    headRefName: 'feat',
    headRefOid: 'a'.repeat(40),
    baseRefName: 'main',
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    reviewDecision: 'APPROVED',
    isCrossRepository: false,
    viewerCanMergeAsAdmin: true,
    author: { login: 'me' },
    autoMergeRequest: null,
    isInMergeQueue: false,
    isMergeQueueEnabled: false,
    headRepositoryOwner: { id: 'U_1', login: 'o' },
    headRepository: { id: 'R_1', name: 'r' },
  };
  pr.baseRepository = repository(pr);
  return pr;
};
const repository = (pr) => ({
  __typename: 'Repository',
  id: 'R_1',
  name: 'r',
  owner: { login: 'o' },
  nameWithOwner: 'o/r',
  defaultBranchRef: { name: 'main' },
  pullRequest: pr,
  mergeCommitAllowed: true,
  squashMergeAllowed: true,
  rebaseMergeAllowed: true,
  viewerPermission: 'ADMIN',
  viewerDefaultMergeMethod: 'SQUASH',
  isFork: false,
  hasIssuesEnabled: true,
  isPrivate: false,
  pullRequests: { nodes: [pr], totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null } },
});

function tokens(q) {
  return (
    q.match(
      /"""[\s\S]*?"""|"(?:\\.|[^"\\])*"|\.\.\.|\$?[A-Za-z_]\w*|-?\d+(?:\.\d+)?|[{}():,!=@[\]]/g,
    ) ?? []
  );
}

// The operation's kind and selection tree: fragments are inlined, arguments skipped.
function parse(q) {
  const t = tokens(q);
  let i = 0;
  const kind = t[0] === 'mutation' ? 'mutation' : 'query';
  const skip = () => {
    let depth = 0;
    do {
      if (t[i] === '(') depth++;
      else if (t[i] === ')') depth--;
      i++;
    } while (depth > 0 && i < t.length);
  };
  const directives = () => {
    while (t[i] === '@') {
      i += 2;
      if (t[i] === '(') skip();
    }
  };
  const set = () => {
    const out = [];
    i++;
    while (i < t.length && t[i] !== '}') {
      if (t[i] === '...') {
        i++;
        if (t[i] === 'on') i += 2;
        directives();
        if (t[i] === '{') out.push(...set());
        continue;
      }
      const alias = t[i++];
      let name = alias;
      if (t[i] === ':') {
        i++;
        name = t[i++];
      }
      if (t[i] === '(') skip();
      directives();
      out.push({ alias, name, sub: t[i] === '{' ? set() : null });
      if (t[i] === ',') i++;
    }
    i++;
    return out;
  };
  while (i < t.length && t[i] !== '{') {
    if (t[i] === '(') skip();
    else i++;
  }
  return { kind, set: set() };
}

function resolve(value, set) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map((v) => resolve(v, set));
  if (!set || typeof value !== 'object') return value;
  return Object.fromEntries(
    set.map((f) => [
      f.alias,
      f.name === '__typename'
        ? (value.__typename ?? 'Object')
        : resolve(value[f.name] ?? null, f.sub),
    ]),
  );
}

createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    let payload = {};
    try {
      payload = JSON.parse(body || '{}');
    } catch {
      // A body that is not JSON is logged as {}.
    }
    const graph = req.url.startsWith('/graphql');
    const op = graph ? parse(payload.query ?? '') : null;
    appendFileSync(
      log,
      `${JSON.stringify({ method: req.method, path: req.url, payload, mutation: op?.kind === 'mutation' })}\n`,
    );
    res.setHeader('content-type', 'application/json');
    if (graph) {
      const n = Number(payload.variables?.pr_number ?? payload.variables?.number ?? 1);
      const pr = pullRequest(n);
      const root =
        op.kind === 'mutation'
          ? new Proxy(
              {},
              {
                get: () => ({
                  pullRequest: pr,
                  clientMutationId: null,
                  pullRequestReview: { id: 'RV_1', url: '' },
                  commentEdge: { node: { url: '' } },
                }),
              },
            )
          : {
              repository: repository(pr),
              viewer: { login: 'me' },
              node: pr,
              __type: { fields: [] },
            };
      res.end(JSON.stringify({ data: resolve(root, op.set) }));
      return;
    }
    const n = Number(/\/(?:pulls|issues)\/(\d+)/.exec(req.url)?.[1] ?? 1);
    res.end(
      JSON.stringify({
        id: 1,
        number: n,
        login: 'me',
        name: 'r',
        full_name: 'o/r',
        default_branch: 'main',
        merged: true,
        sha: 'a'.repeat(40),
        html_url: `https://github.com/o/r/pull/${n}`,
        tag_name: payload.tag_name ?? 'v1',
        upload_url: 'https://uploads.github.com/x{?name,label}',
      }),
    );
  });
}).listen(socket);
