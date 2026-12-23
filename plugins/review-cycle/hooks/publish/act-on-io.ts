// The act_on and consent_misread tools, and the standing grants they keep:
// which one a command is judged by, what is left of it once the command ran,
// and the record of each.

import type { Caught, CatchHandler, MatchedHook } from 'claude-code';

import {
  currentText,
  ensureRoot,
  run,
  STORE_TAG,
  storeOf,
  within,
  type $,
  type Input,
  type NextOf,
  type Output,
} from '../base/engine';
import { messageOf } from '../base/git';
import { entryName } from '../base/journal';
import {
  actOnRefusal,
  grantFor,
  isHard,
  namesPull,
  normal,
  quoteRefusal,
  refsFor,
  targetsFor,
  type Branches,
} from './act-on';
import { NO_GRANT, type PrStep } from './consent';
import {
  readConsent,
  tallyOf,
  writeConsent,
  type ConsentEntry,
  type Tally,
} from './consent-record';
import { keepPublish } from './keep';
import { sessionRepo, SUBAGENT } from './lookups';
import { offerOf, OFFER_STEPS, phraseOffer } from './offers';
import { fits, isSpent, releases, spent, type StandingGrant, type Use } from './standing';
import { publishState } from './state';

type ActOnHook = MatchedHook<'tool.call', { tool: 'mcp__review-cycle__act_on' }>;
type MisreadHook = MatchedHook<'tool.call', { tool: 'mcp__review-cycle__consent_misread' }>;

// The most standing grants kept; the oldest goes first.
const STANDING_MAX = 20;

let granted = 0;
// This load's newest grant, which consent_misread takes when given no id.
let latest: StandingGrant | null = null;
// The grant an act_on call has added and not yet answered for, which its
// failure handler takes back.
let adding: string | null = null;
const standingOf = (id: string | undefined) => publishState.grants.find((g) => g.id === id);
// What each step and its targets were granted as for the latest message, so
// the same quote neither adds a second grant nor mints a spent one again.
let minted: { message: number; ids: Map<string, string> } = { message: -1, ids: new Map() };
// Why the latest record write failed, until one succeeds; and why the tools
// could not be registered.
let recordError: string | null = null;
let unavailable: string | null = null;

export async function registerActOn($: $): Promise<void> {
  try {
    await $.tool.register({
      name: 'act_on',
      description:
        'Grants a step the user asked for in their latest message: a push, force-push, remote branch delete, pull request, merge, stack merge or push, release, approval, or a reply to a pull request\'s review. Quote the words of theirs that ask for it, verbatim, and name the step, as a refusal gives it when it asks you to ask them. The quote must stand in their latest message and must not contain a stop word (wait, stop, don\'t, do not, not yet, hold, cancel, abort, or a "no" not followed by problem, worries, rush or doubt), nor have a negation directly before its step, in it or just ahead of it (don\'t or another n\'t, cannot, do not, not, never, no need to); a stop word elsewhere in the message is yours to read, so quote only when it is not about this step. A quote whose sentence ends in a question mark grants nothing ("should we merge 116?"): answer it, then ask. Only a question opening with can, could, will or would you, or please, or one that is the quote alone opening on its step ("merge 446?"), requests. A quote that names a step or a target is read on its own words; only a quote that names neither ("yes", "do it") takes them from the question it answered, and nothing from one offering a choice ("Merge #5 or #6?"), except that a number alone names the pull request of that number the question named, in any repository, when every mention of that number there is that one. A quote that names a target and no step ("446 first") takes the step only from a question that names that target. A merge or release quote (not a stack\'s) names no pull request the call leaves out ("merge 447 and approve 446" merges neither alone): quote only the words for the one you pass. "Lets merge", "merge it" or "merge it when it\'s green" takes the pull request your last reply named, when it named only one. A force, delete or release is named outright, and the pull request, branch or version always, except a push or pull request of the branch checked out when that is not a default branch. The grant stands across messages: a merge takes one or more pull requests, each spent once it merges, a pull request grant takes the actions its question named, each spent once it runs, and every other step is spent once it ran. A message grants each action of the pr step once. A stop word in a later message holds every standing grant; a new grant releases only the held ones of its step whose targets and pull request actions it names. cancel: true with a quote of their words takes back every standing grant.',
      inputSchema: {
        type: 'object',
        properties: {
          quote: {
            type: 'string',
            description:
              "The user's words that ask for the step, verbatim from their latest message.",
          },
          cancel: {
            type: 'boolean',
            description:
              'Take back every standing grant, when the user stops or changes their mind.',
          },
          step: { type: 'string', enum: [...OFFER_STEPS] },
          pulls: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Pull requests: "316", or "owner/name#53" in another repository. merge takes one or more; release, merge-release, approve, comment and stack (up to) one.',
          },
          method: { type: 'string', enum: ['merge', 'squash', 'rebase'] },
          branch: {
            type: 'string',
            description: 'For push, force-push, force-push-bare, delete and push-pr.',
          },
          branches: {
            type: 'array',
            items: { type: 'string' },
            description:
              "For stack-submit: the new layers whose pull requests you open with gh pr create --head <layer> before gh stack submit links them, as the user's question named them. The grant covers those pull requests and the stack's push until the submit runs.",
          },
          does: {
            type: 'array',
            items: { type: 'string', enum: ['open', 'ready', 'revert'] },
            description:
              'For pr: the pull request actions its question named, as the refusal gives them; open when left out.',
          },
          remote: { type: 'string', description: 'For a push or delete; origin when left out.' },
          version: {
            type: 'string',
            description: 'For a release with no pull request, push-tag or force-push-tag.',
          },
          versions: {
            type: 'array',
            items: { type: 'string' },
            description: 'For a release of several at once, in place of version.',
          },
        },
        required: ['quote'],
      },
    });
    await $.tool.register({
      name: 'consent_misread',
      description:
        'Records that a grant act_on gave was not what the user asked for, and takes it back if it still stands. Call it when the user says you misread them. With no id, the latest grant this session. Says whether a step it granted is recorded as run, which you then tell the user.',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string', description: 'The grant id, as status lists it.' } },
      },
    });
    unavailable = null;
  } catch (error) {
    unavailable = messageOf(error);
  }
}

// The standing grants a command may be judged by.
export function standingFor(use: Use): StandingGrant[] {
  return publishState.grants.filter((g) => fits(g, use));
}

// Whether a standing grant names every branch a push the gate did not judge reached.
export function standingPushes(branches: readonly string[]): boolean {
  const use: Use = { git: branches.map((b) => ({ ref: `refs/heads/${b}`, deletes: false })) };
  return publishState.grants.some((g) => fits(g, use));
}
// After a command ran: what is left of each standing grant that fits it,
// whichever grant or setting let it through. A step that reported an error
// spends nothing, except a hard one, which may have run anyway. `by`: the
// standing grant the command was judged by.
export function spendAfter($: $, use: Use, ok: boolean, by: StandingGrant | null = null): void {
  let changed = false;
  publishState.grants = publishState.grants.flatMap((g) => {
    if (!fits(g, use) || !(ok || isHard(g.step))) return [g];
    const left = spent(g, use, g.id === by?.id);
    if (JSON.stringify(left) === JSON.stringify(g)) return [g];
    changed = true;
    void record($, g, { ran: true });
    return isSpent(left.grant) ? [] : [left];
  });
  if (changed) void keepPublish($);
}

let version: Promise<string | null> | null = null;
function versionOf($: $): Promise<string | null> {
  return (version ??= currentText($, `${$.plugin.root}/.claude-plugin/plugin.json`)
    .then((text) => {
      const v: unknown = text === null ? null : (JSON.parse(text) as { version?: unknown }).version;
      return typeof v === 'string' ? v : null;
    })
    .catch(() => null));
}

// Writes the grant's entry; why it could not, or null.
async function record(
  $: $,
  s: StandingGrant,
  outcome: Pick<ConsentEntry, 'ran' | 'misread'>,
): Promise<string | null> {
  try {
    const root = await ensureRoot($);
    if (root === null) {
      recordError = 'not in a git repository, which the record is kept by';
      return recordError;
    }
    const entry: ConsentEntry = {
      id: s.id,
      at: s.at,
      quote: s.quote,
      step: s.step,
      refs: s.refs,
      version: await versionOf($),
      ...outcome,
    };
    await within($, writeConsent(storeOf($), root.common, s.record, entry), 'recording a grant');
    recordError = null;
    return null;
  } catch (error) {
    recordError = messageOf(error);
    return recordError;
  }
}

// The default branch `remote` names: its remote-tracking HEAD, else the
// remote's own answer, as the push check reads it; null when neither says.
async function defaultOf($: $, remote: string): Promise<string | null> {
  const tracked = await run($, ['git', 'symbolic-ref', '--quiet', `refs/remotes/${remote}/HEAD`]);
  const local = /^refs\/remotes\/[^/]+\/(.+)$/.exec(tracked.stdout.trim())?.[1];
  if (tracked.exitCode === 0 && local !== undefined) return local;
  const asked = await run($, ['git', 'ls-remote', '--symref', remote, 'HEAD'], {
    env: { GIT_TERMINAL_PROMPT: '0' },
  });
  const named = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(asked.stdout)?.[1];
  return asked.exitCode === 0 && named !== undefined ? named : null;
}

// The branch checked out and the names a default branch goes by; with no
// default branch known, or a branch git cannot read, none goes unnamed.
async function branchesOf($: $, remote: string): Promise<Branches> {
  const defaults = ['main', 'master'];
  const remotes = await run($, ['git', 'remote']).then(
    (r) => (r.exitCode === 0 ? r.stdout.split('\n').filter((n) => n !== '') : null),
    () => null,
  );
  try {
    const head = await defaultOf($, remote);
    if (head === null) return { current: null, defaults, remotes };
    const r = await run($, ['git', 'symbolic-ref', '--quiet', '--short', 'HEAD']);
    const current = r.exitCode === 0 ? r.stdout.trim() || null : null;
    return { current, defaults: [...defaults, head], remotes };
  } catch {
    return { current: null, defaults, remotes };
  }
}

// Keys in `minted` for the grant that opens a message's pull request: apart, so
// push-pr can still be granted for each of several branches.
const OPENS_ONE = 'open by pr';
const PUSHED_ONE = 'open by push-pr';

const NEWER =
  'review-cycle: nothing granted: a newer message from the user arrived while this was checked; read it first, and quote that message if it still asks for the step.';

export async function onActOn(
  $: $,
  e: Input<ActOnHook>,
  _next: NextOf<ActOnHook>,
): Promise<Output<ActOnHook>> {
  if (e.agentId) return { result: `review-cycle: ${SUBAGENT}` };
  const input = e as { quote?: unknown; cancel?: unknown; remote?: unknown };
  const quote = typeof input.quote === 'string' ? input.quote : '';
  const message = publishState.messages;
  const said = publishState.said;
  if (input.cancel === true) {
    const why = quoteRefusal(quote, said);
    if (why !== null) return { result: `review-cycle: nothing taken back: ${why}.` };
    const dropped = publishState.grants.length;
    publishState.grants = [];
    void keepPublish($);
    const line = `review-cycle: took back ${dropped === 1 ? 'the standing grant' : `${dropped} standing grants`} on "${normal(quote)}"`;
    $.ui.log(line);
    return { result: line };
  }
  if (said.queued)
    return {
      result:
        'review-cycle: nothing granted: a queued message cannot authorize a step. Ask for a direct reply.',
    };
  const c = offerOf(e);
  if ('error' in c) return { result: `review-cycle: nothing granted: ${c.error}` };
  const remote = typeof input.remote === 'string' ? input.remote : 'origin';
  const branches = await branchesOf($, remote);
  const here = namesPull(c.offer) ? await sessionRepo($) : null;
  if (publishState.said !== said) return { result: NEWER };
  const why = actOnRefusal(c.offer, quote, said, branches, here);
  if (why !== null) return { result: `review-cycle: nothing granted: ${why}.` };
  const targets = targetsFor(c.offer);
  if (minted.message !== message) minted = { message, ids: new Map() };
  const grant = grantFor(c.offer);
  const base = `${c.offer.step}\t${targets.join('\t')}`;
  // A message grants each action of the pr step once.
  const pr = c.offer.step === 'pr';
  const keyOf = (d: PrStep | undefined) => (d === undefined ? base : `${base}\t${d}`);
  // The pull request a push-pr opens is the message's one, whichever step asks first.
  const opened = minted.ids.get(OPENS_ONE);
  if (c.offer.step === 'push-pr' && opened !== undefined) {
    return {
      result: `review-cycle: nothing granted: ${opened} already granted this message's one pull request; for the push alone, use step push.`,
    };
  }
  const owners = (pr ? grant.prDoes : [undefined]).flatMap((d) => {
    const id = minted.ids.get(keyOf(d)) ?? (d === 'open' ? minted.ids.get(PUSHED_ONE) : undefined);
    return id === undefined ? [] : [{ d, id }];
  });
  const spentOn = owners.find(({ d, id }) => {
    const g = standingOf(id);
    return g === undefined || (d !== undefined && !g.grant.prDoes.includes(d));
  });
  const before = spentOn?.id ?? owners[0]?.id;
  if (before !== undefined) {
    const standing = spentOn === undefined ? standingOf(before) : undefined;
    const held = new Set(owners.map(({ d }) => d));
    const rest = grant.prDoes.filter((d) => !held.has(d));
    return {
      result:
        standing === undefined
          ? `review-cycle: nothing granted: ${before} was granted on this message and has run or been taken back; it takes a new message from the user to grant it again.`
          : pr
            ? `review-cycle: already granted: ${owners.map(({ d, id }) => `${d} as ${id}`).join(' and ')}; nothing added.${rest.length > 0 ? ` Grant the rest on its own (does: ${JSON.stringify(rest)}), and run each grant's actions as commands of their own.` : ''}`
            : standing.commented === true
              ? `review-cycle: already granted as ${before}; its top-level comment has posted, so it covers only replies on review threads, and another top-level comment takes a new message from the user.`
              : standing.pushed === true
                ? `review-cycle: already granted as ${before}; its stack push has run, so it covers only its layers' pull requests and the submit, and another stack push takes a new message from the user.`
                : `review-cycle: already granted as ${before}; nothing added.`,
    };
  }
  const at = await $.clock.now();
  if (publishState.said !== said) return { result: NEWER };
  const id = `${STORE_TAG}.${++granted}`;
  const refs = refsFor(c.offer);
  const s: StandingGrant = {
    id,
    record: entryName(at, id),
    step: c.offer.step,
    grant,
    refs,
    targets,
    quote: normal(quote),
    at,
    message,
    held: false,
    ...(refs.length > 0 && { remote }),
  };
  adding = id;
  publishState.grants = [
    ...publishState.grants.map((g) => (g.held && releases(s, g) ? { ...g, held: false } : g)),
    s,
  ].slice(-STANDING_MAX);
  for (const d of pr ? grant.prDoes : [undefined]) minted.ids.set(keyOf(d), id);
  if (c.offer.step === 'push-pr') minted.ids.set(PUSHED_ONE, id);
  if (pr && grant.prDoes.includes('open')) minted.ids.set(OPENS_ONE, id);
  latest = s;
  void keepPublish($);
  const unrecorded = await record($, s, { ran: false });
  adding = null;
  const asked = phraseOffer(c.offer).replace(/\?$/, '');
  const line = `review-cycle: ${asked.charAt(0).toLowerCase()}${asked.slice(1)} granted by "${s.quote}" (${id})`;
  $.ui.log(line);
  if (unrecorded === null) return { result: line };
  return {
    result: `${line}. It stands, but was not recorded (${unrecorded}), so a misread of it cannot be counted.`,
  };
}

// A failed act_on grants nothing: a grant it added is taken back.
export function onActOnError(
  $: $,
  e: Input<ActOnHook>,
  next: NextOf<ActOnHook> & Caught,
): ReturnType<CatchHandler<ActOnHook>> {
  if (next.called) return next(e);
  if (adding !== null) {
    const id = adding;
    publishState.grants = publishState.grants.filter((g) => g.id !== id);
    adding = null;
    void keepPublish($);
  }
  return { result: `review-cycle: nothing granted (${next.error.message ?? next.error.kind})` };
}

export async function onConsentMisread(
  $: $,
  e: Input<MisreadHook>,
  _next: NextOf<MisreadHook>,
): Promise<Output<MisreadHook>> {
  if (e.agentId) return { result: `review-cycle: ${SUBAGENT}` };
  const asked = (e as { id?: unknown }).id;
  const id = typeof asked === 'string' ? asked : latest?.id;
  if (id === undefined) {
    return { result: 'review-cycle: no grant to mark; pass its id from status.' };
  }
  const standing = publishState.grants.find((g) => g.id === id);
  let s: StandingGrant | null = standing ?? (latest?.id === id ? latest : null);
  // Taken back before the record is read, so a read that fails leaves nothing
  // standing, and saved on every misread, so a save that failed is tried again.
  publishState.grants = publishState.grants.filter((g) => g.id !== id);
  void keepPublish($);
  let ran = false;
  try {
    const root = await ensureRoot($);
    const entries =
      root === null ? [] : await within($, readConsent(storeOf($), root.common), 'reading grants');
    const entry = entries.findLast((x) => x.id === id);
    if (entry !== undefined) {
      ran = entry.ran;
      s ??= {
        id,
        record: entryName(entry.at, id),
        step: entry.step,
        grant: NO_GRANT,
        refs: entry.refs,
        targets: [],
        quote: entry.quote,
        at: entry.at,
        message: -1,
        held: false,
      };
    }
  } catch (error) {
    const back = standing === undefined ? '' : `${id} is taken back, but `;
    return {
      result: `review-cycle: ${back}could not read the grants it recorded (${messageOf(error)}).`,
    };
  }
  if (s === null) return { result: `review-cycle: no grant ${id} is recorded.` };
  const misread = ran ? 'hard' : 'easy';
  const unrecorded = await record($, s, { ran, misread });
  const kept = unrecorded === null ? '' : ` The misread was not recorded (${unrecorded}).`;
  if (!ran) {
    // A record can miss a run: its save failed, or the command took effect and
    // still reported an error.
    return {
      result: `review-cycle: recorded ${id} as misread, and it is taken back. No run of ${s.step} is recorded; if a command for it was tried, check whether it took effect, and tell the user.${kept}`,
    };
  }
  const line = `review-cycle: ${s.step} from "${s.quote}" ran on a misread of the user${isHard(s.step) ? ', and cannot be undone' : ''}.`;
  $.ui.toast(line);
  return { result: `${line} Tell the user what ran, and what undoing it would take.${kept}` };
}

export function onConsentMisreadError(
  _$: $,
  e: Input<MisreadHook>,
  next: NextOf<MisreadHook> & Caught,
): ReturnType<CatchHandler<MisreadHook>> {
  if (next.called) return next(e);
  return { result: `review-cycle: nothing recorded (${next.error.message ?? next.error.kind})` };
}

// The consent section of the status tool.
export async function consentStatus($: $): Promise<Record<string, unknown>> {
  const standing = publishState.grants.map((g) => ({
    id: g.id,
    step: g.step,
    quote: g.quote,
    targets: g.targets,
    held: g.held,
    commented: g.commented === true,
    pushed: g.pushed === true,
  }));
  let tally: Tally | null = null;
  let unread: string | null = null;
  try {
    const root = await ensureRoot($);
    if (root !== null) {
      tally = tallyOf(
        await within($, readConsent(storeOf($), root.common), 'reading grants'),
        await versionOf($),
      );
    }
  } catch (error) {
    unread = messageOf(error);
  }
  const error = recordError ?? unread;
  return {
    standing,
    tally,
    ...(error !== null && { error }),
    ...(unavailable !== null && { unavailable: `act_on is unavailable: ${unavailable}` }),
  };
}
