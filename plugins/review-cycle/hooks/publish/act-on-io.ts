// The act_on and consent_misread tools, and the standing grants they keep:
// which one a command is judged by, what is left of it once the command ran,
// and the record of each.

import type { MatchedHook } from 'claude-code';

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
  normal,
  quoteRefusal,
  refsFor,
  type Branches,
} from './act-on';
import { NO_GRANT } from './consent';
import {
  readConsent,
  tallyOf,
  writeConsent,
  type ConsentEntry,
  type Tally,
} from './consent-record';
import { SUBAGENT } from './judge';
import { keepPublish } from './keep';
import { offerOf, OFFER_STEPS, phraseOffer } from './offers';
import { fits, isSpent, spent, type StandingGrant, type Use } from './standing';
import { publishState } from './state';

type ActOnHook = MatchedHook<'tool.call', { tool: 'mcp__review-cycle__act_on' }>;
type MisreadHook = MatchedHook<'tool.call', { tool: 'mcp__review-cycle__consent_misread' }>;

// The most standing grants kept; the oldest goes first.
const STANDING_MAX = 20;

let granted = 0;
// This load's newest grant, which consent_misread takes when given no id.
let latest: StandingGrant | null = null;

export async function registerActOn($: $): Promise<void> {
  try {
    await $.tool.register({
      name: 'act_on',
      description:
        "Grants a step the user asked for in their latest message: a push, force-push, remote branch delete, pull request, merge, stack merge or push, release, approval, or a reply to a pull request's review. Quote the words of theirs that ask for it, verbatim, and name the step as the offer tool takes it. The quote must stand in their latest message; it, or the question they answered, must name the step's verb (and a force, delete or release by name) and its pull request, branch or version, except a push or pull request of the branch checked out. The grant stands across messages until the step has run, the user takes it back, or the session ends; cancel: true with a quote of their words takes back every standing grant.",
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
        'Records that a grant act_on gave was not what the user asked for, and takes it back if it still stands. Call it when the user says you misread them. With no id, the latest grant this session. Says whether a step it granted already ran, which you then tell the user.',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string', description: 'The grant id, as status lists it.' } },
      },
    });
  } catch {
    // Without the tools, only a yes to an offered question grants.
  }
}

// The standing grants a command may be judged by, newest first; none while a
// stop word holds them.
export function standingFor(use: Use): StandingGrant[] {
  if (publishState.suspended) return [];
  return publishState.grants.filter((g) => fits(g, use)).toReversed();
}

// After a command a standing grant covered has run: what is left of the grant.
export function spendGrant($: $, s: StandingGrant, use: Use): void {
  const left = spent(s.grant, use);
  publishState.grants = publishState.grants.flatMap((g) => {
    if (g.id !== s.id) return [g];
    return isSpent(left) ? [] : [{ ...g, grant: left }];
  });
  void keepPublish($);
  void record($, s, { ran: true });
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

async function record(
  $: $,
  s: StandingGrant,
  outcome: Pick<ConsentEntry, 'ran' | 'misread'>,
): Promise<void> {
  try {
    const root = await ensureRoot($);
    if (root === null) return;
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
  } catch (error) {
    $.ui.toast(`review-cycle could not record a grant: ${messageOf(error)}`);
  }
}

// The branch checked out and the names a default branch goes by here; a
// branch git cannot read is none, so nothing goes unnamed on it.
async function branchesOf($: $): Promise<Branches> {
  const defaults = ['main', 'master'];
  try {
    const heads = await run($, [
      'git',
      'for-each-ref',
      '--format=%(symref)',
      'refs/remotes/*/HEAD',
    ]);
    if (heads.exitCode === 0) {
      for (const line of heads.stdout.split('\n')) {
        const name = /^refs\/remotes\/[^/]+\/(.+)$/.exec(line.trim())?.[1];
        if (name !== undefined) defaults.push(name);
      }
    }
    const r = await run($, ['git', 'symbolic-ref', '--quiet', '--short', 'HEAD']);
    const current = r.exitCode === 0 ? r.stdout.trim() || null : null;
    return { current: heads.exitCode === 0 ? current : null, defaults };
  } catch {
    return { current: null, defaults };
  }
}

export async function onActOn(
  $: $,
  e: Input<ActOnHook>,
  _next: NextOf<ActOnHook>,
): Promise<Output<ActOnHook>> {
  if (e.agentId) return { result: `review-cycle: ${SUBAGENT}` };
  const input = e as { quote?: unknown; cancel?: unknown };
  const quote = typeof input.quote === 'string' ? input.quote : '';
  const said = publishState.said;
  if (input.cancel === true) {
    const why = quoteRefusal(quote, said);
    if (why !== null) return { result: `review-cycle: nothing taken back: ${why}.` };
    const dropped = publishState.grants.length;
    publishState.grants = [];
    publishState.suspended = false;
    publishState.answer = { ...publishState.answer, grant: NO_GRANT };
    void keepPublish($);
    const line = `review-cycle: took back ${dropped === 1 ? 'the standing grant' : `${dropped} standing grants`} on "${normal(quote)}"`;
    $.ui.log(line);
    return { result: line };
  }
  const c = offerOf(e);
  if ('error' in c) return { result: `review-cycle: nothing granted: ${c.error}` };
  const why = actOnRefusal(c.offer, quote, said, await branchesOf($));
  if (why !== null) return { result: `review-cycle: nothing granted: ${why}.` };
  const id = `${STORE_TAG}.${++granted}`;
  const at = await $.clock.now();
  const s: StandingGrant = {
    id,
    record: entryName(at, id),
    step: c.offer.step,
    grant: grantFor(c.offer),
    refs: refsFor(c.offer),
    quote: normal(quote),
    at,
  };
  publishState.grants = [...publishState.grants, s].slice(-STANDING_MAX);
  publishState.suspended = false;
  latest = s;
  void keepPublish($);
  void record($, s, { ran: false });
  const asked = phraseOffer(c.offer).replace(/\?$/, '');
  const line = `review-cycle: ${asked.charAt(0).toLowerCase()}${asked.slice(1)} granted by "${s.quote}" (${id})`;
  $.ui.log(line);
  return { result: line };
}

export async function onConsentMisread(
  $: $,
  e: Input<MisreadHook>,
  _next: NextOf<MisreadHook>,
): Promise<Output<MisreadHook>> {
  if (e.agentId) return { result: `review-cycle: ${SUBAGENT}` };
  const asked = (e as { id?: unknown }).id;
  const id = typeof asked === 'string' ? asked : latest?.id;
  if (id === undefined)
    return { result: 'review-cycle: no grant to mark; pass its id from status.' };
  const standing = publishState.grants.find((g) => g.id === id);
  let s: StandingGrant | null = standing ?? (latest?.id === id ? latest : null);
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
        quote: entry.quote,
        at: entry.at,
      };
    }
  } catch (error) {
    return { result: `review-cycle: could not read the grants it recorded (${messageOf(error)}).` };
  }
  if (s === null) return { result: `review-cycle: no grant ${id} is recorded.` };
  publishState.grants = publishState.grants.filter((g) => g.id !== id);
  void keepPublish($);
  const misread = ran ? 'hard' : 'easy';
  await record($, s, { ran, misread });
  if (!ran) {
    return {
      result: `review-cycle: recorded ${id} as misread; nothing it granted ran, and it is taken back.`,
    };
  }
  const line = `review-cycle: ${s.step} from "${s.quote}" ran on a misread of the user${isHard(s.step) ? ', and cannot be undone' : ''}.`;
  $.ui.toast(line);
  return { result: `${line} Tell the user what ran, and what undoing it would take.` };
}

// The consent section of the status tool.
export async function consentStatus($: $): Promise<Record<string, unknown>> {
  const standing = publishState.grants.map((g) => ({
    id: g.id,
    step: g.step,
    quote: g.quote,
    refs: g.refs,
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
  return {
    standing,
    suspended: publishState.suspended,
    tally,
    ...(unread !== null && { error: unread }),
  };
}
