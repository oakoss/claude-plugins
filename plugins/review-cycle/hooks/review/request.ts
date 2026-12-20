import { headOf, must, nulList, sha, sha256, worktreeTree, type Git } from '../base/git';
import type { Pass, Scope, Tier } from './codex-command';
import { ALL_LEGS, type Leg } from './reviewers';
import { objectId } from './stored-reviews';

export type Provider = 'claude' | 'codex';
type Role = Leg | 'spec-conformance-analyzer' | 'general';
export type Assignment = Readonly<{
  provider: Provider;
  role: Role;
  required: boolean;
  question?: string;
}>;

type Plan = Readonly<{
  cycleId: string;
  iteration: number;
  base: string;
  head: string;
  tree: string;
  scope: Readonly<Scope>;
  diff: string;
  paths: readonly string[];
  intent: string;
  tier: Tier;
  pass: Pass;
  checks: readonly string[];
  legs: readonly Assignment[];
}>;

type LivePlan = Omit<Plan, 'base' | 'head' | 'tree' | 'scope' | 'diff' | 'paths'> &
  ({ baseRef: string } | { uncommitted: true });

// Resolve the named base on every read. Reusing the pinned object would hide a moving ref.
export async function liveReviewRequest(git: Git, root: string, plan: LivePlan) {
  const read = async (command: string, ...args: string[]) => {
    const result = await must(
      command,
      git(['git', '--no-replace-objects', command, ...args], { cwd: root }),
    );
    return result.stdout;
  };
  const head = await headOf(git, root);
  const base =
    'baseRef' in plan
      ? sha(await read('rev-parse', '--verify', '--end-of-options', `${plan.baseRef}^{commit}`))
      : head;
  if (!base) throw new Error('Cannot resolve review base');
  const tree = await worktreeTree(git, root);
  const diff = await read('diff', '--no-ext-diff', '--no-textconv', '--binary', base, tree, '--');
  const paths = nulList(
    await read('diff-tree', '-r', '-z', '--no-renames', '--name-only', base, tree, '--'),
  );
  return reviewRequest({
    ...plan,
    base,
    head,
    tree,
    diff,
    paths,
    scope: 'baseRef' in plan ? { base } : { uncommitted: true },
  });
}

export type ReviewRequest = Omit<Plan, 'diff'> &
  Readonly<{
    version: 1;
    passId: string;
    diffDigest: string;
    intentDigest: string;
  }>;

export const legId = (leg: Assignment): string => `${leg.provider}/${leg.role}`;

export async function reviewRequest(plan: Plan): Promise<ReviewRequest> {
  const { base, head, tree, diff, intent, tier, pass } = plan;
  if (!plan.cycleId.trim() || !Number.isSafeInteger(plan.iteration) || plan.iteration < 1)
    throw new Error('Expected a cycle and positive iteration');
  if (
    ![base, head, tree].every((id) => objectId(id)) ||
    !diff ||
    !intent.trim() ||
    plan.paths.length === 0
  )
    throw new Error('A review needs a pinned base, head, tree, diff, paths and intent');
  if ('base' in plan.scope ? plan.scope.base !== base : base !== head)
    throw new Error('Scope does not match the pinned base');
  if (plan.legs.length === 0 || new Set(plan.legs.map(legId)).size !== plan.legs.length)
    throw new Error('Expected distinct review legs');
  const legs = plan.legs.map(({ provider, role, required, question }) => {
    if (role !== 'general' && role !== 'spec-conformance-analyzer' && !ALL_LEGS.includes(role))
      throw new Error('Expected a report-only reviewer');
    return Object.freeze({ provider, role, required, question });
  });
  const input = {
    version: 1 as const,
    cycleId: plan.cycleId,
    iteration: plan.iteration,
    base,
    head,
    tree,
    scope: Object.freeze('base' in plan.scope ? { base } : { uncommitted: true as const }),
    paths: Object.freeze([...plan.paths]),
    intent,
    tier,
    pass,
    checks: Object.freeze([...plan.checks]),
    legs: Object.freeze(legs),
    diffDigest: await sha256(diff),
    intentDigest: await sha256(intent),
  };
  return Object.freeze({ ...input, passId: await sha256(JSON.stringify(input)) });
}

// The runner receives one assignment, never sibling prompts, results or a dispatch handle.
export function assignmentFor(request: ReviewRequest, leg: Assignment) {
  const { legs, ...shared } = request;
  if (!legs.includes(leg)) throw new Error('Unknown review leg');
  return Object.freeze({
    ...shared,
    leg,
    legId: legId(leg),
    mode: 'report-only' as const,
    delegate: false as const,
    brief: leg.role === 'general' ? null : `agents/${leg.role}.md`,
  });
}
