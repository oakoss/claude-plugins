// What the review gate says of a push: refuse it, or let it run with a note.
export type CoverageVerdict = { deny: string } | { note: string | null };

export function deny(reason: string): { deny: string } {
  return { deny: `review-cycle: ${reason}` };
}
