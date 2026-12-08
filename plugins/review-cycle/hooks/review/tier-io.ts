import type { MatchedHook } from 'claude-code';

import { ensureRoot, gitOf, type $, type Input, type NextOf, type Output } from '../base/engine';
import { messageOf, repoAt, reviewBaseRead, worktreeTree, type Git } from '../base/git';
import { coverageOf } from './coverage-git';
import { reviewState } from './state';
import type { Verdict } from './tier';
import { readTier } from './tier-git';
import { type Review, uncoveredOf } from './witness';

type TierHook = MatchedHook<'tool.call', { tool: 'mcp__review-cycle__tier' }>;

export async function registerTier($: $): Promise<void> {
  try {
    await $.tool.register({
      name: 'tier',
      description:
        "A review's tier, `light` or `full`, with the reason and `lines`, the changed lines that size the cleanup. With no input it reads what the review cycle scopes to: the paths no reviewer has seen, since where the branch left the default branch. `base` reads everything changed since its merge base with HEAD instead, and `dir` reads another checkout, such as a pull request's worktree. Light means every changed path is prose, or 25 or fewer changed lines of code; instruction markdown (SKILL.md, AGENTS.md, CLAUDE.md, GEMINI.md, .claude/, .agents/, .cursor/, markdown beside a SKILL.md, a plugin's files but its README, legal files and tests) is code, images and fonts are inert, any other binary is full, lockfiles and linguist-generated files are not counted. `tier: null` with `error` when it could not read the diff, or with `empty` when nothing changed: run a full review for either. Read-only.",
      inputSchema: {
        type: 'object',
        properties: {
          base: {
            type: 'string',
            description: 'A ref; the tier reads what changed since its merge base with HEAD.',
          },
          dir: {
            type: 'string',
            description: "Absolute path of the checkout to read, when not the session's own.",
          },
        },
      },
    });
  } catch {
    // Without it, the skills run a full review.
  }
}

export async function onTier(
  $: $,
  e: Input<TierHook>,
  _next: NextOf<TierHook>,
): Promise<Output<TierHook>> {
  const { base, dir } = e;
  if (
    (base !== undefined && typeof base !== 'string') ||
    (dir !== undefined && typeof dir !== 'string')
  ) {
    return answer({ tier: null, error: 'base and dir are strings when given' });
  }
  try {
    const git = gitOf($);
    const repo = dir === undefined ? await ensureRoot($) : await repoAt(git, dir);
    if (repo === null || repo === 'none')
      return answer({ tier: null, error: 'not in a git repository' });
    const reviews = dir === undefined && base === undefined ? reviewState.reviews : null;
    return answer(await tierAt(git, repo.top, base, reviews));
  } catch (error) {
    return answer({ tier: null, error: messageOf(error) });
  }
}

export type TierAnswer = Verdict | { tier: null; error: string } | { tier: null; empty: string };

const answer = (body: TierAnswer) => ({ result: JSON.stringify(body) });

// `reviews` given scopes to the paths no review saw; null reads every change.
export async function tierAt(
  git: Git,
  top: string,
  base: string | undefined,
  reviews: readonly Review[] | null,
): Promise<TierAnswer> {
  const to = await worktreeTree(git, top);
  const read = base === undefined ? await reviewBaseRead(git, top) : null;
  const from = read === null ? await mergeBase(git, top, base ?? 'HEAD') : read.base;
  let paths: string[] | undefined;
  if (reviews !== null) {
    const c = await coverageOf(git, top, from, to, reviews);
    if (c === null) throw new Error('reading which paths a reviewer saw failed');
    paths = uncoveredOf(c.rows).map((r) => r.path);
  }
  return (
    (await readTier(git, top, from, to, paths)) ?? { tier: null, empty: 'nothing changed in scope' }
  );
}

async function mergeBase(git: Git, top: string, ref: string): Promise<string> {
  const r = await git(['git', 'merge-base', '--end-of-options', ref, 'HEAD'], { cwd: top });
  const sha = r.stdout.trim();
  if (r.exitCode !== 0 || sha === '') {
    const why = r.stderr.split('\n')[0] ?? '';
    throw new Error(`no merge base of ${ref} and HEAD${why === '' ? '' : ` (${why})`}`);
  }
  return sha;
}
