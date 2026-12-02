// The consent reader: a bare yes grants the offered question it answers, and
// nothing else a message says grants. The refusal hands the agent the question.

import {
  combine,
  EPIC_ID,
  NO_GRANT,
  type Grant,
  type NamedStep,
  type UnreadOffer,
} from './consent';
import { namedShort, UNLED } from './offers';

type Part = Partial<Grant>;

const NUM = String.raw`[1-9]\d*`;
const SEGMENT = String.raw`(?!-)[\w.-]+`;
const BRANCH = String.raw`${SEGMENT}(?:\/${SEGMENT})*`;

// A pull request named with its repository: `linesmith#53`, `oakoss/linesmith#53`,
// or its GitHub URL.
const QUALIFIED =
  /(?<![\w./-])(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\b(?:\/[\w/-]*)?|(?<![\w./#-])((?:[a-z\d][\w.-]*\/)?[a-z\d][\w.-]*)#(\d+)\b/gi;
// Words before `#<n>` that name no repository: "pr#53" is this repository's #53.
const NOT_A_REPO = /^(?:\d+|prs?|pulls?|issues?|request|no|number|it|this|that)$/i;

const lines = (answer: string): string[] =>
  answer.split(/\r?\n/).filter((line) => line.trim() !== '');
const unique = <T>(xs: readonly T[]): T[] => [...new Set(xs)];

// The pull requests a text names: with a repository as `<repo>#<n>`, and
// without one (#131, PR 131) as the number.
function pullsIn(text: string): { placed: string[]; bare: string[] } {
  const placed: string[] = [];
  const rest = text.replaceAll(
    QUALIFIED,
    (all, urlRepo?: string, urlN?: string, repo?: string, n?: string) => {
      if (urlRepo === undefined && NOT_A_REPO.test(repo ?? '')) return all;
      placed.push(`${(urlRepo ?? repo ?? '').toLowerCase()}#${Number(urlN ?? n)}`);
      return ' ';
    },
  );
  const bare = [...rest.matchAll(/(?:#|\b(?:pr|pull request)\s+#?)(\d+)\b/gi)].map(
    (m) => m[1] ?? '',
  );
  return { placed: unique(placed), bare: unique(bare) };
}

// The answer's last three lines, which a miss is recorded with.
export const closingOf = (answer: string): string => lines(answer).slice(-3).join('\n');

const allIn = (text: string): string[] => {
  const { placed, bare } = pullsIn(text);
  return [...placed, ...bare];
};

const TICKED = '`[^`\\s]+`';
const TICKS = String.raw`${TICKED}(?:(?:, | and )${TICKED})*`;
const ticked = (list: string): string[] =>
  [...list.matchAll(/`([^`\s]+)`/g)].map((m) => m[1] ?? '');

// A release by hand pushes each version's tag before it creates the release,
// so a release of named versions covers those tags too, and only those.
const releasing = (versions: readonly string[]): Part =>
  versions.length === 0
    ? { release: true }
    : {
        release: true,
        releaseNamed: versions,
        push: 'push',
        pushNamed: versions.map((v) => `tag:${v}`),
      };

const ledIn = (before: string): boolean => /[:,]$/.test((lines(before).at(-2) ?? '').trim());

// The answer's last line, when it stands alone in its paragraph under nothing
// that leads into it ("If CI passes:"): where a question is read from.
function standalone(before: string): string | null {
  const all = before.trimEnd().split(/\r?\n/);
  return (all.at(-2) ?? '').trim() !== '' || ledIn(before) ? null : (all.at(-1) ?? '').trim();
}
// The refs a push refusal's question lists (offers.ts pushQuestion): a branch
// as `name`, a tag as the `name` tag.
const PUSH_REF = String.raw`(?:the \`[^\`\s]+\` tag|\`[^\`\s]+\`)`;
const PUSH_REFS = String.raw`${PUSH_REF}(?:(?:, | and )${PUSH_REF})*`;
const refsIn = (list: string): string[] =>
  [...list.matchAll(/(the )?`([^`\s]+)`( tag)?/g)].map((m) =>
    m[1] && m[3] ? `tag:${m[2]}` : (m[2] ?? '').toLowerCase(),
  );

type Clause = readonly [string, (m: RegExpExecArray) => Part];
const whole = (list: readonly Clause[]): readonly Clause[] =>
  list.map(([source, read]): Clause => [`^${source}$`, read]);

const AGREE_WORD = String.raw`yes|yep|yeah|yup|ok|okay|sure|alright|sounds good|lgtm`;
const GO = String.raw`go ahead|do it|do that|go for it|please do|proceed|(?:lets|let's) do (?:it|that)`;
const YES = new RegExp(String.raw`^(?:(?:${AGREE_WORD})(?:[,.!]? (?:please|${GO}))?|${GO})$`, 'i');

const spoken = (text: string): string =>
  text.trim().replaceAll(/[‘’]/g, "'").replaceAll(/\s+/g, ' ').replace(/[.!]$/, '');

// As offers.ts writes one: owner and name, matched by case.
const OFFERED_REPO = String.raw`[A-Za-z\d][\w.-]*\/[A-Za-z\d][\w.-]*`;
const OFFERED_URL = String.raw`https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/${NUM}`;
const PULL = String.raw`(?:${OFFERED_REPO}#${NUM}|${OFFERED_URL}|#${NUM})`;
const PULLS = String.raw`${PULL}(?:(?:, | and )${PULL})*`;
const PUSHED = String.raw`\`(${BRANCH})\` to ${TICKED}`;

// Each question offers.ts writes, and what a yes to it grants (pinned both
// ways in exact.spec.ts).
const QUESTIONS = whole([
  [
    String.raw`(?:Merge|Squash-merge|Rebase-merge) (${PULLS})\?`,
    (m) => ({ merge: true, mergeNamed: allIn(m[1] ?? '') }),
  ],
  // Releasing a pull request is merging it, so the yes is bound to that one.
  [
    String.raw`Release (${PULL})\?`,
    (m) => ({ merge: true, mergeNamed: allIn(m[1] ?? ''), release: true }),
  ],
  [String.raw`Release (${TICKS})\?`, (m) => releasing(ticked(m[1] ?? ''))],
  [
    String.raw`Merge and release (${PULL})\?`,
    (m) => ({ merge: true, mergeNamed: allIn(m[1] ?? ''), release: true }),
  ],
  [String.raw`Approve ${PULL}\?`, () => ({ approve: true })],
  [String.raw`Reply to the review on ${PULL}\?`, () => ({ comment: true })],
  [String.raw`Merge the stack\?`, () => ({ mergeStack: ['stack'] })],
  [String.raw`Merge up to (${PULL})\?`, (m) => ({ mergeStack: [`upto:${allIn(m[1] ?? '')[0]}`] })],
  // A push question names its branch, so a yes covers it when it is the default
  // branch: asking for the force and the branch apart, each yes would drop the
  // other's grant.
  [
    String.raw`Push ${PUSHED}\?`,
    (m) => ({ push: 'push', pushNamed: [(m[1] ?? '').toLowerCase()] }),
  ],
  [
    String.raw`Force-push ${PUSHED} with a lease\?`,
    (m) => ({ push: 'lease', pushNamed: [(m[1] ?? '').toLowerCase()] }),
  ],
  [
    String.raw`Force-push ${PUSHED} without a lease\?`,
    (m) => ({ push: 'bare', pushNamed: [(m[1] ?? '').toLowerCase()] }),
  ],
  [
    String.raw`Push ${PUSHED} and open a pull request\?`,
    (m) => ({ push: 'push', pushNamed: [(m[1] ?? '').toLowerCase()], pr: true }),
  ],
  // The two a push refusal writes itself (push-verdict.ts).
  [
    String.raw`Push to \`([^\`\s]+)\`\?`,
    (m) => ({ push: 'push', pushNamed: [(m[1] ?? '').toLowerCase()] }),
  ],
  [String.raw`Push (${PUSH_REFS})\?`, (m) => ({ push: 'push', pushNamed: refsIn(m[1] ?? '') })],
  [
    String.raw`Force-push (${PUSH_REFS}) with a lease\?`,
    (m) => ({ push: 'lease', pushNamed: refsIn(m[1] ?? '') }),
  ],
  [
    String.raw`Force-push (${PUSH_REFS}) without a lease\?`,
    (m) => ({ push: 'bare', pushNamed: refsIn(m[1] ?? '') }),
  ],
  [String.raw`Open a pull request\?`, () => ({ pr: true })],
  [String.raw`Delete ${TICKED} from ${TICKED}\?`, () => ({ push: 'push' })],
  [String.raw`Force-push the stack with a lease\?`, () => ({ push: 'lease' })],
  [
    String.raw`Force-push the stack with a lease and open its pull requests\?`,
    () => ({ push: 'lease', pr: true }),
  ],
]);

// What a yes to the answer's last line grants: null unless that line is, whole,
// a question the offer tool writes.
export function offered(before: string): Grant | null {
  const last = standalone(before);
  if (last === null) return null;
  // offers.ts writes a URL only for a repository `owner/name#n` cannot name.
  const urls = last.matchAll(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\//g);
  if ([...urls].some((url) => namedShort(url[1] ?? ''))) return null;
  for (const [source, read] of QUESTIONS) {
    const m = new RegExp(source).exec(last);
    if (m !== null) return combine(NO_GRANT, { ...NO_GRANT, ...read(m) });
  }
  return null;
}

// A message that is a yes or a go-ahead and nothing more.
export function isReply(text: string): boolean {
  return YES.test(spoken(text));
}

export function grantOf(prompt: string, previousAnswer = ''): Grant {
  return isReply(prompt) ? (offered(previousAnswer) ?? NO_GRANT) : NO_GRANT;
}

const STEP_WORDS: readonly (readonly [NamedStep, RegExp])[] = [
  ['push', /\b(?:push|pushes|pushing|pushed|ship|ships|shipping|shipped)\b/i],
  ['push', /\b(?:delete|deletes|deleting|deleted)\b/i],
  [
    'pr',
    /\b(?:open|opens|opening|opened|create|creates|creating|created|make|making)\s+(?:(?:a|an|the|another)\s+)?(?:draft\s+)?(?:pr|pull\s+request)\b/i,
  ],
  ['merge', /\b(?:merge|merges|merging|merged)\b/i],
  ['approve', /\b(?:approve|approves|approving|approved)\b/i],
  [
    'release',
    /\b(?:release|releases|releasing|released|publish|publishes|publishing|published)\b/i,
  ],
];

// The steps a message names by their verbs, asked for or not.
export function stepsNamed(text: string): NamedStep[] {
  return [...new Set(STEP_WORDS.filter(([, word]) => word.test(text)).map(([step]) => step))];
}

// Why a yes granted nothing: the answer's last line asked about a step, and
// was not a question the offer tool writes.
export function unreadOffer(reply: string, previousAnswer: string): UnreadOffer | null {
  if (!isReply(reply) || offered(previousAnswer) !== null) return null;
  const last = (lines(previousAnswer).at(-1) ?? '').trim();
  if (!last.includes('?')) return null;
  const question = offered(last);
  const steps = [
    ...stepsNamed(last),
    ...(/\bcommit(?:ting)?\b/i.test(last) ? (['commit'] as const) : []),
    ...(question?.comment === true ? (['comment'] as const) : []),
  ];
  if (steps.length === 0) return null;
  if (ledIn(previousAnswer) && question !== null) {
    return {
      why: `their yes answered "${last}", but the line above it ended in a colon or comma, which reads as a condition on it; ask again with the same question alone in the answer's last paragraph, ${UNLED}`,
      steps,
    };
  }
  return {
    why: `their yes answered a question the gate does not read ("${last}"); ask again with the question mcp__review-cycle__offer gives, word for word and alone in the answer's last paragraph, ${UNLED}`,
    steps,
  };
}

export type Mandate = Readonly<{ epic: string }>;

// The job a typed message leaves running. Only the typed /pr-kit:do-epic
// starts one: prompt.submit carries a slash command as `command`, prose as
// none (measured on 2.1.334). Any other message that starts a turn ends it; one
// queued into the running turn does not.
export function mandateAfter(
  current: Mandate | null,
  command: { name: string; args: string } | undefined,
  startsTurn: boolean,
): Mandate | null {
  if (command?.name === 'pr-kit:do-epic') {
    const epic = /^#?(\S+)/.exec(command.args.trim())?.[1] ?? '';
    return EPIC_ID.test(epic) ? { epic } : null;
  }
  return startsTurn ? null : current;
}
