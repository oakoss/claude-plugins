// The steps act_on grants, the inputs it takes for each, and how a refusal
// tells the agent to ask the user and grant the step from their answer.

import type { PrAction } from '../base/github';

export const OFFER_STEPS = [
  'merge',
  'release',
  'push',
  'force-push',
  'pr',
  'push-pr',
  'approve',
  'stack',
  'comment',
  'delete',
  'force-push-bare',
  'stack-push',
  'stack-submit',
  'merge-release',
  'push-tag',
  'force-push-tag',
] as const;
export type OfferStep = (typeof OFFER_STEPS)[number];

const PULL = /^(?:(?!-)[\w.-]*[a-z\d][\w.-]*\/(?!-)[\w.-]*[a-z\d][\w.-]*#)?[1-9]\d*$/i;
const BRANCH = /^(?!-)[\w./-]+$/;
const REMOTE = /^(?!-|\.{1,2}$)[\w.-]+$/;
export const isBranchName = (s: string): boolean => BRANCH.test(s);
export const isRemoteName = (s: string): boolean => REMOTE.test(s);
const VERSION = /^(?!-)[\w.@/+-]+$/;
const METHODS = { merge: 'merge', squash: 'squash-merge', rebase: 'rebase-merge' } as const;
type Method = keyof typeof METHODS;

const ref = (pull: string): string => (pull.includes('#') ? pull : `#${pull}`);
const listed = (named: readonly string[]): string =>
  named.length === 1 ? (named[0] ?? '') : `${named.slice(0, -1).join(', ')} and ${named.at(-1)}`;
const refs = (pulls: readonly string[]): string => listed(pulls.map((p) => ref(p)));

const PR_DOES: Record<PrAction | 'open', string> = {
  open: 'open a pull request',
  ready: 'mark the pull request ready for review',
  revert: 'open a pull request that reverts a merged one',
};
export type PrDoes = readonly [keyof typeof PR_DOES, ...(keyof typeof PR_DOES)[]];

type Pushed = { branch: string; remote?: string };
export type Offer =
  | { step: 'stack-push' }
  // `does`: the actions the question names; act_on's input stays the pr step.
  | { step: 'pr'; does?: PrDoes }
  // `branches`: the new layers whose pull requests ship opens itself, before
  // `gh stack submit` links them; a grant naming them covers those alone.
  | { step: 'stack-submit'; branches?: readonly [string, ...string[]] }
  | { step: 'merge'; pulls: readonly [string, ...string[]]; method?: Method }
  | { step: 'merge-release' | 'approve' | 'comment'; pull: string }
  | { step: 'release'; pull: string; versions?: never }
  | { step: 'release'; versions: readonly [string, ...string[]]; pull?: never }
  | { step: 'push-tag' | 'force-push-tag'; tag: string }
  | { step: 'stack'; upTo?: string }
  | ({ step: 'push' | 'force-push' | 'force-push-bare' | 'push-pr' | 'delete' } & Pushed);

// What the step does, for the agent's question and act_on's line on screen.
export function phraseOffer(o: Offer): string {
  const remote = 'remote' in o ? (o.remote ?? 'origin') : 'origin';
  switch (o.step) {
    case 'merge': {
      return `${METHODS[o.method ?? 'merge']} ${refs(o.pulls)}`;
    }
    case 'release': {
      if (o.versions === undefined) return `release ${ref(o.pull)}`;
      return `release ${listed(o.versions.map((v) => `\`${v}\``))}`;
    }
    case 'push-tag': {
      return `push the \`${o.tag}\` tag`;
    }
    case 'force-push-tag': {
      return `force-push the \`${o.tag}\` tag without a lease`;
    }
    case 'merge-release': {
      return `merge and release ${ref(o.pull)}`;
    }
    case 'approve': {
      return `approve ${ref(o.pull)}`;
    }
    case 'comment': {
      return `comment on ${ref(o.pull)}`;
    }
    case 'stack': {
      return o.upTo === undefined ? 'merge the stack' : `merge up to ${ref(o.upTo)}`;
    }
    case 'push': {
      return `push \`${o.branch}\` to \`${remote}\``;
    }
    case 'force-push': {
      return `force-push \`${o.branch}\` to \`${remote}\` with a lease`;
    }
    case 'force-push-bare': {
      return `force-push \`${o.branch}\` to \`${remote}\` without a lease`;
    }
    case 'push-pr': {
      return `push \`${o.branch}\` to \`${remote}\` and open a pull request`;
    }
    case 'delete': {
      return `delete \`${o.branch}\` from \`${remote}\``;
    }
    case 'pr': {
      return listed((o.does ?? ['open']).map((d) => PR_DOES[d]));
    }
    case 'stack-push': {
      return 'force-push the stack with a lease';
    }
    case 'stack-submit': {
      const which =
        o.branches === undefined
          ? 'its pull requests'
          : `pull requests for ${listed(o.branches.map((b) => `\`${b}\``))}`;
      return `force-push the stack with a lease and open ${which}`;
    }
  }
}

// The question whose yes grants the step whole.
export function questionFor(o: Offer): string {
  const what = phraseOffer(o);
  return `${what.charAt(0).toUpperCase()}${what.slice(1)}?`;
}

// The step as act_on takes it.
export function inputOf(o: Offer): Record<string, unknown> {
  switch (o.step) {
    case 'merge': {
      return { step: o.step, pulls: o.pulls, ...(o.method && { method: o.method }) };
    }
    case 'release': {
      return o.versions === undefined
        ? { step: o.step, pulls: [o.pull] }
        : { step: o.step, versions: o.versions };
    }
    case 'merge-release':
    case 'approve':
    case 'comment': {
      return { step: o.step, pulls: [o.pull] };
    }
    case 'stack': {
      return o.upTo === undefined ? { step: o.step } : { step: o.step, pulls: [o.upTo] };
    }
    case 'push-tag':
    case 'force-push-tag': {
      return { step: o.step, version: o.tag };
    }
    case 'push':
    case 'force-push':
    case 'force-push-bare':
    case 'push-pr':
    case 'delete': {
      return { step: o.step, branch: o.branch, ...(o.remote && { remote: o.remote }) };
    }
    case 'pr': {
      return o.does === undefined ? { step: o.step } : { step: o.step, does: o.does };
    }
    case 'stack-push': {
      return { step: o.step };
    }
    case 'stack-submit': {
      return o.branches === undefined ? { step: o.step } : { step: o.step, branches: o.branches };
    }
  }
}

// `sample`: the step carries stand-in names for the agent to replace. Several
// steps each need their own command, since one standing grant judges it whole.
export function askUser(offers: readonly Offer[], shown: string, sample = false): string {
  const [first] = offers;
  if (first === undefined) return `The command: ${shown}`;
  const real = sample
    ? ' with the real pull request, branch, remote or version in place of the example'
    : '';
  const call = (o: Offer, when = '') =>
    `call mcp__review-cycle__act_on ${when}with the words of theirs that ask for it as quote and ${JSON.stringify(inputOf(o))}${real && `,${real}`}`;
  // act_on reads a bare yes against the reply's last line, which must hold
  // the step's words and every real name: the question it builds does.
  const ending = (question: string) =>
    `say in your own words what it does, end your reply on the question "${question}"${real}, and end your turn`;
  if (offers.length === 1) {
    const what = phraseOffer(first);
    return `when the user's latest message already asks to ${what}, and no stop word in it (wait, not yet, hold, don't) is about this step, ${call(first, 'now ')}, then run the command again; otherwise stop, ${ending(questionFor(first))}, and when they answer, call act_on so: a plain yes to that question covers it. act_on says what their words do not cover. The command: ${shown}`;
  }
  const each = offers.map((o) => `${phraseOffer(o)} (${call(o)})`).join('; ');
  const all = offers.map((o) => phraseOffer(o)).join(' and ');
  return `run it as one command for each of these: ${each}. Grant each with act_on now when the user's latest message already asks for it and no stop word in it (wait, not yet, hold, don't) is about that step; otherwise stop, ${ending(`${all.charAt(0).toUpperCase()}${all.slice(1)}?`)}, and once they answer, grant each: a plain yes to that question covers every one. The command: ${shown}`;
}

// `sample` is the step with stand-in names for the agent to replace.
export const askThem = (sample: Offer, shown: string): string => askUser([sample], shown, true);

type Checked = { offer: Offer } | { error: string };

// A caller may not have the tool's schema loaded, so a refusal is where it
// learns the keys: each one for a missing or misplaced pull request names
// `pulls` and its shape.
const KEYS = [
  'step',
  'pulls',
  'branch',
  'branches',
  'remote',
  'method',
  'version',
  'versions',
  'does',
];
const PULLS = 'pass pulls, a list such as ["316"] or ["owner/name#53"]';
// What a caller guesses for `pulls`. Not every unknown key: the engine sends
// its own beside the caller's.
const GUESSES = [
  'pr',
  'prs',
  'pull',
  'pullRequest',
  'pullRequests',
  'pull_request',
  'pull_requests',
  'number',
  'repo',
  'repository',
];

export function offerOf(input: unknown): Checked {
  if (typeof input !== 'object' || input === null) return { error: 'expected an object' };
  const o = input as Record<string, unknown>;
  const step = o.step;
  if (typeof step !== 'string' || !(OFFER_STEPS as readonly string[]).includes(step)) {
    return { error: `step must be one of ${OFFER_STEPS.join(', ')}` };
  }
  const unread = GUESSES.filter((key) => Object.hasOwn(o, key));
  if (unread.length > 0) {
    return {
      error: `not read: ${unread.join(', ')}. The keys are ${KEYS.join(', ')}. For a pull request, ${PULLS}`,
    };
  }
  const pulls: unknown = o.pulls ?? [];
  if (
    !Array.isArray(pulls) ||
    !pulls.every((p): p is string => typeof p === 'string' && PULL.test(p)) ||
    new Set(pulls).size !== pulls.length
  ) {
    return {
      error: 'pulls must be a list of distinct pull requests, each "316" or "owner/name#53"',
    };
  }
  // The reader takes a bare number beside a named repository as unplaced.
  if (new Set(pulls.map((p) => p.includes('#'))).size > 1) {
    return { error: 'name every pull request the same way: all "316", or all "owner/name#53"' };
  }
  const branch = o.branch;
  if (branch !== undefined && (typeof branch !== 'string' || !BRANCH.test(branch))) {
    return { error: 'branch must be a branch name' };
  }
  const branches: unknown = o.branches ?? [];
  if (
    !Array.isArray(branches) ||
    !branches.every((b): b is string => typeof b === 'string' && BRANCH.test(b)) ||
    new Set(branches).size !== branches.length
  ) {
    return { error: 'branches must be a list of distinct branch names' };
  }
  if (branches.length > 0 && step !== 'stack-submit') {
    return { error: 'branches is for stack-submit: the new layers whose pull requests it opens' };
  }
  const does: unknown = o.does ?? [];
  if (
    !Array.isArray(does) ||
    !does.every((d): d is PrDoes[number] => typeof d === 'string' && Object.hasOwn(PR_DOES, d)) ||
    new Set(does).size !== does.length ||
    (o.does !== undefined && does.length === 0)
  ) {
    return { error: `does must be a list of distinct ones of ${Object.keys(PR_DOES).join(', ')}` };
  }
  if (does.length > 0 && step !== 'pr') {
    return { error: 'does is for pr: the pull request actions its question named' };
  }
  const remote = o.remote ?? 'origin';
  if (typeof remote !== 'string' || !REMOTE.test(remote)) {
    return { error: 'remote must be a remote name' };
  }
  const method = o.method ?? 'merge';
  if (typeof method !== 'string' || !Object.hasOwn(METHODS, method)) {
    return { error: 'method must be merge, squash or rebase' };
  }
  const named: unknown = o.versions ?? (o.version === undefined ? [] : [o.version]);
  if (
    (o.versions !== undefined && o.version !== undefined) ||
    !Array.isArray(named) ||
    !named.every((v): v is string => typeof v === 'string' && VERSION.test(v)) ||
    new Set(named).size !== named.length
  ) {
    return {
      error:
        'pass version, a tag or <package>@<version>, or versions, a list of distinct ones, not both',
    };
  }
  const [version, ...others] = named;
  const [pull, ...rest] = pulls;
  const one = (): string | null => (pull !== undefined && rest.length === 0 ? pull : null);
  const lone = one();
  const onePull = { error: `${step} takes one pull request: ${PULLS}` };
  const noBranch = { error: `${step} needs a branch` };
  // Switched on its own name, so each case's `step: s` is checked against the union.
  const s = step as OfferStep;
  switch (s) {
    case 'merge': {
      return pull === undefined
        ? { error: `merge needs at least one pull request: ${PULLS}` }
        : { offer: { step: 'merge', pulls: [pull, ...rest], method: method as Method } };
    }
    case 'release': {
      if (version === undefined) {
        return lone === null
          ? { error: `release needs one pull request or a version: ${PULLS}, or version` }
          : { offer: { step: 'release', pull: lone } };
      }
      return pull === undefined
        ? { offer: { step: 'release', versions: [version, ...others] } }
        : { error: 'release takes a pull request or a version, not both' };
    }
    case 'push-tag':
    case 'force-push-tag': {
      return version === undefined || others.length > 0
        ? { error: `${s} takes one tag: pass version, such as "v0.25.0"` }
        : { offer: { step: s, tag: version } };
    }
    case 'merge-release':
    case 'approve':
    case 'comment': {
      return lone === null ? onePull : { offer: { step: s, pull: lone } };
    }
    case 'stack': {
      if (pull === undefined) return { offer: { step: 'stack' } };
      return lone === null ? onePull : { offer: { step: 'stack', upTo: lone } };
    }
    case 'push':
    case 'force-push':
    case 'force-push-bare':
    case 'push-pr':
    case 'delete': {
      return typeof branch === 'string' ? { offer: { step: s, branch, remote } } : noBranch;
    }
    case 'pr': {
      const [first, ...more] = does;
      return first === undefined
        ? { offer: { step: s } }
        : { offer: { step: s, does: [first, ...more] } };
    }
    case 'stack-push': {
      return { offer: { step: s } };
    }
    case 'stack-submit': {
      const [first, ...more] = branches;
      return first === undefined
        ? { offer: { step: s } }
        : { offer: { step: s, branches: [first, ...more] } };
    }
  }
}
