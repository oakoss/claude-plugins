// A grant act_on gave, which stands across messages until the steps it names
// have run, the user takes it back, or the session ends. Pure.

import type { GhAction } from '../base/github';
import { isGrant, isStrings, NO_GRANT, type Grant } from './consent';
import { OFFER_STEPS, type OfferStep } from './offers';

// `refs`: the only refs a push it grants may update (act-on.ts refsFor);
// `record`: its entry's name in the consent record.
export type StandingGrant = Readonly<{
  id: string;
  record: string;
  step: OfferStep;
  grant: Grant;
  refs: readonly string[];
  quote: string;
  at: number;
}>;

// What a command that ran did: the refs a git push updated, or the GitHub
// steps a gh command or tool call took.
export type Use = { git: readonly string[] } | { gh: readonly GhAction[] };

const STACK_PUSHES: ReadonlySet<OfferStep> = new Set(['stack-push', 'stack-submit']);

function pushFits(s: StandingGrant, ref: Extract<GhAction, { kind: 'push' }>['ref']): boolean {
  if (s.grant.push === 'none') return false;
  if ('branch' in ref && typeof ref.branch === 'string') {
    return s.refs.includes(`refs/heads/${ref.branch}`);
  }
  if ('asks' in ref && ref.branch !== undefined) {
    return s.refs.includes(`refs/heads/${ref.branch.name}`);
  }
  if ('asks' in ref && ref.tag !== undefined) return s.refs.includes(`refs/tags/${ref.tag}`);
  return false;
}

function actionFits(s: StandingGrant, a: GhAction): boolean {
  const g = s.grant;
  switch (a.kind) {
    case 'pr': {
      return g.pr;
    }
    case 'merge': {
      return g.merge;
    }
    case 'stack-merge': {
      return g.mergeStack.length > 0;
    }
    case 'approve': {
      return g.approve;
    }
    case 'comment': {
      return g.comment;
    }
    case 'release': {
      return g.release;
    }
    case 'push': {
      return pushFits(s, a.ref);
    }
    case 'stack': {
      return STACK_PUSHES.has(s.step);
    }
    case 'unreviewed':
    case 'unread': {
      return false;
    }
  }
}

// Whether a standing grant is one to judge the command by: a push only to
// the refs it names, so never a gh-stack grant's, and GitHub steps of the
// kinds it grants. The gate's own judges still decide whether it covers them.
export function fits(s: StandingGrant, use: Use): boolean {
  if ('git' in use) {
    return (
      s.grant.push !== 'none' && use.git.length > 0 && use.git.every((ref) => s.refs.includes(ref))
    );
  }
  return use.gh.length > 0 && use.gh.every((a) => actionFits(s, a));
}

const without = (g: Grant, part: Partial<Grant>): Grant => Object.freeze({ ...g, ...part });
const NO_PUSH = { push: 'none', pushNamed: [] } as const;
const NO_MERGE = { merge: false, mergeNamed: [] } as const;
const NO_RELEASE = { release: false, releaseNamed: [] } as const;

// What is left of a grant once a command it covered has run. A reply is
// several calls, so a grant to reply stands until it is taken back.
export function spent(g: Grant, use: Use): Grant {
  if ('git' in use) return without(g, NO_PUSH);
  let left = g;
  for (const a of use.gh) {
    switch (a.kind) {
      case 'pr': {
        left = without(left, { pr: false });
        break;
      }
      case 'merge': {
        // A release no version names was the merge of its pull request.
        const released = left.release && left.releaseNamed.length === 0;
        left = without(left, { ...NO_MERGE, ...(released ? NO_RELEASE : {}) });
        break;
      }
      case 'stack-merge': {
        left = without(left, { mergeStack: [] });
        break;
      }
      case 'approve': {
        left = without(left, { approve: false });
        break;
      }
      case 'release': {
        left = without(left, NO_RELEASE);
        break;
      }
      case 'push': {
        left = without(left, NO_PUSH);
        break;
      }
      case 'stack': {
        left = without(left, { ...NO_PUSH, ...(a.step === 'push' ? {} : { pr: false }) });
        break;
      }
      case 'comment':
      case 'unreviewed':
      case 'unread': {
        break;
      }
    }
  }
  return left;
}

// A grant with nothing left to run.
export const isSpent = (g: Grant): boolean =>
  (Object.keys(NO_GRANT) as (keyof Grant)[]).every((k) => {
    const v = g[k];
    return Array.isArray(v) ? v.length === 0 : v === NO_GRANT[k];
  });

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

export function isStandingGrant(x: unknown): x is StandingGrant {
  return (
    isRecord(x) &&
    typeof x.id === 'string' &&
    typeof x.record === 'string' &&
    (OFFER_STEPS as readonly unknown[]).includes(x.step) &&
    isGrant(x.grant) &&
    isStrings(x.refs) &&
    typeof x.quote === 'string' &&
    Number.isFinite(x.at)
  );
}
