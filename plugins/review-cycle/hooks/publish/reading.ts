// How pr-watch's Codex updates open (portable/updates.mjs). Relayed as a reply,
// one must not use up the question it reached.
const isStatusUpdate = (text: string): boolean =>
  text.trimStart().startsWith('Untrusted PR status only.');

export type PromptReply = {
  text: string;
  delivery: 'direct' | 'queue' | 'steer' | 'unknown';
  turnTrigger: string | null;
};

// Only the private prompt control knows the delivery path. A steered message
// can inherit a composer turn, and a queued one reads like a typed one.
export function directText(reply: PromptReply): string | null {
  if (
    reply?.delivery !== 'direct' ||
    reply.turnTrigger !== 'composer' ||
    typeof reply.text !== 'string' ||
    isStatusUpdate(reply.text)
  )
    return null;
  return reply.text;
}

// A paste is what the user shows, not their request. Claude Code puts each tag on
// its own line, so tags typed mid-line stay the user's words.
const PASTED =
  /(?<=^|\n)<pasted_content id="([0-9a-f]{4})">\n[\s\S]*?\n<\/pasted_content id="\1">(?=\n|$)/g;
export const ownWords = (text: string): string => text.replaceAll(PASTED, '');
