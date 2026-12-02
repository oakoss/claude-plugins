// What a typed message grants, read once against the answer it follows, and
// the consent of the turn it starts.

import type { Grant, UnreadOffer } from './consent';
import { grantOf, unreadOffer } from './exact';

// A paste is what the user shows, not their request. Claude Code puts each tag on
// its own line, so tags typed mid-line stay the user's words.
const PASTED =
  /(?<=^|\n)<pasted_content id="([0-9a-f]{4})">\n[\s\S]*?\n<\/pasted_content id="\1">(?=\n|$)/g;
export const ownWords = (text: string): string => text.replaceAll(PASTED, '');

export type Consent = {
  grant: Grant;
  // Why the reply granted nothing the agent's offer named, for refusals.
  unread: UnreadOffer | null;
  // The message its grant came from.
  said: string | null;
};

// Only a bare yes to the offered question grants.
export function consentOf(text: string, before: string): Consent {
  return { grant: grantOf(text, before), unread: unreadOffer(text, before), said: text };
}
