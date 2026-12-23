import {
  atom,
  read,
  update,
  type EngineInterface,
  type HookStream,
  type ProcessSpawnChunk,
  type ProcessSpawnResult,
  type PromptOrigin,
  type PromptSubmitInput,
  type Register,
  type Timer,
} from 'claude-code';

import type { Held, Pull, Stack, Watch, Workflow } from '../types';
import {
  attemptArgs,
  estimateArgs,
  parseAttemptStart,
  parseEstimate,
  parsePull,
  parsePush,
  parseQuota,
  parseStack,
  parseTrunk,
  pullArgs,
  pushArgs,
  stackArgs,
  trunkArgs,
  viewArgs,
  type Quota,
} from './github';
import { configured, loadedRung, mergesUnasked } from './ladder';
import { downAfter, dueOf, isMovingOf, keptOf, type Down } from './pacing';
import { at } from './read';
import {
  closedOf,
  endOf,
  givenUpOf,
  idOf,
  isSame,
  judgedOf,
  nameOf,
  savedAfter,
  type Outcome,
  type Saving,
} from './saving';
import {
  endedOf,
  eventOf,
  isRepeat,
  isStreamable,
  isAttachLine,
  linesOf,
  listenArgs,
  PULL_RETRY_MS,
} from './streams';
import {
  answerOf,
  matchesOf,
  numberOf,
  textOf,
  toolInputOf,
  TOOLS,
  WILL_ASK,
  type ToolInput,
} from './tools';
import {
  changesStacks,
  createdPull,
  orderedOf,
  submittedPulls,
  mergedPullOf,
  mergingPull,
  viewedPull,
  pushedBranches,
  pushedPull,
  belowOf,
  errorLine,
  followTrunk,
  layeredOf,
  needsStack,
  needsTrunk,
  estimateKey,
  rerunKey,
  lineOf,
  movesPulls,
  isMergeFresh,
  isReleasePull,
  isNetworkError,
  isRateLimited,
  isTimedOut,
  OFFLINE_TELL_MS,
  pauseOf,
  untilText,
  labelOf,
  settingsOf,
  tellsOf,
  verdictOf,
  noticeOf,
  WAKE_RULES,
  heldWith,
  heldNewsOf,
  isAskable,
  isToldReady,
  savedOf,
  entryOf,
  prunedOf,
  SESSION_PREFIX,
  SESSIONS_KEPT,
  contextOf,
  suggestionOf,
  type Merging,
  type Pause,
  type Segment,
  type Target,
} from './watch';

type $ = EngineInterface;

const watches = atom({ plugin: 'pr-watch', key: 'watches' } as const, []);
const estimates = atom({ plugin: 'pr-watch', key: 'estimates' } as const, {});
const clock = atom({ plugin: 'pr-watch', key: 'now' } as const, 0);
// A plugin's prompt waits out the turn, so a ready pull request merged in it
// would arrive stale: news is held until the turn ends.
const turn = atom({ plugin: 'pr-watch', key: 'turn' } as const, { isTurning: false, held: [] });
// Merges Claude ran, whose passed checks are no news to it.
const ownMerges = atom({ plugin: 'pr-watch', key: 'ownMerges' } as const, []);
// Pull requests Claude opened, whose merge it asks about once ready.
const ownPulls = atom({ plugin: 'pr-watch', key: 'ownPulls' } as const, []);
// Watches whose ready line and passed checks wake Claude, as it asked.
const wakeAsked = atom({ plugin: 'pr-watch', key: 'wakeAsked' } as const, []);
// A ready pull request Claude would need asking to merge, passed checks and
// news of nothing wrong wait for the person's next prompt rather than waking Claude.
const quiet = atom({ plugin: 'pr-watch', key: 'quiet' } as const, []);
// The session id whose saved watches were restored; a resume starts it over.
const restored = atom({ plugin: 'pr-watch', key: 'restored' } as const, null);

const TICK_MS = 1000;
const ESTIMATE_RETRY_MS = 60_000;
const VIEW_TIMEOUT_MS = 10_000;
// A prompt waits on this read, so it is kept short.
const PROMPT_VIEW_TIMEOUT_MS = 3000;
// The prompts the person sent, whose turn may carry kept news.
const PERSON = new Set<PromptOrigin['kind']>(['composer', 'bridge', 'sdk']);
const busy = new Set<string>();
// Layers to read at the next tick, above one whose line changed; apart from
// the watch, so a read in flight cannot clear the mark.
const restack = new Set<string>();
// When each watch was last read, kept here too so a read whose result could
// not be saved still waits out its delay.
const tried = new Map<string, number>();
// When each unanswered length was last asked for, by estimate key.
const asked = new Map<string, number>();
// The GraphQL quota each host's latest read reported.
const quota = new Map<string, Quota>();
// Each rate-limited host's pause, kept after it ends until a read succeeds, so
// a limit hit again waits longer.
const paused = new Map<string, Pause>();
// Hosts gh could not reach: one read probes each until it answers.
const unreachable = new Map<string, Down>();

// Finished runs a length was learned after, so each one re-learns it once.
const learnedAfter = new Set<string>();
// After Claude pushes, merges or starts a run, a watch last read before
// pushedAt is read at once, and every watch every BURST_MS until burstUntil:
// GitHub starts the new runs a few seconds later.
const BURST_FOR_MS = 60_000;
let pushedAt = 0;
let burstUntil = 0;
// When Claude last ran a `gh stack` command that can change a stack.
let stacksChangedAt = 0;
let poller: Timer | undefined;
let isTickFailing = false;
let isSaveFailing = false;
let isSettingsFailing = false;
let isStoreFailing = false;
// A store that failed is not tried again before this, so a broken one is not
// read every second.
const STORE_RETRY_MS = 30_000;
let storeRetryAt = 0;
// What `remember` last saved, so an unchanged list writes nothing.
let lastRemembered: string | null = null;
// The watch ids the last tick saw, so its sweep of wakes drops only those gone since.
let lastLive = new Set<string>();
// From /config; a change there reloads the module with the new values.
let config = { isAwake: true, tells: tellsOf('checks and comments', 'never') };

const woken = new Set<string>();
// A reload kills every listener; the next tick starts them again.
type Spawned = HookStream<ProcessSpawnChunk, ProcessSpawnResult>;
// `stream` is null until the spawn starts.
type Listener = { stream: Spawned | null; isAttached: boolean };
const listeners = new Map<string, Listener>();
// Streams whose stop was refused, by stream, so a later listener for the same
// pull request touches no retry of an earlier one; tried again each tick.
const stopping = new Map<Spawned, string>();
// With `why`, the pull request polls until `until`; without, it restarts then.
const waits = new Map<string, { until: number; earlyExits: number; why?: string }>();
let accountPolls: { until: number; why: string } | null = null;

function errorText(error: unknown): string {
  return errorLine(error instanceof Error ? error.message : String(error));
}

// What `change` gave beside the list from its last run: `update` runs it again
// after a write it lost. The engine reads which atom an update names from the
// call itself, so this takes no atom.
async function writeWatches<O>(
  $: $,
  change: (all: Watch[]) => { value: Watch[]; out: O },
): Promise<O> {
  let last: { out: O } | undefined;
  await update($, watches, (value) => {
    const r = change(value);
    last = { out: r.out };
    return r.value;
  });
  if (!last) throw new Error('the store wrote without reading');
  return last.out;
}

// Not awaited: a plugin's prompt runs once the session is idle, so the news
// waits for any turn in progress rather than holding up the poll. The engine
// drops one too, as while a Stop stands, and only logs why.
function wake($: $, h: Held): void {
  Promise.resolve()
    .then(async () => {
      const r = await $.prompt.submit({ text: noticeOf(h.news, h.ready) });
      if (r.drop !== undefined) throw new Error(r.drop);
    })
    .catch(async (error: unknown) => {
      const then = (await keep($, h)) ? 'so your next message will' : 'and its news is lost';
      $.ui.toast(`pr-watch could not tell Claude about ${h.label}, ${then}: ${errorText(error)}`);
    })
    // A toast that throws leaves nowhere to say so.
    .catch(() => null);
}

async function tell($: $, h: Held): Promise<void> {
  if (h.news.length === 0 && h.ready === null) return;
  if (!(await hold($, h))) await deliver($, h);
}

// Ready wakes Claude where it asked the watch tool to, or review-cycle lets it
// merge unasked (not a release pull request: that merge is the release); else
// it waits for the person's next prompt, decided as it is sent.
async function deliver($: $, h: Held): Promise<void> {
  let { ready } = h;
  if (ready !== null) {
    const asked = await read($, wakeAsked);
    const isWaking = h.isAsk === true || asked.includes(h.id);
    if (isWaking || (!h.isRelease && (await isMergeUnasked($)))) {
      await forgetReady($, h.id).catch((error) =>
        $.ui.toast(`pr-watch could not clear ${h.label}'s kept ready line: ${errorText(error)}`),
      );
    }
    // A ready line that cannot be kept wakes Claude instead of being lost; a
    // release's is dropped, its toast having told the person.
    else if ((await keep($, { ...h, news: [] })) || h.isRelease) ready = null;
  }
  if (h.news.length === 0 && ready === null) return;
  // A turn that started while the settings were read holds it like any other.
  if (!(await hold($, { ...h, ready }))) wake($, { ...h, ready });
}

// Settings that cannot be read leave the merge asked, as no review-cycle does.
async function isMergeUnasked($: $): Promise<boolean> {
  try {
    const of = async (source: 'project' | 'local') => {
      const settings = await $.settings.read({ source });
      return configured(settings.pluginConfigs);
    };
    const user = loadedRung(await $.config.list());
    const asked =
      user !== null &&
      mergesUnasked({ user, project: await of('project'), local: await of('local') });
    isSettingsFailing = false;
    return asked;
  } catch (error) {
    if (!isSettingsFailing) {
      $.ui.toast(
        `pr-watch could not read review-cycle's stop-before, so a ready pull request waits for your next message: ${errorText(error)}`,
      );
    }
    isSettingsFailing = true;
    return false;
  }
}

// Whether the news is kept; a failure is said, so the caller can send it instead.
async function keep($: $, h: Held): Promise<boolean> {
  if (h.news.length === 0 && h.ready === null && !h.clean?.length) return true;
  try {
    await update($, quiet, (all) => {
      const was = all.find((x) => x.id === h.id);
      return [...all.filter((x) => x.id !== h.id), was ? heldWith(was, h) : h];
    });
  } catch (error) {
    $.ui.toast(
      `pr-watch could not keep ${h.label}'s news for your next message: ${errorText(error)}`,
    );
    return false;
  }
  if (h.ready !== null) {
    await suggest($).catch((error) =>
      $.ui.toast(`pr-watch could not suggest merging ${h.label}: ${errorText(error)}`),
    );
  }
  return true;
}

// A ready line Claude is woken for is not told again with the next message.
async function forgetReady($: $, id: string): Promise<void> {
  await update($, quiet, (all) =>
    all.flatMap((x) => {
      if (x.id !== id) return [x];
      return x.news.length > 0 || x.clean?.length ? [{ ...x, ready: null }] : [];
    }),
  );
}

// Shows only between turns; a ready line held through one is kept as it ends.
async function suggest($: $): Promise<void> {
  const { isTurning } = await read($, turn);
  if (isTurning) return;
  const text = suggestionOf(await read($, quiet));
  if (text === null) return;
  // A suggestion is a convenience: one with nowhere to show is let go.
  try {
    const settings: { promptSuggestionEnabled?: unknown } = await $.settings.read();
    if (settings.promptSuggestionEnabled === false) return;
    await $.prompt.suggest({ text });
  } catch {
    // Headless, or the settings unreadable.
  }
}

// The ready line stands while GitHub still has the pull request open and the
// watch is still watched and its latest read found it ready. The saved watch is
// read after GitHub, so a read during it counts.
// An ask stands only while nothing runs or has failed on it, too.
async function isStillReady($: $, h: Held, timeoutMs: number): Promise<boolean> {
  const isStillOpen = await isOpen($, h.url, timeoutMs);
  const all = await read($, watches);
  const w = all.find((x) => idOf(x) === h.id);
  if (!isStillOpen || w === undefined || !isToldReady(w)) return false;
  return h.isAsk !== true || (w.pull !== undefined && isAskable(w.pull));
}

// The kept news a person's prompt carries to Claude, taken in one write so two
// prompts cannot both carry it, and how to put it back if the prompt is dropped.
async function quietContext(
  $: $,
  e: Pick<PromptSubmitInput, 'origin' | 'command'>,
): Promise<{ text: string | null; restore: () => Promise<void> } | null> {
  if (!PERSON.has(e.origin.kind) || e.command !== undefined || !config.isAwake) return null;
  // Read first, so a prompt with nothing kept writes nothing a refusing store would toast.
  const waiting = await read($, quiet);
  if (waiting.length === 0) return null;
  let taken: readonly Held[] = [];
  await update($, quiet, (all) => {
    taken = all;
    return all.length === 0 ? all : [];
  });
  if (taken.length === 0) return null;
  const restore = async () => {
    await update($, quiet, (all) => [
      ...taken.filter((q) => !all.some((x) => x.id === q.id)),
      ...all.map((x) => {
        const was = taken.find((q) => q.id === x.id);
        return was ? heldWith(was, x) : x;
      }),
    ]);
  };
  try {
    const current = await Promise.all(
      taken.map(async (q) =>
        q.ready === null || (await isStillReady($, q, PROMPT_VIEW_TIMEOUT_MS))
          ? q
          : { ...q, ready: null },
      ),
    );
    const all = await read($, watches);
    const fresh = current.map((q) => {
      const w = all.find((x) => idOf(x) === q.id);
      return { ...q, news: heldNewsOf(q, w) };
    });
    return { text: contextOf(fresh), restore };
  } catch (error) {
    // Said apart, so the caller's toast keeps the error that stopped the prompt.
    await restore().catch((restoreError) =>
      $.ui.toast(`pr-watch lost the news it took for your prompt: ${errorText(restoreError)}`),
    );
    throw error;
  }
}

// Decided in the same write, so a turn ending meanwhile cannot strand it.
async function hold($: $, h: Held): Promise<boolean> {
  let isHeld = false;
  await update($, turn, (t) => {
    isHeld = t.isTurning;
    if (!isHeld) return t;
    const was = t.held.find((x) => x.id === h.id);
    return { ...t, held: [...t.held.filter((x) => x.id !== h.id), was ? heldWith(was, h) : h] };
  });
  return isHeld;
}

// A failed read leaves the pull request as last read: open, so still ready.
async function isOpen($: $, url: string, timeoutMs = VIEW_TIMEOUT_MS): Promise<boolean> {
  try {
    const r = await $.process.run(viewArgs(url, null), { timeoutMs });
    const state = r.exitCode === 0 ? viewedPull(r.stdout)?.state : undefined;
    return state === undefined || state === 'OPEN';
  } catch {
    return true;
  }
}

// Not awaited, so the turn's end waits on no gh call.
function releaseHeld($: $): void {
  void release($).catch((error) =>
    $.ui.toast(`pr-watch could not send the news it held: ${errorText(error)}`),
  );
}

// Each watch's news at once, so one slow read delays only its own.
async function release($: $): Promise<void> {
  const { held } = await read($, turn);
  await Promise.all(held.map(({ id }) => releaseOne($, id)));
}

async function releaseOne($: $, id: string): Promise<void> {
  const { held } = await read($, turn);
  const seen = held.find((x) => x.id === id);
  if (!seen) return;
  const isStale = seen.ready !== null && !(await isStillReady($, seen, VIEW_TIMEOUT_MS));
  // Taken only now: a reload during the read leaves it held, news held for it
  // meanwhile joins this notice, and a turn started meanwhile keeps it.
  let h: Held | undefined;
  await update($, turn, (t) => {
    h = t.isTurning ? undefined : t.held.find((x) => x.id === id);
    return h ? { ...t, held: t.held.filter((x) => x.id !== id) } : t;
  });
  if (!h) return;
  const all = await read($, watches);
  const news = heldNewsOf(
    h,
    all.find((x) => idOf(x) === id),
  );
  await deliver($, { ...h, news, ready: isStale ? null : h.ready });
}

// An unknown length that cannot be learned or kept is asked again after the
// retry delay, the run drawing no bar meanwhile. A known one is asked again
// once per finished run, and kept when that answer is missing or says none.
async function learnEstimates($: $, w: Watch, now: number): Promise<void> {
  let known: Record<string, number>;
  try {
    known = await read($, estimates);
  } catch {
    return;
  }
  // Only the workflow the line draws shows a re-run's clock.
  const v = w.pull ? verdictOf(w.pull, known, w.host, now) : null;
  const drawn = v?.kind === 'running' || v?.kind === 'merged-running' ? v.gate : null;
  if (drawn?.isRerun) await learnRerunStart($, w, drawn, known, now);
  for (const flow of [...(w.pull?.workflows ?? []), ...(w.pull?.mergeRuns?.workflows ?? [])]) {
    const key = estimateKey(w.host, flow.id);
    const run = flow.status === 'done' ? JSON.stringify([key, flow.url, flow.attempt]) : null;
    const isKnown = known[key] !== undefined;
    if (isKnown) {
      if (run === null || learnedAfter.has(run)) continue;
      learnedAfter.add(run);
    } else if (now - (asked.get(key) ?? -Infinity) < ESTIMATE_RETRY_MS) {
      continue;
    }
    asked.set(key, now);
    try {
      const r = await $.process.run(estimateArgs(w.host, w.repo, flow.id), {
        timeoutMs: VIEW_TIMEOUT_MS,
      });
      const ms = r.exitCode === 0 ? parseEstimate(r.stdout) : null;
      if (ms === null || (ms === 0 && isKnown)) continue;
      await update($, estimates, (all) => ({ ...all, [key]: ms }));
      asked.delete(key);
      if (run !== null) learnedAfter.add(run);
    } catch {
      continue;
    }
  }
}

// Asked once per attempt, and again after the retry delay when that fails,
// until GitHub refuses it; the line says `re-run` without a clock meanwhile.
async function learnRerunStart(
  $: $,
  w: Watch,
  flow: Workflow,
  known: Record<string, number>,
  now: number,
): Promise<void> {
  if (flow.runId === undefined) return;
  const key = rerunKey(w.host, flow.runId, flow.attempt);
  if (known[key] !== undefined || now - (asked.get(key) ?? -Infinity) < ESTIMATE_RETRY_MS) return;
  asked.set(key, now);
  try {
    const r = await $.process.run(attemptArgs(w.host, w.repo, flow.runId, flow.attempt), {
      timeoutMs: VIEW_TIMEOUT_MS,
    });
    // The run is gone, or the token cannot read Actions: asking again will not
    // help. A rate limit is a 403 too, but it lifts.
    if (r.exitCode !== 0 && /HTTP 40[34]\b/.test(r.stderr) && !isRateLimited(r.stdout, r.stderr)) {
      asked.set(key, Infinity);
      return;
    }
    const start = r.exitCode === 0 ? parseAttemptStart(r.stdout) : null;
    if (start === null) return;
    await update($, estimates, (all) => ({ ...all, [key]: start }));
    asked.delete(key);
  } catch {
    // Left for the retry delay, as an estimate is.
  }
}

class Offline extends Error {}

class RateLimited extends Error {
  constructor(readonly until: number) {
    super(`rate limited until ${untilText(until)}`);
  }
}

// gh exits non-zero when GraphQL reports any error, even beside usable data.
async function readGh<T>(
  $: $,
  host: string,
  argv: string[],
  parse: (stdout: string) => T,
): Promise<T> {
  const before = paused.get(host);
  if (before && (await $.clock.now()) < before.until) {
    throw new RateLimited(before.until);
  }
  const r = await $.process.run(argv).catch((error: unknown) => {
    if (isTimedOut(errorText(error))) throw new Offline(errorText(error), { cause: error });
    throw error;
  });
  const left = parseQuota(r.stdout);
  const was = quota.get(host);
  // Reads finish out of order: within one reset window, the lowest count is the latest.
  const isStale = was?.resetAt === left?.resetAt && (was?.remaining ?? 0) < (left?.remaining ?? 0);
  if (left && !isStale) quota.set(host, left);
  if (r.exitCode !== 0 && isRateLimited(r.stdout, r.stderr)) {
    const now = await $.clock.now();
    // Reads limited together pause once, rather than each doubling the wait.
    const current = paused.get(host);
    const pause = current && current !== before ? current : pauseOf(quota.get(host), current, now);
    paused.set(host, pause);
    throw new RateLimited(pause.until);
  }
  try {
    return parse(r.stdout);
  } catch (error) {
    if (r.exitCode === 0) throw error;
    if (isNetworkError(r.stderr)) throw new Offline(r.stderr.trim(), { cause: error });
    throw new Error(r.stderr.trim() || `gh exited ${r.exitCode}`, { cause: error });
  }
}

type Read = { kind: 'pull'; pull: Pull } | { kind: 'handoff'; to: Watch } | { kind: 'gone' };

// A push whose branch heads an open pull request hands its line to that PR.
async function readWatch($: $, w: Watch): Promise<Read> {
  if (!w.push) {
    const readPull = (isMerged: boolean) =>
      readGh($, w.host, pullArgs(w.host, w.repo, w.number, isMerged), parsePull);
    // Until a read says it merged, read the open variant; on the read that
    // first finds it merged, read again for the merge commit's runs.
    const wasMerged = w.pull?.state === 'MERGED';
    const pull = await readPull(wasMerged);
    const askedAt = await $.clock.now();
    // A stack kept from before a module reload is asked again once.
    stacksChangedAt ||= askedAt - 1;
    const isMerged = pull.state === 'MERGED';
    const isAsked = needsStack(w.pull, isMerged, askedAt, stacksChangedAt);
    const answer = isAsked ? await stackOf($, w) : undefined;
    const layered = layeredOf(w.pull, answer, isMerged, askedAt);
    if (pull.state !== 'MERGED') {
      const open = { ...pull, ...layered };
      const below = belowOf(w, open, await read($, watches), await read($, estimates));
      return { kind: 'pull', pull: below ? { ...open, below } : open };
    }
    let merged = pull;
    if (!wasMerged) {
      try {
        merged = await readPull(true);
      } catch (error) {
        // Just merged, it shows as waiting on checks while the next read asks for
        // them. Older, it would read as closed and leave, so the failure is said.
        if (error instanceof RateLimited || !isMergeFresh(pull, await $.clock.now())) throw error;
        merged = { ...pull, workflows: [], mergeRuns: null };
      }
    }
    const { stack } = layered;
    const trunk = stack === undefined ? undefined : (stack?.trunk ?? null);
    const onTrunk = { ...merged, ...layered, base: trunk ?? merged.base };
    // Until the stacks API answers, the base may be the layer below, whose
    // history never holds the merge commit.
    if (trunk === undefined || !needsTrunk(onTrunk, await $.clock.now())) {
      return { kind: 'pull', pull: onTrunk };
    }
    try {
      const commits = await readGh($, w.host, trunkArgs(w.host, w.repo, onTrunk.base), parseTrunk);
      return { kind: 'pull', pull: followTrunk(onTrunk, commits) };
    } catch (error) {
      // The merge commit's own runs, a failure among them, stand; with none,
      // the line would read as closed and leave. A rate limit has already
      // paused the host for the next read.
      if ((onTrunk.mergeRuns?.workflows.length ?? 0) === 0) throw error;
      return { kind: 'pull', pull: onTrunk };
    }
  }
  const { branch, pushedAt } = w.push;
  const pushed = await readGh($, w.host, pushArgs(w.host, w.repo, branch), parsePush);
  if (pushed.kind === 'gone') return pushed;
  if (pushed.kind === 'pr') {
    const { repo, number } = pushed;
    const url = pushed.url ?? `https://${w.host}/${repo}/pull/${number}`;
    return { kind: 'handoff', to: { host: w.host, repo, number, url, checkedAt: 0 } };
  }
  return { kind: 'pull', pull: pushedPull(branch, pushedAt, pushed.runs) };
}

// Null in no stack, 'unreadable' without the stacks API or access to it, and
// undefined when GitHub did not say. REST, so its rate limit pauses no GraphQL read.
async function stackOf($: $, w: Watch): Promise<Stack | null | 'unreadable' | undefined> {
  const now = await $.clock.now();
  const key = `${w.host}/stack/${w.repo}#${w.number}`;
  const pause = paused.get(w.host);
  if ((pause && now < pause.until) || now - (asked.get(key) ?? -Infinity) < ESTIMATE_RETRY_MS) {
    return undefined;
  }
  asked.set(key, now);
  try {
    const r = await $.process.run(stackArgs(w.host, w.repo, w.number), {
      timeoutMs: VIEW_TIMEOUT_MS,
    });
    if (r.exitCode !== 0) {
      // No stacks API, or a token that may not read it; a rate limit is a 403 too.
      const isMissing = /HTTP 40[34]\b/.test(r.stderr) && !isRateLimited(r.stdout, r.stderr);
      return isMissing ? 'unreadable' : undefined;
    }
    const stack = parseStack(r.stdout);
    asked.delete(key);
    return stack;
  } catch {
    return undefined;
  }
}

// What a read leaves for a caller that tells it itself: its news, whether it
// found the pull request closed, and why it could not finish.
type Kept = { news: string | null; isClosed?: boolean; error?: string };

async function refresh($: $, target: Watch, now: number, kept?: Kept): Promise<void> {
  const id = idOf(target);
  busy.add(id);
  restack.delete(id);
  woken.delete(id);
  tried.set(id, now);
  try {
    const pause = paused.get(target.host);
    // A read that began before another read paused the host still waits it out.
    const pausedUntil = async () => {
      const until = paused.get(target.host)?.until;
      return until !== undefined && (await $.clock.now()) < until ? until : undefined;
    };
    let outcome: Outcome;
    try {
      const read = await readWatch($, target);
      // Only a whole read that began after the pause was set shows the limit
      // lifted: a merged pull request's second read may still be refused.
      if (paused.get(target.host) === pause) paused.delete(target.host);
      unreachable.delete(target.host);
      outcome = read.kind === 'pull' ? { ...read, limitedUntil: await pausedUntil() } : read;
    } catch (error) {
      if (!(error instanceof Offline)) unreachable.delete(target.host);
      if (error instanceof RateLimited) {
        outcome = { kind: 'limited', until: error.until };
      } else if (error instanceof Offline) {
        const why = errorText(error);
        // Read after the clock: a read that answered meanwhile ended the outage.
        const at = await $.clock.now();
        const down = downAfter(unreachable.get(target.host), at, why);
        unreachable.set(target.host, down);
        if (kept) kept.error = `GitHub could not be reached (${why}); pr-watch keeps trying`;
        outcome = { kind: 'offline', count: down.count, limitedUntil: await pausedUntil() };
      } else {
        outcome = { kind: 'error', why: errorText(error), limitedUntil: await pausedUntil() };
      }
    }
    const end = endOf(target, outcome, now);
    let saving: Saving;
    let last: string | null = null;
    if (end.kind === 'read') {
      // Only a read that answered is judged; a limited one keeps the last good state.
      const verdict = verdictOf(end.next.pull, await read($, estimates), target.host, now);
      if (kept) kept.isClosed = verdict.kind === 'closed';
      if (verdict.kind === 'closed') {
        saving = { kind: 'closed' };
        const asked = await read($, wakeAsked);
        if (config.isAwake && asked.includes(id)) last = closedOf(end.next);
      } else {
        const seen = { merged: await read($, ownMerges), asked: await read($, wakeAsked) };
        saving = { kind: 'judged', ...judgedOf(target, end.next, verdict, now, seen) };
      }
    } else saving = end;
    const {
      isSaved,
      woke,
      restack: above,
    } = await writeWatches($, (all) => {
      const saved = savedAfter(all, target, saving, config);
      return { value: saved.list, out: saved };
    });
    isSaveFailing = false;
    if (saving.kind === 'gone' || saving.kind === 'handoff') return;
    for (const layer of above) restack.add(layer);
    const judged = saving.kind === 'judged' ? saving.judged : null;
    const next = saving.kind === 'closed' ? target : saving.next;
    // Only once the line says it, so a lost save does not toast or wake again.
    const toast = judged?.moved?.toast;
    if (toast && isSaved) {
      $.ui.toast(toast.text);
      if (toast.isUrgent) void $.ui.notify(toast.text).catch(() => null);
    }
    const isGivenUp = saving.kind === 'given-up';
    if (isGivenUp && isSaved) {
      $.ui.toast(`pr-watch stopped watching ${labelOf(next)}: ${next.error}`);
      // A tool's caller is told in its answer, whatever /config says.
      if (kept || config.isAwake) last = givenUpOf(next);
    }
    const found = config.isAwake ? (woke?.text ?? null) : null;
    const news = last === null ? found : noticeOf([last], null);
    const ask = config.isAwake ? (woke?.ask ?? null) : null;
    if ((news || ask) && isSaved) {
      const isRelease = next.pull !== undefined && isReleasePull(next.pull);
      const at = { id: idOf(next), label: labelOf(next), url: next.url, isRelease };
      if (kept) {
        if (news) kept.news = news;
      } else if (last !== null) wake($, { ...at, news: [last], ready: null });
      else if (woke) {
        const { news: lines, kinds, passed, clean } = woke;
        // Claude asks about a merge it would need asking for, of a pull request
        // it opened. The ask travels as the ready line it stands in for, so a
        // turn's end checks it is still ready and it replaces one held earlier.
        const own = ask === null ? [] : await read($, ownPulls);
        const isAsk = own.includes(at.id) && !judged?.isWakeAsked && !(await isMergeUnasked($));
        const h = isAsk ? { ...at, isAsk } : at;
        const ready = isAsk ? ask : woke.ready;
        if (judged?.isWakeAsked) await tell($, { ...h, news: [...lines, ...passed], kinds, ready });
        else {
          await tell($, { ...h, news: lines, kinds, ready });
          await keep($, { ...at, news: passed, ready: null });
        }
        // Told once whatever comes of it, so one that cannot be kept wakes Claude.
        if (clean.length > 0 && !(await keep($, { ...at, news: [], ready: null, clean }))) {
          await tell($, { ...at, news: clean, ready: null });
        }
      }
    }
    if (saving.kind === 'judged') await learnEstimates($, next, now);
  } catch (error) {
    // Kept on the line so the band says why; said once when even that fails.
    // The read itself succeeded or was caught above, so this is pr-watch's own,
    // counted so that one failing every time is retried less often.
    const why = errorText(error);
    if (kept) kept.error = why;
    // The read ran, so the line says a pause only while its host is still in one.
    const until = paused.get(target.host)?.until;
    const limitedUntil = until !== undefined && (await $.clock.now()) < until ? until : undefined;
    try {
      await update($, watches, (all) =>
        all.map((w) =>
          isSame(w, target)
            ? {
                ...w,
                error: `pr-watch failed: ${why}`,
                failures: (w.failures ?? 0) + 1,
                limitedUntil,
              }
            : w,
        ),
      );
    } catch {
      if (!isSaveFailing) $.ui.toast(`pr-watch could not save ${labelOf(target)}: ${why}`);
      isSaveFailing = true;
    }
  } finally {
    busy.delete(id);
  }
}

// One `gh event listen` for the pull request, until it ends or is stopped.
// Each event, and each attach, marks the line for a read at the next tick.
// `at`: the tick's time, for a failure that leaves no clock to read.
async function listen($: $, id: string, url: string, at: number): Promise<void> {
  // Reserved before any await, so a tick that overlaps this one starts no other.
  const self: Listener = { stream: null, isAttached: false };
  listeners.set(id, self);
  const seen = new Map<string, number>();
  const out = { rest: '' };
  const err = { rest: '', lines: [] as string[] };
  let failure: string | null = null;
  let exit: ProcessSpawnResult | null = null;
  let startedAt: number | null = null;
  try {
    startedAt = await $.clock.now();
    const stream = $.process.spawn({ argv: listenArgs(url) });
    self.stream = stream;
    // Stopped while it started.
    if (listeners.get(id) !== self) {
      stopStream($, id, stream);
      return;
    }
    for await (const { stream: pipe, text } of stream) {
      const buffer = pipe === 'stderr' ? err : out;
      const read = linesOf(buffer.rest, text);
      buffer.rest = read.rest;
      if (pipe === 'stderr') {
        for (const line of read.lines) {
          if (isAttachLine(line)) {
            self.isAttached = true;
            woken.add(id);
          } else err.lines = [...err.lines, line].slice(-3);
        }
        continue;
      }
      const now = await $.clock.now();
      for (const line of read.lines) {
        const e = eventOf(line);
        if (e && !isRepeat(seen, e, now)) woken.add(id);
      }
    }
    exit = await stream.result;
  } catch (error) {
    failure = errorText(error);
  }
  // Ended on its own, so a stop retry for it has nothing left to stop.
  if (self.stream !== null) stopping.delete(self.stream);
  if (listeners.get(id) !== self) return;
  // Read while it still holds the id, so no tick starts another meanwhile.
  try {
    const now = await $.clock.now();
    if (listeners.get(id) !== self) return;
    listeners.delete(id);
    const ended = endedOf({
      failure,
      lines: err.rest.trim() === '' ? err.lines : [...err.lines, err.rest],
      exit,
      ranMs: startedAt === null ? 0 : now - startedAt,
      isAttached: self.isAttached,
      earlyExits: waits.get(id)?.earlyExits ?? 0,
    });
    if (ended.kind === 'restart') {
      waits.set(id, { until: now + ended.after, earlyExits: ended.earlyExits });
    } else if (ended.scope === 'account') {
      accountPolls = { until: now + ended.after, why: ended.why };
    } else {
      waits.set(id, { until: now + ended.after, earlyExits: 0, why: ended.why });
    }
  } catch (error) {
    listenFailed(id, self, at, error);
  }
}

// A listener that failed in pr-watch's own code waits as a refused one does,
// so the next tick does not start it again. `self`: the listener, when known,
// so a newer one for the same pull request keeps its place.
function listenFailed(id: string, self: Listener | null, at: number, error: unknown): void {
  const holder = listeners.get(id);
  if (holder !== undefined && holder !== self) return;
  listeners.delete(id);
  const why = `pr-watch's event listener failed: ${errorText(error)}`;
  waits.set(id, { until: at + PULL_RETRY_MS, earlyExits: 0, why });
}

// Ends a listener's stream; one whose stop is refused is kept to try again.
function stopStream($: $, id: string, stream: Spawned): void {
  void stream.return({ code: null, signal: null }).then(
    () => stopping.delete(stream),
    (error) => {
      if (!stopping.has(stream)) {
        $.ui.log(`pr-watch could not stop the event stream for ${id}: ${errorText(error)}`);
      }
      stopping.set(stream, id);
    },
  );
}

// Starts a listener for each open pull request on the list that has none and
// is not waiting, and stops those whose line went or whose pull request closed.
async function syncStreams($: $, list: readonly Watch[]): Promise<void> {
  const now = await $.clock.now();
  if (accountPolls !== null && now >= accountPolls.until) accountPolls = null;
  const open = new Map(list.filter((w) => isStreamable(w)).map((w) => [idOf(w), w.url]));
  for (const [stream, id] of stopping) stopStream($, id, stream);
  for (const [id, l] of listeners) {
    if (open.has(id)) continue;
    listeners.delete(id);
    if (l.stream !== null) stopStream($, id, l.stream);
  }
  for (const id of waits.keys()) if (!open.has(id)) waits.delete(id);
  if (accountPolls !== null) return;
  for (const [id, url] of open) {
    if (listeners.has(id) || now < (waits.get(id)?.until ?? 0)) continue;
    void listen($, id, url, now).catch((error: unknown) => listenFailed(id, null, now, error));
  }
}

// How the line is woken, for the watches tool: by events, or by polling and
// why. A reason that holds for every line is said once, below them.
function streamNote(w: Watch): string {
  if (!isStreamable(w) || accountPolls !== null) return '';
  if (listeners.get(idOf(w))?.isAttached) return ' (events live)';
  const wait = waits.get(idOf(w));
  if (wait === undefined || listeners.has(idOf(w))) return '';
  return wait.why === undefined ? ' (events restarting)' : ` (polling: ${wait.why})`;
}

async function tick($: $): Promise<void> {
  const saved = await read($, watches);
  await remember($, saved);
  // A watch gone by any route takes its wake with it, so a later watch of the
  // same pull request starts quiet. Only one seen at the last tick counts as
  // gone, so a wake asked while this read was out is kept.
  const live = new Set(saved.map((w) => idOf(w)));
  const gone = [...lastLive].filter((id) => !live.has(id));
  lastLive = live;
  if (gone.length > 0) await update($, wakeAsked, (ids) => ids.filter((id) => !gone.includes(id)));
  // A host no line is on any more is forgotten, so a later outage starts afresh.
  for (const host of unreachable.keys()) {
    if (!saved.some((w) => w.host === host)) unreachable.delete(host);
  }
  await syncStreams($, saved);
  if (saved.length === 0) return;
  const now = await $.clock.now();
  const known = await read($, estimates);
  // Judged on the list as saved, so a push that replaced a watch since stays.
  const { list, unread } = await writeWatches($, (all) => {
    const kept = keptOf(all, now, known, { paused, unreachable });
    return { value: kept.isChanged ? kept.list : all, out: kept };
  });
  const stopped = new Set<string>();
  // A host or proxy that will never answer looks like a blip until someone is
  // told; said once the tick knows whether any line still waits on it.
  for (const [host, down] of unreachable) {
    if (down.isTold || now - down.since < OFFLINE_TELL_MS) continue;
    down.isTold = true;
    const isWaited = list.some((w) => w.host === host);
    if (!isWaited) stopped.add(host);
    const then = isWaited
      ? 'It keeps trying; unwatch a line with its × if the host or proxy is wrong.'
      : 'It stopped watching the lines waiting on it; watch them again once it answers.';
    $.ui.toast(`pr-watch cannot reach ${host}: ${down.why}. ${then}`);
  }
  for (const w of unread) {
    if (stopped.has(w.host)) continue;
    $.ui.toast(
      `pr-watch stopped watching ${nameOf(w)}: it could not reach ${w.host} to read it once.`,
    );
  }
  const pacing = { paused, unreachable, quota, busy, tried, restack, woken, pushedAt, burstUntil };
  for (const w of dueOf(list, now, known, pacing)) void refresh($, w, now);
  if (isMovingOf(list, known)) await update($, clock, () => now);
}

async function storeFailed($: $, what: string, error: unknown): Promise<void> {
  if (!isStoreFailing) $.ui.toast(`pr-watch could not ${what}: ${errorText(error)}`);
  isStoreFailing = true;
  storeRetryAt = (await $.clock.now()) + STORE_RETRY_MS;
}

// The pull requests watched, saved under the session's id whenever they
// change, so `claude --resume` can watch them again. Nothing is written for
// the session until its own saved watches are restored, so a failed restore
// does not overwrite them, and the list is saved from the next tick, which
// holds what the restore added; a session that never watched one saves
// nothing.
async function remember($: $, list: readonly Watch[]): Promise<void> {
  try {
    const now = await $.clock.now();
    if (now < storeRetryAt) return;
    const id = await $.session.id();
    if ((await read($, restored)) !== id) {
      await restore($, id);
      return;
    }
    const { held } = await read($, turn);
    const kept = await read($, quiet);
    const pending = {
      ready: new Set([...held, ...kept].filter((h) => h.ready !== null).map((h) => h.id)),
      passed: new Set(kept.filter((h) => h.news.length > 0).map((h) => h.id)),
    };
    const pulls = savedOf(list, pending, idOf);
    const text = JSON.stringify([id, pulls]);
    if (text === lastRemembered) return;
    const key = SESSION_PREFIX + id;
    if (pulls.length > 0 || (await $.store.get(key)) !== undefined) {
      await $.store.set(key, { at: now, pulls });
      await prune($);
    }
    lastRemembered = text;
    storeRecovered();
  } catch (error) {
    await storeFailed($, 'save its watches for a resume', error);
  }
}

function storeRecovered(): void {
  isStoreFailing = false;
  storeRetryAt = 0;
}

async function prune($: $): Promise<void> {
  const all = await $.store.keys();
  const keys = all.filter((k) => k.startsWith(SESSION_PREFIX));
  if (keys.length <= SESSIONS_KEPT) return;
  const entries = await Promise.all(keys.map(async (k) => [k, await $.store.get(k)] as const));
  for (const key of prunedOf(entries)) await $.store.delete(key);
}

// A fork gets a new id, fresh atoms and no session.start; $.session.id() still
// names the parent during its SessionStart (measured on 2.1.314). The copy is
// the parent's last save, up to a tick behind its list.
async function carryOver($: $, child: string): Promise<void> {
  try {
    const parent = await $.session.id();
    const key = SESSION_PREFIX + child;
    if ((await $.store.get(key)) !== undefined) return;
    const saved = await $.store.get(SESSION_PREFIX + parent);
    if (saved !== undefined) await $.store.set(key, saved);
  } catch (error) {
    // Once per fork, so no back-off: storeFailed's would hold up every later save.
    $.ui.toast(
      `pr-watch could not carry the session's watches into the branch: ${errorText(error)}`,
    );
  }
}

// A resumed session keeps its id, so it finds what it watched; a /branch finds
// what carryOver copied; a new one or a /clear does not. Each is read again at
// once, telling what changed while the session was away. Done once per
// session: `restored` outlives a reload of this module, so a reload brings
// back nothing the person unwatched.
async function restore($: $, id: string): Promise<void> {
  try {
    const { pulls, skipped } = entryOf(await $.store.get(SESSION_PREFIX + id));
    if (pulls.length > 0)
      await update($, watches, (all) => {
        const added: Watch[] = [];
        for (const p of pulls) {
          if (![...all, ...added].some((w) => idOf(w) === idOf(p)))
            added.push({ ...p, checkedAt: 0 });
        }
        return added.length === 0 ? all : [...all, ...added];
      });
    await update($, restored, () => id);
    storeRecovered();
    if (skipped > 0) {
      $.ui.toast(
        `pr-watch restored the session's watches but skipped ${skipped} it could not read`,
      );
    }
  } catch (error) {
    await storeFailed($, "restore the session's watches", error);
  }
}

// A poll that fails is said once, until one succeeds.
async function safeTick($: $): Promise<void> {
  try {
    await tick($);
    isTickFailing = false;
  } catch (error) {
    if (!isTickFailing) $.ui.toast(`pr-watch stopped updating: ${errorText(error)}`);
    isTickFailing = true;
  }
}

// Watches the pull request a merge named, unless something already does.
async function followMerge($: $, m: Merging, startedAt: number): Promise<void> {
  try {
    const r = await $.process.run(viewArgs(m.pull, m.repo), { timeoutMs: VIEW_TIMEOUT_MS });
    if (r.exitCode !== 0) throw new Error(r.stderr.trim() || `gh exited ${r.exitCode}`);
    const target = mergedPullOf(r.stdout, startedAt);
    if (target === 'stale') return;
    if (target === null) {
      throw new Error(
        `gh pr view named no pull request: ${r.stdout.trim().slice(0, 80) || '(empty)'}`,
      );
    }
    const id = idOf(target);
    // Not one GitHub merged later on --auto, which is news to Claude.
    if (viewedPull(r.stdout)?.state === 'MERGED') {
      await update($, ownMerges, (ids) => [...new Set([...ids, id])]);
    }
    await update($, watches, (all) =>
      all.some((w) => idOf(w) === id) ? all : [...all, { ...target, checkedAt: 0 }],
    );
  } catch (error) {
    $.ui.toast(`pr-watch could not follow the merge of ${m.pull}: ${errorText(error)}`);
  }
}

async function stop($: $, id: string): Promise<void> {
  await update($, watches, (all) => all.filter((w) => idOf(w) !== id));
  await forgetWake($, id);
}

// So a later watch of the same pull request starts quiet.
async function forgetWake($: $, id: string): Promise<void> {
  await update($, wakeAsked, (ids) => ids.filter((x) => x !== id));
}

// The pull request gh resolves a tool's input to, or why it cannot.
async function viewedTarget($: $, input: ToolInput): Promise<Target | string> {
  const r = await $.process.run(viewArgs(input.pull, input.repo), {
    timeoutMs: VIEW_TIMEOUT_MS,
  });
  if (r.exitCode !== 0) {
    const why = r.stderr.trim() ? errorText(r.stderr) : `gh exited ${r.exitCode}`;
    return `pr-watch could not read ${input.pull} with gh pr view: ${why}`;
  }
  const printed = r.stdout.trim().slice(0, 80) || '(empty)';
  return (
    viewedPull(r.stdout)?.target ??
    `pr-watch: gh pr view named no pull request for ${input.pull}: ${printed}`
  );
}

// Watches a pull request and answers with what it shows now. The news a first
// read finds goes in the answer: the host refuses a prompt from a tool call's
// hook, since it would wait on the turn the hook holds.
async function onWatchTool($: $, e: unknown): Promise<{ result: string }> {
  const input = toolInputOf(e);
  if (typeof input === 'string') return { result: input };
  let name = input.pull;
  let isAdded = false;
  const kept: Kept = { news: null };
  try {
    const target = await viewedTarget($, input);
    if (typeof target === 'string') return { result: target };
    const id = idOf(target);
    name = nameOf(target);
    const isNew = await writeWatches($, (all) =>
      all.some((w) => idOf(w) === id)
        ? { value: all, out: false }
        : { value: [...all, { ...target, checkedAt: 0 }], out: true },
    );
    isAdded = true;
    if (input.wake) await update($, wakeAsked, (ids) => [...new Set([...ids, id])]);
    const now = await $.clock.now();
    const before = await read($, watches);
    const watch = before.find((w) => idOf(w) === id);
    // A read already in flight tells its own news; a second would toast it again.
    if (watch && !busy.has(id)) await refresh($, watch, now, kept);
    const saved = await read($, watches);
    const after = saved.find((w) => idOf(w) === id);
    if (!after) {
      if (kept.isClosed) {
        // No tick may have seen the line, whose sweep would otherwise end the wake.
        await forgetWake($, id);
        return { result: kept.news ?? `${name} is closed, so pr-watch is not watching it.` };
      }
      return {
        result:
          kept.news ?? `${name} is no longer watched: its line was removed while pr-watch read it.`,
      };
    }
    // One line: its progress is on the band, and the watches tool reads it. Why
    // a read failed or waits stays, since the agent would otherwise poll gh.
    const head = `pr-watch ${isNew ? 'is now watching' : 'was already watching'} ${name} on its line above the prompt.`;
    if (kept.error !== undefined) {
      return { result: `${head} It could not finish its first read: ${kept.error}` };
    }
    const known = await read($, estimates);
    const answer = answerOf({ head, after, config, input, now, known });
    return { result: [answer, kept.news].filter(Boolean).join('\n') };
  } catch (error) {
    const why = errorText(error);
    // News the read saved as told is told nowhere else.
    if (kept.news !== null) {
      return {
        result: `pr-watch read ${name} but could not finish its answer: ${why}\n${kept.news}`,
      };
    }
    return {
      result: isAdded
        ? `pr-watch is watching ${name} but could not read it yet: ${why}`
        : `pr-watch could not watch ${input.pull}: ${why}`,
    };
  }
}

async function onUnwatchTool($: $, e: unknown): Promise<{ result: string }> {
  const input = toolInputOf(e);
  if (typeof input === 'string') return { result: input };
  try {
    const list = await read($, watches);
    let found = matchesOf(list, input);
    // A head branch names its pull request only through gh.
    if (found.length === 0 && numberOf(input.pull) === undefined && !input.pull.includes('://')) {
      const target = await viewedTarget($, input);
      if (typeof target === 'string') {
        return { result: `pr-watch is not watching a push to ${input.pull}, and ${target}` };
      }
      found = list.filter((w) => idOf(w) === idOf(target));
    }
    if (found.length === 0) return { result: `pr-watch is not watching ${input.pull}.` };
    if (found.length > 1) {
      const names = found.map((w) => w.url).join(', ');
      return { result: `${input.pull} matches ${names}; name one by its URL or repo.` };
    }
    await stop($, idOf(found[0]!));
    return { result: `pr-watch stopped watching ${nameOf(found[0]!)}.` };
  } catch (error) {
    return { result: `pr-watch could not stop watching ${input.pull}: ${errorText(error)}` };
  }
}

async function onWatchesTool($: $): Promise<{ result: string }> {
  try {
    const list = await read($, watches);
    if (list.length === 0) return { result: 'pr-watch is watching nothing.' };
    const now = await $.clock.now();
    const known = await read($, estimates);
    // Said per line, so a skill can leave the merge question to pr-watch only
    // where pr-watch will ask it.
    const own = config.isAwake && !(await isMergeUnasked($)) ? await read($, ownPulls) : [];
    const wakes = await read($, wakeAsked);
    const asks = (w: Watch) =>
      own.includes(idOf(w)) && !wakes.includes(idOf(w)) && !(w.pull && isReleasePull(w.pull));
    const lines = list.map(
      (w) => `${w.url}: ${textOf(w, now, known)}${streamNote(w)}${asks(w) ? WILL_ASK : ''}`,
    );
    const polls = list.some((w) => isStreamable(w)) ? accountPolls : null;
    if (polls !== null) lines.push(`pr-watch polls GitHub: ${polls.why}.`);
    return { result: lines.join('\n') };
  } catch (error) {
    return { result: `pr-watch could not list its watches: ${errorText(error)}` };
  }
}

// Each on its own, so one refused leaves the others; without them Claude falls
// back to gh, and the band and its news stay.
async function registerTools($: $): Promise<void> {
  const failed: string[] = [];
  for (const tool of TOOLS) {
    try {
      await $.tool.register(tool);
    } catch (error) {
      failed.push(`${tool.name} (${errorText(error)})`);
    }
  }
  if (failed.length > 0) {
    $.ui.toast(`pr-watch could not offer Claude its tools: ${failed.join(', ')}`);
  }
}

export const register: Register = (on, options) => {
  const { wake, bots } = settingsOf(options);
  config = { isAwake: wake !== 'off', tells: tellsOf(wake, bots) };
  on('turn.start', async ($, e, next) => {
    await update($, turn, (t) => ({ ...t, isTurning: true }));
    return next(e);
  });
  on('turn.complete', async ($, e, next) => {
    try {
      return await next(e);
    } finally {
      // A subagent's run raises turn.complete but no turn.start.
      if (!e.agentId) {
        await update($, turn, (t) => ({ ...t, isTurning: false }));
        releaseHeld($);
      }
    }
  });

  on('prompt.compose', async ($, e, next) => {
    const r = await next(e);
    return {
      sections: [...r.sections, { id: 'pr-watch:wakes', text: WAKE_RULES, scope: 'session' }],
    };
  });

  on('prompt.submit', async ($, e, next) => {
    let kept: Awaited<ReturnType<typeof quietContext>> = null;
    try {
      kept = await quietContext($, e);
    } catch (error) {
      $.ui.toast(`pr-watch could not add its news to your prompt: ${errorText(error)}`);
    }
    if (!kept?.text) return next(e);
    const { restore } = kept;
    const putBack = (why: string) =>
      restore().catch((error) => $.ui.toast(`pr-watch lost the news ${why}: ${errorText(error)}`));
    try {
      const r = await next({ ...e, context: [...(e.context ?? []), kept.text] });
      if ('drop' in r && r.drop !== undefined) await putBack('a dropped prompt carried');
      return r;
    } catch (error) {
      await putBack('a failed prompt carried');
      throw error;
    }
  });

  on('classic.SessionStart', async ($, e, next) => {
    if (e.source === 'fork') await carryOver($, e.session_id);
    return next(e);
  });

  on('session.start', async ($, e, next) => {
    // Registered before next, so the tools are listed by the first turn.
    await registerTools($);
    const r = await next(e);
    try {
      const id = await $.session.id();
      if ((await read($, restored)) !== id) await restore($, id);
    } catch (error) {
      await storeFailed($, "restore the session's watches", error);
    }
    poller?.cancel();
    // oxlint-disable-next-line unicorn/no-array-method-this-argument -- a timer, not Array#every
    poller = $.clock.every(TICK_MS, () => void safeTick($));
    // A reload between turns finds news a turn held; no turn is left to end it.
    releaseHeld($);
    // With waking off, news kept before is let go, so turning it on tells no history.
    if (!config.isAwake) await update($, quiet, () => []);
    return r;
  });

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const merging = mergingPull(e.command);
    const startedAt = merging ? await $.clock.now() : 0;
    const r = await next(e);
    if ('deny' in r) return r;
    // A failed push still bursts: the exit status is the whole shell line's, so
    // `git push; false` pushed and failed, and `git push || true` the reverse.
    if (movesPulls(e.command)) {
      pushedAt = await $.clock.now();
      burstUntil = pushedAt + BURST_FOR_MS;
    }
    const raw = at(r.result, 'stdout');
    const stdout = typeof raw === 'string' ? raw : '';
    // Read even when the line failed: a push that moved one branch and had
    // another rejected exits non-zero.
    const pushes = pushedBranches(e.command, stdout);
    if (pushes.length > 0) {
      // Pushing a branch again starts its line over.
      const now = await $.clock.now();
      const fresh: Watch[] = pushes.map(({ branch, ...p }) => ({
        ...p,
        number: 0,
        push: { branch, pushedAt: now },
        checkedAt: 0,
      }));
      const ids = new Set(fresh.map((p) => idOf(p)));
      await update($, watches, (all) => [...all.filter((w) => !ids.has(idOf(w))), ...fresh]);
    }
    // A failed submit may still have opened pull requests and changed a stack.
    if (changesStacks(e.command)) stacksChangedAt = await $.clock.now();
    const submitted = submittedPulls(e.command, stdout);
    const created = r.isError ? null : createdPull(e.command, stdout);
    const opened = [...(created ? [created] : []), ...submitted];
    if (opened.length > 0) {
      // First, so no read of one finds it ready before it counts as Claude's.
      const own = opened.map((t) => idOf(t));
      await update($, ownPulls, (ids) => [...new Set([...ids, ...own])]);
      await update($, watches, (all) => {
        const ids = new Set(all.map((w) => idOf(w)));
        const added: Watch[] = [];
        for (const t of opened) {
          if (ids.has(idOf(t))) continue;
          ids.add(idOf(t));
          added.push({ ...t, checkedAt: 0 });
        }
        return [...all, ...added];
      });
    }
    if (r.isError) return r;
    // A merged pull request nothing watched yet is followed onto its base
    // branch. Not awaited, so the merge's result waits on no gh call.
    if (merging) void followMerge($, merging, startedAt).catch(() => null);
    return r;
  });

  on('tool.call', { tool: 'mcp__pr-watch__watch' }, ($, e) => onWatchTool($, e));
  on('tool.call', { tool: 'mcp__pr-watch__unwatch' }, ($, e) => onUnwatchTool($, e));
  on('tool.call', { tool: 'mcp__pr-watch__watches' }, ($) => onWatchesTool($));

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const list = await read($, watches);
    if (e.props.hasSurvey || list.length === 0) return next(e);
    const now = (await read($, clock)) || (await $.clock.now());
    const known = await read($, estimates);
    const { Box, Text, Link, Button } = $.ui.resolve(e);
    const beneath = await next(e);
    // A segment with a URL is a link, and a mark is drawn whole; the text
    // between them truncates.
    return (
      <Box flexDirection="column" marginTop={1}>
        {orderedOf(list).map((w) => (
          <Box key={`row-${idOf(w)}`} flexDirection="row">
            {lineOf(w, now, known, e.props.bodyColumns).map((s: Segment, i) =>
              s.url ? (
                <Box key={`l${i}`} flexShrink={0}>
                  {s.text.startsWith(' ') ? <Text> </Text> : <Box />}
                  <Link href={s.url} label={s.text.trim()} />
                  {s.text.endsWith(' ') ? <Text> </Text> : <Box />}
                </Box>
              ) : s.isMark ? (
                <Box key={`m${i}`} flexShrink={0}>
                  <Text color={s.color}>{s.text}</Text>
                </Box>
              ) : (
                <Text key={`t${i}`} wrap="truncate-end" color={s.color} dimColor={s.isDim}>
                  {s.text}
                </Text>
              ),
            )}
            <Box display="none" hover={{ display: 'flex' }} flexShrink={0}>
              <Text> </Text>
              <Button key={`stop-${idOf(w)}`} label="×" plain onPress={() => stop($, idOf(w))} />
            </Box>
          </Box>
        ))}
        {beneath}
      </Box>
    );
  });
};
