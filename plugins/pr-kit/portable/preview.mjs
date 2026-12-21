import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function requireData(ok, message) {
  if (!ok) throw new Error(message);
}

const NO_CHECKS = Symbol('no checks');
// Measured on gh 2.108.0: a PR with no checks exits 1, prints nothing to stdout and only this line to stderr.
const NO_CHECKS_LINE = /^no checks reported on the '[^\n]*' branch\n?$/;

function read(command, args, checks = false) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: 20_000,
    maxBuffer: 16_000_000,
    env: {
      ...process.env,
      // gh's debug traces would precede the no-checks line on stderr.
      GH_DEBUG: '',
      DEBUG: '',
      GH_PROMPT_DISABLED: '1',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_NO_LAZY_FETCH: '1',
    },
  });
  if (checks && result.status === 1 && !result.stdout && NO_CHECKS_LINE.test(result.stderr))
    return NO_CHECKS;
  requireData(
    result.status === 0 || (checks && [1, 8].includes(result.status) && result.stdout.trim()),
    `Cannot verify ${command} ${args[0]}`,
  );
  return result.stdout;
}
const git = (...args) => read('git', args);
const gh = (...args) => JSON.parse(read('gh', args));
const api = (path, ...args) => gh('api', '--method', 'GET', path, ...args);
function pages(path, total, field) {
  const batches = api(`${path}?per_page=100`, '--paginate', '--slurp');
  requireData(
    Array.isArray(batches) && batches.every((batch) => Array.isArray(batch)),
    'Invalid PR pages',
  );
  const rows = batches.flat();
  const keys = rows.map((row) => row[field]);
  requireData(
    rows.length === total &&
      keys.every((key) => typeof key === 'string' && key.length > 0) &&
      new Set(keys).size === total,
    'Incomplete PR pages',
  );
  return rows;
}

function mapping() {
  const config = join(git('rev-parse', '--show-toplevel').trim(), '.config/tm.toml');
  if (!existsSync(config)) return null;
  const source = readFileSync(config, 'utf8');
  const project = /^project\s*=\s*"([A-Z][A-Z0-9]*)"\s*$/m.exec(source)?.[1];
  const workspace = /^workspace\s*=\s*"([\da-f-]+)"\s*$/m.exec(source)?.[1];
  requireData(project && workspace, 'Unverified tm mapping');
  return { project, workspace };
}

function tm(...args) {
  const answer = JSON.parse(read('tm', ['--json', ...args]));
  requireData(
    answer.schema_version === 1 && answer.warnings?.length === 0 && answer.data,
    'Unverified tm result',
  );
  return answer.data;
}

function mappedKey(key, tracker) {
  return tracker && /^[A-Z][A-Z0-9]*-[1-9]\d*$/.test(key) && key.startsWith(`${tracker.project}-`);
}

function issue(key, tracker, archivedOk = false) {
  requireData(mappedKey(key, tracker), 'Expected a mapped tm key');
  const item = tm('show', key);
  requireData(
    item.key === key && item.project === tracker.project && (archivedOk || !item.fields.archived),
    'Wrong or archived tm issue',
  );
  return item;
}

function epic(key) {
  const tracker = mapping();
  const parent = issue(key, tracker);
  requireData(parent.fields.type === 'epic', 'Expected a tm epic');
  const { issues, total } = tm('list', `parent:${key}`);
  requireData(issues.length === total, 'Incomplete child list');
  const remaining = new Map();
  for (const child of issues) {
    const item = issue(child.key, tracker);
    requireData(item.fields.parent === parent.id, 'Child moved to another epic');
    const blockers = item.links
      .filter((l) => l.type === 'blocks' && l.direction === 'inward' && l.other.category !== 'done')
      .map((l) => l.other.key);
    remaining.set(item.key, {
      key: item.key,
      title: item.fields.title,
      status: item.fields.status,
      claimed: Boolean(item.claim),
      blockers,
    });
  }
  const layers = [];
  const planned = new Set();
  while (remaining.size > 0) {
    const ready = [...remaining.values()].filter(
      (i) =>
        !['triage', 'in_review'].includes(i.status) &&
        !i.claimed &&
        i.blockers.every((k) => planned.has(k)),
    );
    if (ready.length === 0) break;
    layers.push(ready);
    for (const i of ready) {
      remaining.delete(i.key);
      planned.add(i.key);
    }
  }
  return { tracker, key, layers, held: [...remaining.values()] };
}

// Any tracker's item is reported (`#42`, `ENG-123`, `my-app-a3f8`); only a mapped tm key is looked up.
const itemRef = /^(?:#[1-9]\d*|[a-z][\w-]*-[\w.]+)$/i;

function footers(messages) {
  const lines = new Set();
  for (const message of messages) {
    for (const line of message.trimEnd().split(/\r?\n/).toReversed()) {
      if (!line.trim()) break;
      const match = /^(Closes|Fixes|Refs)\s+([\w.-]+|#\d+)\s*$/i.exec(line);
      if (!match) {
        if (!/^[\w-]+: /.test(line)) break;
      } else if (itemRef.test(match[2])) {
        lines.add(`${/^refs$/i.test(match[1]) ? 'Refs' : 'Closes'} ${match[2]}`);
      }
    }
  }
  return [...lines];
}

function squash(messages, body = '') {
  const tracker = mapping();
  const trailers = footers(messages.map((message) => message.split('\n').slice(1).join('\n')));
  const branch = trailers.filter(
    (line) => !line.startsWith('Refs ') || !trailers.includes(`Closes ${line.slice(5)}`),
  );
  const existing = footers([body]);
  const conflicts = branch.filter((line) =>
    existing.some((old) => old !== line && old.split(' ')[1] === line.split(' ')[1]),
  );
  const proposed = [
    ...new Set([...existing, ...branch.filter((line) => !conflicts.includes(line))]),
  ];
  const items = [];
  for (const key of new Set(proposed.map((line) => line.split(' ')[1]))) {
    if (!mappedKey(key, tracker)) continue;
    // A footer can name an Issue archived since; report it rather than refuse the preview.
    const { fields } = issue(key, tracker, true);
    const closes = proposed.includes(`Closes ${key}`);
    const conflict =
      conflicts.some((line) => line.endsWith(` ${key}`)) ||
      (closes && proposed.includes(`Refs ${key}`));
    const archived = Boolean(fields.archived);
    items.push({
      key,
      status: fields.status,
      archived,
      afterShip: conflict
        ? 'resolve footer conflict'
        : !archived && closes && ['todo', 'in_progress'].includes(fields.status)
          ? 'in_review'
          : fields.status,
    });
  }
  return {
    tracker,
    items,
    existing,
    proposed,
    conflicts,
    missing: branch.filter((line) => !existing.includes(line) && !conflicts.includes(line)),
  };
}

const fields =
  'number,url,title,body,isCrossRepository,headRefName,headRefOid,baseRefName,baseRefOid,state,isDraft,mergeStateStatus,reviewDecision';
const repo = () =>
  gh(
    'repo',
    'view',
    '--json',
    'nameWithOwner,defaultBranchRef,squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed',
  );
const local = () => git('status', '--porcelain=v1', '-z').split('\0').filter(Boolean);
const releaseBranch = (name) => /(^|\/)version-packages$|^changeset-release\//.test(name);

function versionAt(filename, ref) {
  const path = filename
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/');
  const { version } = api(
    `repos/{owner}/{repo}/contents/${path}?ref=${ref}`,
    '-H',
    'Accept: application/vnd.github.raw+json',
  );
  requireData(
    version === undefined || (typeof version === 'string' && version.trim()),
    'Invalid version',
  );
  return version ?? null;
}

// GitHub calls two similar files a rename even when they are unrelated, so a rename is read as the
// removal and the addition it was made from.
function splitRename(file) {
  return file.status === 'renamed'
    ? [
        { ...file, filename: file.previous_filename, status: 'removed' },
        { ...file, status: 'added' },
      ]
    : [file];
}

// A null side has no version there; one that could not be read makes the entry unverified.
function versionChange({ filename, status }, base, head) {
  try {
    return {
      filename,
      from: ['added', 'copied'].includes(status) ? null : versionAt(filename, base),
      to: status === 'removed' ? null : versionAt(filename, head),
    };
  } catch {
    return { filename, unverified: true };
  }
}

function ship(base) {
  const branch = git('branch', '--show-current').trim();
  requireData(branch, 'Detached HEAD');
  const repository = repo();
  const prs = gh('pr', 'list', '--state', 'open', '--head', branch, '--json', fields);
  requireData(prs.length <= 1, 'Ambiguous pull request');
  const pr = prs[0];
  requireData(
    !pr || (pr.headRefName === branch && pr.isCrossRepository === false),
    'Ambiguous branch owner',
  );
  const ref = base ?? `origin/${pr?.baseRefName ?? repository.defaultBranchRef.name}`;
  const oid = git('rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`).trim();
  const head = git('rev-parse', 'HEAD').trim();
  const range = `${oid}..${head}`;
  const commits = git('log', '-z', '--format=%B', range, '--').split('\0');
  const result = {
    repository,
    branch,
    head,
    localBase: { ref, oid },
    dirty: local(),
    pr: pr ?? null,
    publishedHeadMatches: pr ? pr.headRefOid === head : null,
    files: git('diff', '--no-ext-diff', '--name-only', '-z', `${oid}...${head}`, '--')
      .split('\0')
      .filter(Boolean),
    squash: squash(commits, pr?.body),
    release: releaseBranch(branch),
  };
  requireData(
    git('rev-parse', 'HEAD').trim() === head && git('branch', '--show-current').trim() === branch,
    'Branch changed during preview',
  );
  return result;
}

function conflictPreview() {
  const paths = git('diff', '--no-ext-diff', '--name-only', '--diff-filter=U', '-z', '--')
    .split('\0')
    .filter(Boolean);
  const inGit = (name) => existsSync(git('rev-parse', '--git-path', name).trim());
  const operation =
    inGit('rebase-merge') || inGit('rebase-apply')
      ? 'rebase'
      : inGit('MERGE_HEAD')
        ? 'merge'
        : 'unknown';
  return {
    operation,
    stage2:
      operation === 'unknown'
        ? null
        : operation === 'rebase'
          ? 'upstream plus replayed commits'
          : 'current branch',
    stage3:
      operation === 'unknown'
        ? null
        : operation === 'rebase'
          ? 'commit being replayed'
          : 'incoming branch',
    paths: paths.map((path) => ({
      path,
      regenerate:
        /(?:^|\/)(?:[\w.-]*[.-]lock(?:\.yaml|\.json|b)?|\.terraform\.lock\.hcl|npm-shrinkwrap\.json)$/.test(
          path,
        ),
    })),
  };
}

function pull(workflow, id) {
  if (!id && workflow === 'release-check') {
    const candidates = gh(
      'pr',
      'list',
      '--state',
      'open',
      '--limit',
      '200',
      '--json',
      'number,headRefName',
    );
    const matches = candidates.filter((p) => releaseBranch(p.headRefName));
    requireData(
      candidates.length < 200 && matches.length === 1,
      'Specify a single release PR number',
    );
    id = String(matches[0].number);
  }
  requireData(id === undefined || /^[1-9]\d*$/.test(id), 'Expected a PR number');
  const pr = gh('pr', 'view', ...(id ? [id] : []), '--json', fields);
  const n = String(pr.number);
  requireData(
    (!id || id === n) && /^[1-9]\d*$/.test(n) && pr.headRefOid && pr.baseRefOid,
    'Unverified PR',
  );
  const path = `repos/{owner}/{repo}/pulls/${n}`;
  const details = api(path);
  const result = { pr, release: releaseBranch(pr.headRefName) };
  if (workflow !== 'make-pr-easy-to-review') {
    const raw = read('gh', ['pr', 'checks', n, '--json', 'name,bucket,state,workflow,link'], true);
    const checks = raw === NO_CHECKS ? [] : JSON.parse(raw);
    requireData(
      Array.isArray(checks) &&
        (raw === NO_CHECKS || checks.length > 0) &&
        checks.every((c) => ['pass', 'fail', 'pending', 'cancel', 'skipping'].includes(c.bucket)),
      'Unverified checks',
    );
    result.checks = checks;
  }
  if (workflow === 'merge' || workflow === 'make-pr-easy-to-review') {
    const commits = pages(`${path}/commits`, details.commits, 'sha');
    result.squash = squash(
      commits.map((c) => c.commit.message),
      pr.body,
    );
  }
  if (workflow === 'merge') {
    const policy = repo();
    result.methods = Object.entries({
      squash: policy.squashMergeAllowed,
      merge: policy.mergeCommitAllowed,
      rebase: policy.rebaseMergeAllowed,
    })
      .filter(([, allowed]) => allowed === true)
      .map(([name]) => name);
    result.stacks = api('repos/{owner}/{repo}/stacks', '-f', `pull_request=${n}`);
    result.dependents = gh(
      'pr',
      'list',
      '--base',
      pr.headRefName,
      '--limit',
      '200',
      '--state',
      'open',
      '--json',
      'number,headRefName',
    );
    requireData(
      Array.isArray(result.stacks) && result.dependents.length < 200,
      'Incomplete dependency list',
    );
  }
  if (workflow === 'make-pr-easy-to-review' || workflow === 'release-check') {
    const files = pages(`${path}/files`, details.changed_files, 'filename');
    if (workflow === 'release-check') {
      requireData(result.release, 'Unrecognized release branch');
      result.releaseFiles = files
        .flatMap((file) => splitRename(file))
        .filter((f) =>
          /(^|\/)(package\.json|CHANGELOG\.md)$|^\.changeset\/.*\.md$/.test(f.filename),
        )
        .map(({ filename, status, patch }) => ({ filename, status, patch: patch ?? null }));
      const manifests = result.releaseFiles.filter((f) => f.filename.endsWith('package.json'));
      requireData(manifests.length, 'Missing version evidence');
      // GitHub's file list is measured from the merge base, not from the base branch's tip.
      const { merge_base_commit: base } = api(
        `repos/{owner}/{repo}/compare/${pr.baseRefOid}...${pr.headRefOid}?per_page=1`,
      );
      result.versions = manifests
        .map((manifest) => versionChange(manifest, base.sha, pr.headRefOid))
        .filter(({ from, to, unverified }) => unverified || from !== to);
    } else
      result.files = files.map(({ filename, additions, deletions, status }) => ({
        filename,
        additions,
        deletions,
        status,
      }));
  }
  const last = gh('pr', 'view', n, '--json', fields);
  requireData(
    details.head.sha === pr.headRefOid &&
      details.base.sha === pr.baseRefOid &&
      fields.split(',').every((key) => key === 'mergeStateStatus' || last[key] === pr[key]),
    'PR changed during preview',
  );
  result.pr = last;
  return result;
}

function preview(workflow, arg, ...extra) {
  requireData(extra.length === 0, 'Unexpected arguments');
  switch (workflow) {
    case 'do-epic': {
      return epic(arg);
    }
    case 'ship': {
      return ship(arg);
    }
    case 'fix-merge-conflicts': {
      requireData(!arg, 'Use the current checkout');
      return conflictPreview();
    }
    case 'fix-ci':
    case 'make-pr-easy-to-review':
    case 'merge':
    case 'release-check': {
      return pull(workflow, arg);
    }
    default: {
      throw new Error('Unknown preview');
    }
  }
}

const [workflow, ...args] = process.argv.slice(2);
const consent = { push: false, pr: false, merge: false, release: false };
try {
  const result = preview(workflow, ...args);
  process.stdout.write(
    `${JSON.stringify({
      preview: true,
      workflow,
      consent,
      reviewCoverage: 'unverified',
      result,
    })}\n`,
  );
} catch (error) {
  process.stdout.write(
    `${JSON.stringify({
      preview: true,
      workflow,
      consent,
      unavailable: error instanceof SyntaxError ? 'Invalid response' : error.message,
    })}\n`,
  );
  process.exitCode = 1;
}
