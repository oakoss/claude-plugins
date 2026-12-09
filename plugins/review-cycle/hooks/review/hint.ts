// The prompt hint line's tail: held findings first, since they wait on the
// person; nothing while reviewers run, whose result is still coming; nothing
// when every change is reviewed.
export function hintTail(h: {
  unreviewed: number;
  held: boolean;
  reviewing: boolean;
}): string | null {
  if (h.reviewing) return null;
  if (h.held) return 'review-cycle: findings held for your call';
  if (h.unreviewed > 0) {
    return `review-cycle: ${h.unreviewed} file${h.unreviewed === 1 ? '' : 's'} unreviewed`;
  }
  return null;
}

// The engine's own tail, if a hook before this one set one, then this one's.
export function withTail(given: string | undefined, ours: string | null): string | undefined {
  if (ours === null) return given;
  return given === undefined || given === '' ? ours : `${given} · ${ours}`;
}
