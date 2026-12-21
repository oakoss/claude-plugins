// A marker disqualifies the entire message, including malformed or nested wrappers.
export const isAutomation = (text: string): boolean =>
  /<\/?automation\b/i.test(text) || text.trimStart().startsWith('Untrusted PR status only.');

// A paste is what the user shows, not their request. Claude Code puts each tag on
// its own line, so tags typed mid-line stay the user's words.
const PASTED =
  /(?<=^|\n)<pasted_content id="([0-9a-f]{4})">\n[\s\S]*?\n<\/pasted_content id="\1">(?=\n|$)/g;
export const ownWords = (text: string): string => text.replaceAll(PASTED, '');
