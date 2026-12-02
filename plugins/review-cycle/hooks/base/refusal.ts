export function deny(reason: string): { deny: string } {
  return { deny: `review-cycle: ${reason}` };
}
