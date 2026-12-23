// What act_on may grant: the agent quotes the user's latest message, names
// the step, and the quote is checked against that message and the question it
// answered. Pure; act-on-io.ts reads the message and the branch.

import { NO_GRANT, type Grant } from './consent';
import { questionFor, type Offer, type OfferStep } from './offers';
import { HERE, mentionsOf, namesOnly } from './pull-mentions';
import { pullKey } from './standing';

export const normal = (text: string): string =>
  text.replaceAll(/[‘’]/g, "'").replaceAll(/\s+/g, ' ').trim();

const word = (source: string): RegExp =>
  new RegExp(String.raw`(?<![\w'])(?:${source})(?![\w'])`, 'i');

type Needed = readonly [label: string, pattern: RegExp];
const PUSH_WORDS = 'push(?:es|ed|ing)?|ship(?:s|ped|ping)?';
const PR_WORDS = 'ship(?:s|ped|ping)?|prs?|pull requests?';
const SUBMIT_WORDS = 'submit(?:s|ted|ting)?';
const PUSH: Needed = ['push', word(PUSH_WORDS)];
const PR: Needed = ['pull request', word(PR_WORDS)];
const MERGE: Needed = ['merge', word('merg(?:e|es|ed|ing)')];
const RELEASE: Needed = ['release', word('releas(?:e|es|ed|ing)|publish(?:es|ed|ing)?')];
const APPROVE: Needed = ['approve', word('approv(?:e|es|ed|ing)')];
const COMMENT: Needed = [
  'comment',
  word(
    'repl(?:y|ies|ied|ying)|respond(?:s|ed|ing)?|answer(?:s|ed|ing)?|comment(?:s|ed|ing)?|resolv(?:e|es|ed|ing)',
  ),
];
const FORCE: Needed = ['force', word('forc(?:e|es|ed|ing)')];
const BARE: Needed = ['without a lease', word('without (?:a )?lease|bare')];
const DELETE: Needed = ['delete', word('delet(?:e|es|ed|ing)|remov(?:e|es|ed|ing)')];
const SUBMIT_PUSH: Needed = ['push', word(`${PUSH_WORDS}|${SUBMIT_WORDS}`)];
const SUBMIT_PR: Needed = ['pull request', word(`${PR_WORDS}|${SUBMIT_WORDS}`)];

// The words each step needs in the quote or the question it answered. A hard
// step cannot be undone, so its own word is always among them.
const STEP_WORDS: Readonly<Record<OfferStep, { words: readonly Needed[]; hard?: true }>> = {
  merge: { words: [MERGE] },
  stack: { words: [MERGE] },
  release: { words: [RELEASE], hard: true },
  'merge-release': { words: [MERGE, RELEASE], hard: true },
  push: { words: [PUSH] },
  'push-tag': { words: [PUSH] },
  'push-pr': { words: [PUSH, PR] },
  pr: { words: [PR] },
  // Each force-pushes every layer (submit before anything else), so a run that fails may have pushed.
  'stack-push': { words: [PUSH], hard: true },
  'stack-submit': { words: [SUBMIT_PUSH, SUBMIT_PR], hard: true },
  'force-push': { words: [FORCE], hard: true },
  'force-push-bare': { words: [FORCE, BARE], hard: true },
  'force-push-tag': { words: [FORCE, BARE], hard: true },
  delete: { words: [DELETE], hard: true },
  approve: { words: [APPROVE] },
  comment: { words: [COMMENT] },
};

export const isHard = (step: OfferStep): boolean => STEP_WORDS[step].hard === true;

// Standalone, so "nowhere" or "holder" stops nothing; nor does "no" in "no
// problem", "no worries", "no rush" or "no doubt". "No need to merge" stops.
const STOP = word(
  String.raw`wait|stop|don't|dont|do not|not yet|hold|cancel|abort|no(?! (?:problems?|worries|rush|doubt)(?![\w']))`,
);

// "don't merge 446", whether quoted whole or as "merge 446": a negation
// directly before the step's word ("not going to merge"). A "wait" there, a
// negation further back ("if CI is not red merge 446") or before another
// step's word may be about something else.
const NEGATED = new RegExp(
  String.raw`(?<![\w'])(\w+n't|cannot|(?:do|ca|wo|should|would|could|must|does|did|is|are)nt|do not|not|never|no need to)(?:\s+(?:ever|even|just|really|please|yet|actually|to|be|going to))*\s*$`,
  'i',
);
function negatedBefore(text: string, quote: string, step: OfferStep): string | null {
  for (const at of quotedAll(text, quote)) {
    const found = NEGATED.exec(text.slice(0, at))?.[1];
    if (found !== undefined) return found;
  }
  for (const [, w] of STEP_WORDS[step].words) {
    const matches = [...quote.matchAll(new RegExp(w.source, 'gi'))];
    // A reply's own text follows its first word and may say anything.
    for (const m of step === 'comment' ? matches.slice(0, 1) : matches) {
      const found = NEGATED.exec(quote.slice(0, m.index))?.[1];
      if (found !== undefined) return found;
    }
  }
  return null;
}

// The stop word a message holds, which suspends the standing grants.
export function stopWordIn(text: string): string | null {
  return STOP.exec(normal(text))?.[0] ?? null;
}

const pullName = (p: string): string => pullKey(p, null);

function partOf(o: Offer): Partial<Grant> {
  switch (o.step) {
    case 'merge': {
      return { merge: true, mergeNamed: o.pulls.map((p) => pullName(p)) };
    }
    case 'release': {
      return o.versions === undefined
        ? { merge: true, mergeNamed: [pullName(o.pull)], release: true }
        : {
            release: true,
            releaseNamed: o.versions,
            push: 'push',
            pushNamed: o.versions.map((v) => `tag:${v}`),
          };
    }
    case 'merge-release': {
      return { merge: true, mergeNamed: [pullName(o.pull)], release: true };
    }
    case 'approve': {
      return { approve: true };
    }
    case 'comment': {
      return { comment: true };
    }
    case 'stack': {
      return { mergeStack: [o.upTo === undefined ? 'stack' : `upto:${pullName(o.upTo)}`] };
    }
    case 'push': {
      return { push: 'push', pushNamed: [o.branch.toLowerCase()] };
    }
    case 'force-push': {
      return { push: 'lease', pushNamed: [o.branch.toLowerCase()] };
    }
    case 'force-push-bare': {
      return { push: 'bare', pushNamed: [o.branch.toLowerCase()] };
    }
    case 'push-pr': {
      return { push: 'push', pushNamed: [o.branch.toLowerCase()], pr: true, prDoes: ['open'] };
    }
    case 'delete': {
      return { push: 'push' };
    }
    case 'push-tag': {
      return { push: 'push', pushNamed: [`tag:${o.tag}`] };
    }
    case 'force-push-tag': {
      return { push: 'bare', pushNamed: [`tag:${o.tag}`] };
    }
    case 'pr': {
      return { pr: true, prDoes: o.does ?? ['open'] };
    }
    case 'stack-push': {
      return { push: 'lease' };
    }
    case 'stack-submit': {
      return { push: 'lease', pr: true, prDoes: ['open'] };
    }
  }
}

// What the step grants: the grant a yes to its offered question gives (pinned
// in act-on.spec.ts).
export const grantFor = (o: Offer): Grant => Object.freeze({ ...NO_GRANT, ...partOf(o) });

// The refs a granted push may update, checked when it runs; a gh-stack push
// names none, since gh-stack picks its branches.
export function refsFor(o: Offer): string[] {
  switch (o.step) {
    case 'push':
    case 'force-push':
    case 'force-push-bare':
    case 'push-pr':
    case 'delete': {
      return [`refs/heads/${o.branch}`];
    }
    case 'push-tag':
    case 'force-push-tag': {
      return [`refs/tags/${o.tag}`];
    }
    case 'release': {
      return (o.versions ?? []).map((v) => `refs/tags/${v}`);
    }
    case 'pr':
    case 'merge':
    case 'merge-release':
    case 'approve':
    case 'comment':
    case 'stack':
    case 'stack-push':
    case 'stack-submit': {
      return [];
    }
  }
}

// `key`: the target as a standing grant keeps it (standing.ts pullKey).
// `repo`: set for another repository's pull request, as `owner/name`.
type Target = { text: string; key: string; pattern: RegExp; number?: string; repo?: string };

// A number standing alone: not the start of a version such as 446.0.
const bareNumber = (n: string): RegExp => new RegExp(String.raw`(?<![\w./#-])#?${n}(?!\w|\.\d)`);

const escaped = (s: string): string => s.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

// A pull request of this repository is named by its number alone, never with
// a repository before it; one of another repository is named with it.
const pull = (p: string): Target => {
  const at = p.lastIndexOf('#');
  const n = String(Number(p.slice(at + 1)));
  if (at === -1) return { text: `#${n}`, key: n, pattern: bareNumber(n), number: n };
  const repo = p.slice(0, at);
  const [owner = '', repoName = ''] = repo.split('/');
  const short = String.raw`(?<![\w./-])(?:${escaped(owner)}\/)?${escaped(repoName)}#${n}(?!\w)`;
  const url = String.raw`github\.com\/${escaped(repo)}\/pull\/${n}(?!\d)`;
  return {
    text: `${repo}#${n}`,
    key: pullKey(p, null),
    pattern: new RegExp(`${short}|${url}`, 'i'),
    number: n,
    repo: repo.toLowerCase().split('/').slice(-2).join('/'),
  };
};

const identityOf = (t: Target, here: string | null): string =>
  t.repo === undefined || t.repo === here?.toLowerCase() ? HERE : t.repo;

// The pull requests the answered question names by the number a quote gives
// alone, when the quote names the target only so.
function mentionedFor(t: Target, quote: string, question: string, here: string | null) {
  if (t.number === undefined || !bareNumber(t.number).test(quote)) return null;
  if (t.repo !== undefined && t.pattern.test(quote)) return null;
  return mentionsOf(question, t.number, here);
}

// A number alone names the pull request the answered question named by it,
// when that is the only one; with none named, this repository's.
function namedIn(t: Target, quote: string, question: string, here: string | null): boolean {
  const mentioned = mentionedFor(t, quote, question, here);
  if (mentioned === null) return t.pattern.test(quote);
  const self = identityOf(t, here);
  return mentioned.size === 0 ? self === HERE : mentioned.size === 1 && mentioned.has(self);
}

// The answered question names the target in either spelling of this
// repository's pull request: `#500` or `owner/name#500`.
function askedIn(t: Target, question: string, here: string | null): boolean {
  if (t.pattern.test(question)) return true;
  if (t.number === undefined || identityOf(t, here) !== HERE) return false;
  return mentionsOf(question, t.number, here).has(HERE);
}

// Not `stack`: its words may name the layers it merges, which the call does not list.
const MERGING: ReadonlySet<OfferStep> = new Set(['merge', 'merge-release', 'release']);

// Any number counts, so "merge 446 in 10 minutes" has to be quoted as "merge 446".
function otherPulls(quote: string, targets: readonly Target[]): string[] {
  const named = Array.from(
    quote.matchAll(/(?:#|\/pull\/|(?<![\w./-]))(\d+)(?!\w|\.\d)/g),
    (m) => m[1] ?? '',
  );
  return [...new Set(named)].filter((n) => !targets.some((t) => t.number === String(Number(n))));
}

// A fixed list, not a grammar: "we merged it" and "lint before merge" ask for
// nothing, and a wording it misses costs one question.
const MERGE_IT =
  /(?:^|[.!?,:;] |(?<![\w'])(?:let's|lets|please|and you can) |(?:^|[.!?,:;] )you can )(?:just |go ahead and )?merge(?: it| this| that)?(?=$|[.,!;]|\s(?:(?:the|our|this|that) (?:pr|pull request)(?!\s+#?\d)|when|once|if|now|please)(?![\w']))/gi;

// Read in the whole message, since a quote can leave out what "merge" followed.
const asksToMerge = (text: string, quote: string): boolean =>
  quotedAll(text, quote).some((at) =>
    [...text.matchAll(MERGE_IT)].some((m) => {
      const end = m.index + m[0].length;
      return end > at && end <= at + quote.length;
    }),
  );

function isOnlyPull(targets: readonly Target[], before: string, here: string | null): boolean {
  const [t] = targets;
  if (targets.length !== 1 || t?.number === undefined) return false;
  return namesOnly(before, t.number, identityOf(t, here), here);
}

// A layer is named as git spells it (targetsOf), so another case misses it.
function otherCase(missed: readonly Target[], text: string, who: string): string {
  const cased = missed
    .filter((t) => t.number === undefined && !t.pattern.ignoreCase)
    .filter((t) => new RegExp(t.pattern, 'i').test(text))
    .map((t) => t.text);
  return cased.length === 0
    ? ''
    : `, and ${who} spells ${cased.join(', ')} in another case, while a layer is named exactly as git spells it`;
}

function otherMentions(t: Target, quote: string, question: string, here: string | null) {
  const mentioned = mentionedFor(t, quote, question, here);
  if (mentioned === null || mentioned.size < 2 || !mentioned.has(identityOf(t, here))) return [];
  return [...mentioned].map((r) => (r === HERE ? `#${t.number}` : `${r}#${t.number}`)).toSorted();
}

const name = (s: string, exact = false): Target => ({
  text: s,
  key: s,
  pattern: new RegExp(String.raw`(?<![\w./@-])${escaped(s)}(?![\w/@-]|\.\w)`, exact ? '' : 'i'),
});

// What the step names that the user must have named too.
function targetsOf(o: Offer): Target[] {
  switch (o.step) {
    case 'merge': {
      return o.pulls.map((p) => pull(p));
    }
    case 'release': {
      return o.versions === undefined ? [pull(o.pull)] : o.versions.map((v) => name(v));
    }
    case 'merge-release':
    case 'approve':
    case 'comment': {
      return [pull(o.pull)];
    }
    case 'stack': {
      return o.upTo === undefined ? [] : [pull(o.upTo)];
    }
    case 'push-tag':
    case 'force-push-tag': {
      return [name(o.tag)];
    }
    case 'push':
    case 'force-push':
    case 'force-push-bare':
    case 'push-pr':
    case 'delete': {
      return [name(o.branch)];
    }
    case 'stack-submit': {
      // A layer's grant fits its literal --head, so it is named as git spells it.
      return (o.branches ?? []).map((b) => name(b, true));
    }
    case 'pr':
    case 'stack-push': {
      return [];
    }
  }
}

export const targetsFor = (o: Offer): string[] => targetsOf(o).map((t) => t.key);

// Whether the step names a pull request, the only target a number alone reads.
export const namesPull = (o: Offer): boolean => targetsOf(o).some((t) => t.number !== undefined);

const ANY_STEP: readonly RegExp[] = Object.values(STEP_WORDS).flatMap((s) =>
  s.words.map(([, w]) => w),
);
// Something a quote names as what to act on: a number, a path-like or
// version-like word, or one of the step's own targets.
const TARGETISH = /(?<![\w.])#?\d+(?!\w)|[\w.-]+\/[\w./-]+|(?<![\w.])v\d[\w.-]*/i;

// Steps whose branch may go unnamed when it is the one checked out and not a
// default branch: the user's "push it" or "ship it" means that one.
const IMPLICIT: ReadonlySet<OfferStep> = new Set(['push', 'force-push', 'push-pr']);

const asks = (line: string): boolean => /\?["'`)*_]*\s*$/.test(line);

// The question a message answered: the last line of the answer before it. A
// line after a question can change what a bare "yes" agrees to, so an earlier
// question is never taken in its place.
export const questionOf = (before: string): string =>
  normal(
    before
      .trimEnd()
      .split(/\r?\n/)
      .findLast((line) => line.trim() !== '') ?? '',
  );

// The question a reply asked before a last line that asks none, for a refusal
// to name; null when its last line asks one, or no line does.
export function buriedQuestion(before: string): string | null {
  const lines = before
    .trimEnd()
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '');
  if (lines.length === 0 || asks(lines.at(-1) ?? '')) return null;
  return lines.findLast((line) => asks(line))?.trim() ?? null;
}

const edge = (c: string | undefined): boolean => c === undefined || !/\w/.test(c);

// Every place in `text` the quote stands, whole words at each end.
function quotedAll(text: string, quote: string): number[] {
  const found: number[] = [];
  for (let i = text.indexOf(quote); i !== -1; i = text.indexOf(quote, i + 1)) {
    const opens = !/\w/.test(quote[0] ?? '') || edge(text[i - 1]);
    const closes = !/\w/.test(quote.at(-1) ?? '') || edge(text[i + quote.length]);
    if (opens && closes) found.push(i);
  }
  return found;
}

const quotedAt = (text: string, quote: string): number => quotedAll(text, quote)[0] ?? -1;

const REQUESTING = /^(?:(?:can|could|will|would) you|please)(?![\w'])/i;
// A sentence ends at a newline or at its closing marks, quotes and brackets after them included.
const BOUNDARY = String.raw`\n|[.!?;]+["'”)\]]*(?=\s|$)`;

// Whether a sentence the quote reaches is a question that does not request. A
// question requests only as "can you …?" or "please …?", or when it is the
// quote's own words opening on a step ("merge 446?"). A newline inside the
// quote does not end a sentence; a mark inside it does.
function inQuestion(text: string, quote: string, at: number): boolean {
  const words = quote.replace(/[.!?;]+["'”)\]]*$/, '');
  const ends = at + words.length;
  const before = [...text.slice(0, at).matchAll(new RegExp(BOUNDARY, 'g'))].at(-1);
  let start = before === undefined ? 0 : before.index + before[0].length;
  const after = new RegExp(BOUNDARY, 'g');
  after.lastIndex = at;
  for (let end = after.exec(text); end !== null; end = after.exec(text)) {
    if (end[0] === '\n' && end.index < ends) continue;
    const sentence = text.slice(start, end.index).replaceAll('\n', ' ').trim();
    const requests =
      REQUESTING.test(sentence) ||
      (words.includes(sentence) && ANY_STEP.some((w) => w.exec(sentence)?.index === 0));
    if (end[0].includes('?') && !requests) return true;
    if (end.index >= ends) return false;
    start = end.index + end[0].length;
  }
  return false;
}

// The quote is found with newlines read as spaces, so one that spans a line
// break is still judged; the string keeps its length, so each place holds.
const asksAbout = (text: string, quote: string): boolean => {
  const found = quotedAll(text.replaceAll('\n', ' '), quote);
  return found.length > 0 && found.every((at) => inQuestion(text, quote, at));
};

export type Said = { text: string; before: string };
// The checked-out branch, null when there is none or it could not be read,
// the names a default branch goes by here, and the remotes, null when unread.
export type Branches = {
  current: string | null;
  defaults: readonly string[];
  remotes: readonly string[] | null;
};

// Whether the question a line ends on offers a choice, which a bare "yes" does not make.
const offersChoice = (question: string): boolean =>
  /(?<![\w/-])or(?![\w/-])/i.test(question.split(/[.!?]\s+/).at(-1) ?? '');

// Why a push to a branch may go to another remote than the words name, or null.
function remoteRefusal(o: Offer, remotes: Branches['remotes'], texts: readonly string[]) {
  if (!('branch' in o)) return null;
  if (remotes === null) {
    return "the repository's remotes could not be read, so the gate cannot tell whether they named another; call it again";
  }
  const to = o.remote ?? 'origin';
  for (const text of texts) {
    const said = remotes.filter((r) => name(r).pattern.test(text));
    if (said.includes(to)) return null;
    if (said.length > 0) {
      return `they named the remote ${said.join(', ')}, and this call pushes to ${to}; pass the remote they named, or ask them, ending your reply on "${questionFor(o)}"`;
    }
  }
  return null;
}

// Whether the quote stands in the latest message, or why not.
export function quoteRefusal(quote: string, said: Said): string | null {
  const q = normal(quote);
  if (!/\w/.test(q)) return 'the quote is empty; quote the words of the user that ask for it';
  if (normal(said.text) === '') return 'there is no message from the user in this session to quote';
  if (quotedAt(normal(said.text), q) === -1) {
    return `"${q}" is not in the user's latest message, word for word; quote it from that message alone, and not from a paste or an earlier message`;
  }
  return null;
}

// Why the quote does not grant the step, or null when it does.
export function actOnRefusal(
  o: Offer,
  quote: string,
  said: Said,
  branches: Branches,
  // The session's repository as `owner/name`; null when it could not be read.
  here: string | null = null,
): string | null {
  const quoted = quoteRefusal(quote, said);
  if (quoted !== null) return quoted;
  const q = normal(quote);
  const stop = stopWordIn(q);
  if (stop !== null) {
    return `the quote holds "${stop}"; if the user is stopping, call act_on with cancel, and otherwise quote only the words that ask for the step`;
  }
  // Lines kept, since a newline ends a sentence too.
  const lines = said.text
    .replaceAll(/[‘’]/g, "'")
    .replaceAll(/\s*\n\s*/g, '\n')
    .replaceAll(/[^\S\n]+/g, ' ');
  if (asksAbout(lines, q)) {
    return 'that is a question, not a request: answer it, then ask';
  }
  const negated = negatedBefore(normal(said.text), q, o.step);
  if (negated !== null) {
    return `"${negated}" comes just before the step, so the user may be asking not to; ask them`;
  }
  // The question answers only what the quote leaves unnamed, and only a line that
  // asks one does; any last line still tells which repository a number means.
  const last = questionOf(said.before);
  const question = asks(last) ? last : '';
  const ownStep = ANY_STEP.some((w) => w.test(q));
  const targets = targetsOf(o);
  const ownTarget = TARGETISH.test(q) || targets.some((t) => t.pattern.test(q));
  const { words, hard } = STEP_WORDS[o.step];
  const ending = hard === true ? `, ending your reply on "${questionFor(o)}"` : '';
  const unsaid = words
    .filter(([, w]) => !w.test(q) && (ownStep || !w.test(question)))
    .map(([label]) => label);
  if (unsaid.length > 0) {
    const where =
      ownStep || question === '' ? 'the quote' : 'the quote or the question it answered';
    if (hard === true) {
      return `${o.step} cannot be undone, so the user must name it, and ${where} has no "${unsaid.join('", "')}"; ask them${ending}`;
    }
    const buried = ownStep ? null : buriedQuestion(said.before);
    // Only a question that, asked last, would supply every word the quote lacks
    // is worth asking again.
    const supplies = buried !== null && words.every(([, w]) => w.test(q) || w.test(normal(buried)));
    const hint = !supplies
      ? ''
      : `. Your reply asked "${buried}" but did not end on it, and a line after a question can change what the answer agrees to: ask again, ending your reply on the question`;
    return `nothing in ${where} asks for ${o.step} (no "${unsaid.join('", "')}")${hint}`;
  }
  if (!ownStep && !ownTarget && offersChoice(question)) {
    return `the question it answered offers a choice ("or"), and the quote does not say which; ask them about this step alone, ending your reply on "${questionFor(o)}"`;
  }
  const elsewhere = remoteRefusal(o, branches.remotes, [q, question]);
  if (elsewhere !== null) return elsewhere;
  // Naming no top layer grants every layer, more than one pull request's number asks for.
  if (o.step === 'stack' && targets.length === 0) {
    const quoted = otherPulls(q, []);
    if (quoted.length > 0) {
      return `this call would merge the whole stack, and the quote holds ${quoted.join(', ')}, which may name a pull request; quote only the words that ask for the whole stack, or pass the top layer they asked to merge in \`pulls\``;
    }
    // "Not the whole stack" names it too, so only words that ask outright count.
    const isOutright = /\bmerge (?:the |this )?(?:whole |entire )?stack\b/i.test(q);
    const asked = isOutright ? [] : otherPulls(last, []);
    if (asked.length === 1) {
      // A number in a line that asked nothing is refused in `pulls` too.
      const pass =
        question === '' ? '' : 'pass it in `pulls` if it is the top layer they agreed to, or ';
      return `this call would merge the whole stack, and the line it answered holds only ${asked.join('')}, which may name one pull request; ${pass}ask them, ending your reply on "Merge the stack?"`;
    }
  }
  if (ownTarget) {
    // "check 446 first" after "Merge #447?" borrows a merge that was not #446's.
    // Reading the reply above the question, or a question naming none, let other
    // numbers in, so "446" after "Which one should I merge?" is asked again.
    const unasked = ownStep ? [] : targets.filter((t) => !askedIn(t, question, here));
    if (unasked.length > 0) {
      return `the quote names ${unasked.map((t) => t.text).join(', ')} but no step, and the question it answered did not name it; ask them${ending}`;
    }
    const missed = targets.filter((t) => !namedIn(t, q, last, here));
    const mentions = [...new Set(missed.flatMap((t) => otherMentions(t, q, last, here)))];
    if (mentions.length > 0) {
      return `the number may mean any of ${mentions.join(', ')} in the question it answered; ask the user which one, naming each in full`;
    }
    const missing = missed.map((t) => t.text);
    if (missing.length > 0) {
      // Only a pull request this repository's name, once read, would have let through.
      const alone =
        here === null
          ? missed.filter(
              (t) => t.repo !== undefined && t.number !== undefined && namedIn(t, q, last, t.repo),
            )
          : [];
      const unread =
        alone.length > 0
          ? `, and this session's repository could not be read to tell whether ${alone.map((t) => `${t.number} alone means ${t.text}`).join(', or ')}; for a pull request of this repository, pass the number alone`
          : '';
      const ask = hard === true ? `, or, for ${missing.join(', ')}, ask them${ending}` : '';
      return `the quote does not name ${missing.join(', ')}${unread}${otherCase(missed, q, 'it')}; act on what it names, quoting the words that name each${ask}`;
    }
    const others = MERGING.has(o.step) && namesPull(o) ? otherPulls(q, targets) : [];
    if (others.length > 0) {
      return `the quote also names #${others.join(', #')}, which this call does not merge; quote only the words that ask to merge ${targets.map((t) => t.text).join(', ')}, or ask them${ending}`;
    }
    return null;
  }
  const isMergeIt = o.step === 'merge' && asksToMerge(normal(said.text), q);
  if (isMergeIt && isOnlyPull(targets, said.before, here)) return null;
  if (targets.length > 0 && !targets.every((t) => askedIn(t, question, here))) {
    if (!IMPLICIT.has(o.step) || !('branch' in o)) {
      const unasked = targets.filter((t) => !askedIn(t, question, here));
      return `neither the quote nor the question it answered names ${targets.map((t) => t.text).join(', ')}${otherCase(unasked, question, 'the question')}; ask the user which one${ending}`;
    }
    const { current, defaults } = branches;
    if (current === null || current !== o.branch || defaults.includes(current)) {
      return `the user did not name \`${o.branch}\`, and only the branch checked out, when it is not a default branch, goes unnamed; ask them${ending}`;
    }
  }
  return null;
}
