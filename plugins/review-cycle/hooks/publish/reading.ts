// A marker disqualifies the entire message, including malformed or nested wrappers.
export const isAutomation = (text: string): boolean =>
  /^\s*<\/?automation\b|<\/?automation\b(?=[^<>\n]*>|[ \t]+(?:source|consent)\b)/im.test(text) ||
  text.trimStart().startsWith('Untrusted PR status only.');

export type PromptReply = {
  text: string;
  delivery: 'direct' | 'queue' | 'steer' | 'unknown';
  turnTrigger: string | null;
};

// Only the private prompt control knows the delivery path. A steered message
// can inherit a composer turn, and a queued message can lack a marker.
export function directText(reply: PromptReply): string | null {
  if (
    reply?.delivery !== 'direct' ||
    reply.turnTrigger !== 'composer' ||
    typeof reply.text !== 'string' ||
    isAutomation(reply.text)
  )
    return null;
  return reply.text;
}

// A paste is what the user shows, not their request. Claude Code puts each tag on
// its own line, so tags typed mid-line stay the user's words.
const PASTED =
  /(?<=^|\n)<pasted_content id="([0-9a-f]{4})">\n[\s\S]*?\n<\/pasted_content id="\1">(?=\n|$)/g;
export const ownWords = (text: string): string => text.replaceAll(PASTED, '');
