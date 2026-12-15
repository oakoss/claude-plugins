// What a GitHub write is on the stop-before ladder, read from a `gh api` call
// or a GitHub MCP tool call. Pure: no `$`, no I/O.

import type { Word } from './shell/shell';

// Where a gh write runs: `elsewhere` when something outside its words picks
// the repository, `beside` when another step in the command may.
export type GhContext = 'fixed' | 'elsewhere' | 'beside';

// `asks` says why the push asks whatever the setting; a `force` one needs a
// request for a bare force, since the API has no lease. `toDefault`: no branch
// named, so it lands on the default one; `unknown`: where it goes is decided at
// run time; `branch`: the branch a forced update or delete names; `deletes`:
// the tag is deleted, which no request covers; `remedy`: what to do instead,
// where writing the target out would not help.
export type Asking = {
  asks: string;
  force: boolean;
  tag?: string;
  // The tag's repository as `owner/name`; null for the current one.
  tagRepo?: string | null;
  deletes?: true;
  toDefault?: true;
  unknown?: true;
  branch?: { name: string; repo: string | null; deletes: boolean };
  remedy?: string;
};
export const asking = (
  asks: string,
  force: boolean,
  also: Omit<Asking, 'asks' | 'force'> = {},
): Asking => ({ asks, force, ...also });

// `head` is a pull request's own branch, looked up by `gh pr view <head>`.
export type PushRef =
  | { branch: string; repo: string | null; force?: never }
  | { head: readonly string[]; force?: never }
  | Asking;

export type PrAction = 'ready' | 'revert';

// `selector` is the number, branch or URL the merge names, when it names one.
export type Unlookable = { cannot: Exclude<GhContext, 'fixed'> | 'unnamed'; selector?: string };

export type GhAction =
  // `head`: the literal `--head` branch of a `gh pr create` in this repository.
  // `does`: what the action does, when it is not opening a pull request from a branch.
  | { kind: 'pr'; head?: string; does?: PrAction }
  // `auto` waits for what GitHub requires to merge: `gh pr merge --auto`.
  | { kind: 'merge'; admin: boolean; auto: boolean; lookup: readonly string[] | Unlookable }
  // `lookup`, on an approve or a comment: the pull request it names, as a
  // merge's, when its words name one.
  | { kind: 'approve'; lookup?: readonly string[] | Unlookable }
  // `thread`: a reply to a review thread, which review-cycle's reply tool posts
  // instead, or a resolve, which it does only under one setting. It cannot
  // unresolve.
  // `moderates`: it dismisses, deletes, hides or reopens what someone wrote.
  | {
      kind: 'comment';
      thread?: 'reply' | 'resolve';
      moderates?: true;
      lookup?: readonly string[] | Unlookable;
    }
  // `tag`: the release a `gh release` write or a REST call acts on; null when
  // the words cannot show it, or for a package publish, which names none.
  | { kind: 'release'; tag: string | null }
  | { kind: 'push'; ref: PushRef }
  // Content written on GitHub itself, past every review: always refused.
  // `ref`: the branch it commits to, judged as a push with the Review gate off.
  | { kind: 'unreviewed'; why: string; ref: PushRef }
  // github/gh-stack: `push`, `sync` and `submit` push every active branch of
  // the stack with a per-branch lease; `submit` and `link` also open pull
  // requests; `merge` merges every unmerged layer of stack `target`, or pull
  // request `target` and every unmerged one below it. `where` is the
  // `--remote` it names, or why the gate cannot tell where it pushes.
  // `branches` are the branch arguments `link` pushes plainly.
  | {
      kind: 'stack';
      step: 'push' | 'sync' | 'submit' | 'link';
      where: { remote: string | null } | { unread: string };
      branches?: string[];
    }
  | { kind: 'stack-merge'; target: number | Unlookable }
  | { kind: 'unread'; why: string; remedy?: string };

// `gh api`'s options that take a value (gh 2.102.0's `gh api --help`), and
// the short ones among them, which take the rest of a cluster (`-XPOST`).
const API_VALUE = new Set([
  '-F',
  '--field',
  '-f',
  '--raw-field',
  '-H',
  '--header',
  '-q',
  '--jq',
  '-X',
  '--method',
  '-p',
  '--preview',
  '-t',
  '--template',
  '--cache',
  '--hostname',
  '--input',
]);
const API_SHORT_VALUE = 'FfHqXpt';
const FIELD = new Set(['-F', '--field', '-f', '--raw-field']);

// A field's value, or null when it is built at run time or read from a file
// (`-F body=@notes.md`).
type Fields = Map<string, string | null>;

type ApiCall = {
  // The method `-X` names, upper-cased; `?` when it is built at run time.
  method: string | null;
  endpoint: Word | null;
  // A word built at run time that may be options (`"$ARGS"`, `$X`), not a
  // value or an endpoint with a written-out start.
  opaque: boolean;
  fields: Fields;
  // A field whose name is built at run time, so any field may hide in it.
  unnamed: boolean;
  input: boolean;
  hostname: boolean;
};

// The option a word is and its value, when it takes one: `-X POST`, `-XPOST`,
// `-X=POST`, `--method=POST`, `-iXPOST`.
function optionAt(words: Word[], i: number): { name: string; value: Word | null; next: number } {
  const w = words[i]!;
  const t = w.text;
  const long = /^(--[^=]+)=([\s\S]*)$/.exec(t);
  if (long?.[1] !== undefined) {
    return { name: long[1], value: { ...w, text: long[2] ?? '' }, next: i + 1 };
  }
  if (t.startsWith('--')) {
    return API_VALUE.has(t)
      ? { name: t, value: words[i + 1] ?? null, next: i + 2 }
      : { name: t, value: null, next: i + 1 };
  }
  for (let at = 1; at < t.length; at++) {
    const letter = t.charAt(at);
    if (!API_SHORT_VALUE.includes(letter)) continue;
    const rest = t.slice(at + 1).replace(/^=/, '');
    return rest === ''
      ? { name: `-${letter}`, value: words[i + 1] ?? null, next: i + 2 }
      : { name: `-${letter}`, value: { ...w, text: rest }, next: i + 1 };
  }
  return { name: t, value: null, next: i + 1 };
}

// The words after `gh api`.
function readApi(words: Word[]): ApiCall {
  const call: ApiCall = {
    method: null,
    endpoint: null,
    opaque: false,
    fields: new Map(),
    unnamed: false,
    input: false,
    hostname: false,
  };
  let i = 0;
  while (i < words.length) {
    const w = words[i]!;
    // A written-out start (`repos/…/$PR`) makes the word the endpoint.
    if (w.dynamic && /^[$`]/.test(w.text)) {
      call.opaque = true;
      i++;
      continue;
    }
    if (!w.text.startsWith('-') || w.text === '-') {
      call.endpoint ??= w;
      i++;
      continue;
    }
    const { name, value, next } = optionAt(words, i);
    i = next;
    if (name === '-X' || name === '--method') {
      call.method = value === null || value.dynamic ? '?' : value.text.toUpperCase();
    } else if (FIELD.has(name) && value !== null) {
      const eq = value.text.indexOf('=');
      const key = eq === -1 ? value.text : value.text.slice(0, eq);
      if (/[$`]/.test(key)) call.unnamed = true;
      const raw = eq === -1 ? '' : value.text.slice(eq + 1);
      // A typed field reads a file (`@f`) or fills in `{branch}` and the like.
      const typed = (name === '-F' || name === '--field') && /^@|\{\w+\}/.test(raw);
      call.fields.set(key, value.dynamic || typed ? null : raw);
    } else if (name === '--input') call.input = true;
    else if (name === '--hostname') call.hostname = true;
  }
  return call;
}

const USER_RUNS = 'Give the user the command to run themselves.';
const GIT_PUSH =
  'Make the change with `git push`, which names the branch, or give the user the command to run themselves.';

// A branch as GitHub's ref APIs take it, or why the push it names asks: `null`
// is a name read at run time, `undefined` none at all.
function branchOf(
  name: string | null | undefined,
  missing: string,
  toDefault?: true,
): string | Asking {
  if (name === null) {
    return asking('the branch it names is built at run time or read from a file', false, {
      unknown: true,
    });
  }
  if (name?.startsWith('refs/tags/')) {
    return asking('it pushes a tag', false, { tag: name.slice('refs/tags/'.length) });
  }
  if (name?.startsWith('refs/') && !name.startsWith('refs/heads/')) {
    return asking(`it writes \`${name}\`, which is no branch`, false, { remedy: USER_RUNS });
  }
  const branch = name?.replace(/^refs\/heads\//, '');
  if (branch !== undefined && branch !== '') return branch;
  return asking(missing, false, toDefault ? { toDefault } : {});
}

function pushRef(
  name: string | null | undefined,
  missing: string,
  repo: string | null,
  where: GhContext,
  toDefault?: true,
): PushRef {
  if (where === 'elsewhere') {
    return asking('where it pushes is picked outside its words', false, { unknown: true });
  }
  const branch = branchOf(name, missing, toDefault);
  if (typeof branch !== 'string')
    return branch.tag === undefined ? branch : { ...branch, tagRepo: repo };
  if (where === 'beside' && repo === null) {
    return asking('another step in the command can change which repository it reaches', false, {
      unknown: true,
    });
  }
  return { branch, repo };
}

// A file committed on GitHub, which no reviewer sees, to the branch `ref` names.
const FILES_WHY = 'it commits files on GitHub directly';
const fileWrite = (ref: PushRef): GhAction => ({ kind: 'unreviewed', why: FILES_WHY, ref });
const UNNAMED_BRANCH = asking('the branch it commits to is not written out', false, {
  unknown: true,
});
// No answer covers it: one document may hold several aliased commits, to any host.
const GRAPHQL_COMMIT = asking(
  'the gate does not read which branch a GraphQL commit writes',
  false,
  {
    unknown: true,
    remedy:
      'Commit the change here and publish it with `git push`, which is the route it can judge.',
  },
);

// What a REST write to `repos/<owner>/<repo>/<path>` is on the ladder.
function restAction(
  method: string,
  path: string,
  repo: string | null,
  call: ApiCall,
  where: GhContext,
): GhAction | null {
  const field = (key: string) => (call.unnamed || call.input ? null : call.fields.get(key));
  const unknown = (key: string) => call.input || call.unnamed || call.fields.get(key) === null;
  const push = (name: string | null | undefined, missing: string, toDefault?: true): GhAction => ({
    kind: 'push',
    ref: pushRef(name, missing, repo, where, toDefault),
  });
  if (path === 'pulls') return method === 'POST' ? { kind: 'pr' } : null;
  if (path === 'releases') return { kind: 'release', tag: field('tag_name') ?? null };
  const byTag = /^releases\/tags\/([^/]+)$/.exec(path)?.[1];
  if (byTag !== undefined) return { kind: 'release', tag: byTag };
  if (path.startsWith('releases/')) return { kind: 'release', tag: null };
  const pull = /^pulls\/([^/]+)\/(.+)$/.exec(path);
  const numbered = (number: string): readonly string[] | Unlookable =>
    where !== 'fixed'
      ? { cannot: where }
      : /^\d+$/.test(number)
        ? [number, ...(repo === null ? [] : ['--repo', repo])]
        : { cannot: 'unnamed' };
  if (pull?.[2] === 'merge') {
    return { kind: 'merge', admin: false, auto: false, lookup: numbered(pull[1] ?? '') };
  }
  if (pull?.[2] === 'update-branch') {
    const number = pull[1] ?? '';
    const unlookable = where === 'elsewhere' || (where === 'beside' && repo === null);
    if (unlookable || !/^\d+$/.test(number)) {
      return {
        kind: 'push',
        ref: asking('the pull request it updates cannot be looked up', false),
      };
    }
    return { kind: 'push', ref: { head: [number, ...(repo === null ? [] : ['--repo', repo])] } };
  }
  if (pull?.[2] === 'reviews' || pull?.[2]?.startsWith('reviews/')) {
    const lookup = numbered(pull[1] ?? '');
    if (method === 'DELETE' || /\/dismissals\/?$/.test(path)) {
      return { kind: 'comment', moderates: true, lookup };
    }
    if (unknown('event')) {
      return {
        kind: 'unread',
        why: 'the review event of this `gh api` call is built at run time or read from a file',
        remedy: 'Write the event out with `-f event=…`.',
      };
    }
    return { kind: field('event')?.toUpperCase() === 'APPROVE' ? 'approve' : 'comment', lookup };
  }
  if (method === 'DELETE' && /^(pulls|issues)\/comments\/[^/]+\/?$/.test(path)) {
    return { kind: 'comment', moderates: true };
  }
  const commented = /^(?:pulls|issues)\/(\d+)\/comments/.exec(path)?.[1];
  const on = commented === undefined ? {} : { lookup: numbered(commented) };
  if (/^pulls\/[^/]+\/comments\/[^/]+\/replies\/?$/.test(path)) {
    return { kind: 'comment', thread: 'reply', ...on };
  }
  // An --input body may hold anything, so only a field written out counts.
  if (/^pulls\/[^/]+\/comments\/?$/.test(path) && call.fields.has('in_reply_to')) {
    return { kind: 'comment', thread: 'reply', ...on };
  }
  if (/^(pulls|issues)\/[^/]+\/comments(\/|$)|^(pulls|issues)\/comments(\/|$)/.test(path)) {
    return { kind: 'comment', ...on };
  }
  // With no branch named, the contents API commits to the default branch.
  if (path.startsWith('contents/')) {
    return fileWrite(
      pushRef(field('branch'), 'it commits to the default branch', repo, where, true),
    );
  }
  if (path === 'merges') return push(field('base'), 'its base branch is not written out');
  if (path === 'merge-upstream') {
    return push(field('branch'), 'the branch it updates is not written out');
  }
  if (/^branches\/.+\/rename$/.test(path)) {
    return { kind: 'push', ref: asking('it renames a branch', false, { remedy: USER_RUNS }) };
  }
  if (path === 'git/refs' && method === 'POST') {
    const ref = field('ref');
    const named = ref === null || ref?.startsWith('refs/') ? ref : undefined;
    return push(named, 'the ref it creates is not written out');
  }
  const ref = /^git\/refs\/(heads|tags)\/(.+)$/.exec(path);
  if (ref) {
    const name = ref[2] ?? '';
    if (ref[1] === 'tags' && method === 'DELETE') {
      const gone = asking(`it deletes the tag \`${name}\``, false, {
        tag: name,
        tagRepo: repo,
        deletes: true,
      });
      return { kind: 'push', ref: gone };
    }
    const force = field('force');
    const forced = force === null || (force !== undefined && force !== 'false');
    if (ref[1] === 'tags' && forced) {
      const moved = asking(`it force-updates the tag \`${name}\``, true, {
        tag: name,
        tagRepo: repo,
      });
      return { kind: 'push', ref: moved };
    }
    if (ref[1] === 'tags') {
      return { kind: 'push', ref: asking('it pushes a tag', false, { tag: name, tagRepo: repo }) };
    }
    // A repository picked outside the words, or changed by another step, has
    // a default branch the gate cannot look up.
    const unsure = where === 'elsewhere' || (where === 'beside' && repo === null);
    const named = (deletes: boolean) =>
      unsure ? { unknown: true as const } : { branch: { name, repo, deletes } };
    if (method === 'DELETE') {
      return { kind: 'push', ref: asking(`it deletes \`${name}\``, false, named(true)) };
    }
    if (forced) {
      return { kind: 'push', ref: asking(`it force-updates \`${name}\``, true, named(false)) };
    }
    return push(name, '');
  }
  return null;
}

// GraphQL mutations that are ladder steps (GitHub's schema, read 2026-10-03);
// GitHub has none that writes a release. A review approves when its event
// says APPROVE.
const BY_ID = {
  kind: 'merge',
  admin: false,
  auto: false,
  lookup: { cannot: 'unnamed' },
} as const satisfies GhAction;
const MUTATIONS: Record<string, GhAction | 'review' | 'ref' | 'update'> = {
  createPullRequest: { kind: 'pr' },
  markPullRequestReadyForReview: { kind: 'pr', does: 'ready' },
  revertPullRequest: { kind: 'pr', does: 'revert' },
  mergePullRequest: BY_ID,
  enablePullRequestAutoMerge: { ...BY_ID, auto: true },
  enqueuePullRequest: BY_ID,
  addPullRequestReview: 'review',
  submitPullRequestReview: 'review',
  updatePullRequestBranch: 'update',
  ...Object.fromEntries(
    [
      'addComment',
      'addPullRequestReviewComment',
      'addPullRequestReviewThread',
      'updateIssueComment',
      'updatePullRequestReview',
      'updatePullRequestReviewComment',
    ].map((name) => [name, { kind: 'comment' } as const]),
  ),
  ...Object.fromEntries(
    [
      'deleteIssueComment',
      'deletePullRequestReview',
      'deletePullRequestReviewComment',
      'dismissPullRequestReview',
      'unresolveReviewThread',
      'minimizeComment',
      'unminimizeComment',
    ].map((name) => [name, { kind: 'comment', moderates: true } as const]),
  ),
  addPullRequestReviewThreadReply: { kind: 'comment', thread: 'reply' },
  resolveReviewThread: { kind: 'comment', thread: 'resolve' },
  createCommitOnBranch: fileWrite(GRAPHQL_COMMIT),
  ...Object.fromEntries(
    ['createLinkedBranch', 'createRef', 'updateRef', 'updateRefs', 'deleteRef', 'mergeBranch'].map(
      (name) => [name, 'ref' as const],
    ),
  ),
};

const unreadEvent: GhAction = {
  kind: 'unread',
  why: 'the review event of this GraphQL mutation is built at run time or read from a file',
  remedy: 'Write the event out.',
};

const approves = (v: string | null | undefined) => v?.toUpperCase() === 'APPROVE';

// A review approves only by its `event` argument, written in the query or
// passed in a variable (`-f event=…`, `-f input[event]=…`).
function reviewOf(query: string, call: ApiCall): GhAction {
  // Every review in the query counts, so one that approves is never read as a
  // comment. `(?<!\$)` skips a variable's definition (`$event: …Event`).
  const args = [...query.matchAll(/(?<!\$)\bevent\s*:\s*(\$?\w+)/g)].map((m) => m[1] ?? '');
  // A variable no field sets takes its default; a declared one with neither
  // sends no event (a pending review), and an undeclared one is unread.
  const values = args.map((arg) => {
    if (!arg.startsWith('$')) return arg;
    const name = arg.slice(1);
    if (call.fields.has(name)) return call.fields.get(name);
    const declared = new RegExp(String.raw`\$${name}\s*:\s*[^,)=$]*(?:=\s*(\w+))?`).exec(query);
    return declared === null ? null : (declared[1] ?? '');
  });
  const keys = [...call.fields.keys()].filter((k) => /(^|\[)event\]?$/.test(k));
  if (values.some((v) => approves(v)) || keys.some((k) => approves(call.fields.get(k)))) {
    return { kind: 'approve' };
  }
  if (values.includes(null)) return unreadEvent;
  // A review given a whole input object (`input: $input`) carries its event in
  // that variable or its `[event]` key, either of which may be read at run time.
  const objects = [...query.matchAll(/\binput\s*:\s*\$(\w+)/g)].map((m) => m[1]);
  const hidden = [...call.fields].some(
    ([k, v]) => v === null && objects.some((o) => k === o || k === `${o}[event]`),
  );
  return hidden ? unreadEvent : { kind: 'comment' };
}

// The query with its strings and comments blanked, so text inside them names
// no operation or mutation.
const bare = (query: string) =>
  query.replaceAll(/"""(?:\\"""|[\s\S])*?"""|"(?:\\.|[^"\\])*"|#[^\n]*/g, ' ');

function graphqlActions(call: ApiCall): GhAction[] {
  const query = call.unnamed || call.input ? null : call.fields.get('query');
  if (query === undefined) return [];
  if (query === null) {
    return [
      {
        kind: 'unread',
        why: 'the GraphQL query of this `gh api` call is built at run time or read from a file',
        remedy: 'Write the query out with `-f query=…`.',
      },
    ];
  }
  const ops = bare(query);
  if (!/(^|[\s}])mutation\b/.test(ops)) return [];
  const found: GhAction[] = [];
  for (const [name, action] of Object.entries(MUTATIONS)) {
    if (!new RegExp(String.raw`\b${name}\s*\(`).test(ops)) continue;
    if (action === 'review') found.push(reviewOf(ops, call));
    else if (action === 'ref') {
      // `force: $f` reads the field that sets `$f`.
      const forced = (value: string | undefined) => {
        const name = /^\$(\w+)$/.exec(value ?? '')?.[1];
        const set = name === undefined ? value : call.fields.get(name);
        return set !== 'false';
      };
      const force =
        [...ops.matchAll(/\bforce\s*:\s*(\$?\w+)/g)].some((m) => forced(m[1])) ||
        [...call.fields].some(([k, v]) => /(^|\[)force\]?$/.test(k) && v !== 'false');
      const asks = 'the gate does not read which branch a GraphQL mutation writes';
      found.push({ kind: 'push', ref: asking(asks, force, { remedy: GIT_PUSH }) });
    } else if (action === 'update') {
      // A rebase rewrites the branch, as `gh pr update-branch --rebase` does.
      const method = (value: string | undefined) => {
        const name = /^\$(\w+)$/.exec(value ?? '')?.[1];
        return name === undefined ? value : call.fields.get(name);
      };
      const rebases =
        [...ops.matchAll(/\bupdateMethod\s*:\s*(\$?\w+)/g)].some((m) => method(m[1]) !== 'MERGE') ||
        [...call.fields].some(([k, v]) => /(^|\[)updateMethod\]?$/.test(k) && v !== 'MERGE');
      const asks = 'it names the pull request whose branch it updates by id';
      const remedy = rebases
        ? `Give the user \`gh pr update-branch <number> --rebase\` to run themselves.`
        : 'Run `gh pr update-branch <number>` instead, which names the pull request.';
      found.push({ kind: 'push', ref: asking(asks, rebases, { remedy }) });
    } else found.push(action);
  }
  return found;
}

// What a `gh api` call writes on the ladder, from the words after `api`. A
// read, or a write to an endpoint no ladder step covers, is nothing.
export function apiActions(words: Word[], context: GhContext, fed: boolean): GhAction[] {
  const call = readApi(words);
  if (call.method === 'GET' || call.method === 'HEAD') return [];
  if (call.opaque || call.method === '?') {
    return [
      {
        kind: 'unread',
        why: 'the arguments of `gh api` are built at run time',
        remedy: 'Write its options out; a read can name `--method GET`.',
      },
    ];
  }
  if (call.endpoint === null) {
    return fed ? [{ kind: 'unread', why: 'its `gh api` endpoint comes from its input' }] : [];
  }
  // As gh's api.go decides it: POST once fields or --input are given.
  const written = call.fields.size > 0 || call.input || call.unnamed;
  const method = call.method ?? (written ? 'POST' : 'GET');
  if (method === 'GET' || method === 'HEAD') return [];
  if (fed) return [{ kind: 'unread', why: 'the arguments of `gh api` come from its input' }];
  if (call.endpoint.dynamic) {
    return [
      {
        kind: 'unread',
        why: 'the endpoint of this `gh api` write is built at run time',
        remedy: 'Write the endpoint out.',
      },
    ];
  }
  // gh sends a full URL as written: another host is another repository.
  // GitHub Enterprise serves REST under /api/v3/ and GraphQL at /api/graphql.
  const url = /^https?:\/\/([^/]+)\/(?:api\/v3\/|api\/(?=graphql\b))?/i.exec(call.endpoint.text);
  const host = url !== null && url[1]?.toLowerCase() !== 'api.github.com';
  const endpoint = call.endpoint.text
    .slice(url?.[0].length ?? 0)
    .replace(/^\//, '')
    .replace(/\?.*$/, '');
  if (endpoint === 'graphql') return graphqlActions(call);
  const m = /^repos\/([^/]+)\/([^/]+)\/(.+)$/.exec(endpoint);
  if (!m) return [];
  const [owner = '', name = '', path = ''] = m.slice(1);
  const placeholder = owner === '{owner}' && name === '{repo}';
  const elsewhere =
    context === 'elsewhere' || call.hostname || host || (!placeholder && /[{}]/.test(owner + name));
  const where = elsewhere ? 'elsewhere' : context;
  const action = restAction(method, path, placeholder ? null : `${owner}/${name}`, call, where);
  return action === null ? [] : [action];
}

// The GitHub MCP server's write tools that are ladder steps (its README,
// read 2026-10-03), matched by name under any server name. It has no tool
// that writes a release.
const MCP_COMMENT = new Set([
  'add_comment_to_pending_review',
  'add_reply_to_pull_request_comment',
  'add_issue_comment',
  'update_issue_comment',
]);
const MCP_PUSH = new Set(['push_files', 'create_or_update_file', 'delete_file', 'create_branch']);
const MCP_TOOLS = [
  'create_pull_request',
  'create_pull_request_with_copilot',
  'merge_pull_request',
  'pull_request_review_write',
  'update_pull_request_branch',
  'update_pull_request',
  ...MCP_COMMENT,
  ...MCP_PUSH,
];

// Matches the tool names mcpAction reads.
export const MCP_GITHUB = new RegExp(String.raw`^mcp__.+__(${MCP_TOOLS.join('|')})$`);

// The arguments a refusal quotes: those naming where the write goes.
const SHOWN = new Set([
  'owner',
  'repo',
  'pullNumber',
  'issue_number',
  'comment_id',
  'commentId',
  'branch',
  'from_branch',
  'base',
  'head',
  'path',
  'method',
  'event',
  'merge_method',
]);

// The tool call as a refusal quotes it: its name and the arguments naming
// where it writes, with characters that could hide or reorder text replaced.
export function shownCall(tool: string, input: Record<string, unknown>): string {
  const args = Object.entries(input).filter(
    ([key, v]) => SHOWN.has(key) && ['string', 'number', 'boolean'].includes(typeof v),
  );
  const shown = `${tool} ${JSON.stringify(Object.fromEntries(args))}`;
  return shown.replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '\u{FFFD}');
}

const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : null);
// An owner or repository name gh reads as one, never as an option.
const named = (s: string | null): s is string => s !== null && /^\w[\w.-]*$/.test(s);

// What a GitHub MCP tool call is on the ladder, or null for any other tool.
export function mcpAction(tool: string, input: Record<string, unknown>): GhAction | null {
  const name = MCP_TOOLS.find((t) => tool.endsWith(`__${t}`));
  if (name === undefined) return null;
  const owner = text(input.owner);
  const repoName = text(input.repo);
  const repo = named(owner) && named(repoName) ? `${owner}/${repoName}` : null;
  if (name === 'create_pull_request' || name === 'create_pull_request_with_copilot') {
    return { kind: 'pr' };
  }
  const number = text(input.pullNumber);
  const numbered = number !== null && /^\d+$/.test(number);
  const lookup =
    numbered && repo !== null
      ? [number, '--repo', repo]
      : { cannot: 'unnamed' as const, ...(numbered ? { selector: number } : {}) };
  if (name === 'merge_pull_request') return { kind: 'merge', admin: false, auto: false, lookup };
  if (name === 'pull_request_review_write') {
    return { kind: text(input.event)?.toUpperCase() === 'APPROVE' ? 'approve' : 'comment', lookup };
  }
  if (name === 'update_pull_request_branch') {
    if (number === null || !numbered || repo === null) {
      return {
        kind: 'push',
        ref: asking('the pull request it updates cannot be looked up', false),
      };
    }
    return { kind: 'push', ref: { head: [number, '--repo', repo] } };
  }
  if (name !== 'create_branch' && MCP_PUSH.has(name)) {
    const branch = text(input.branch);
    const named = branch !== null && branch !== '' && repo !== null;
    return fileWrite(named ? { branch, repo } : UNNAMED_BRANCH);
  }
  // Marking a draft ready for review is the pull request step; other edits are not.
  if (name === 'update_pull_request') {
    return input.draft === false || input.draft === 'false' ? { kind: 'pr', does: 'ready' } : null;
  }
  if (name === 'add_reply_to_pull_request_comment') return { kind: 'comment', thread: 'reply' };
  if (MCP_COMMENT.has(name)) {
    const issue = text(input.issue_number) ?? number;
    const on = issue !== null && /^\d+$/.test(issue) && repo !== null;
    return on ? { kind: 'comment', lookup: [issue, '--repo', repo] } : { kind: 'comment' };
  }
  // gh's lookup of the default branch needs the repository spelled out.
  if (repo === null) return { kind: 'push', ref: asking('it does not name its repository', false) };
  const branch = branchOf(text(input.branch) ?? undefined, 'it names no branch', true);
  return { kind: 'push', ref: typeof branch === 'string' ? { branch, repo } : branch };
}
