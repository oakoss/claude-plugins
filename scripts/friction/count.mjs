// Counts what review-cycle's gate said to the agent and to the user in Claude
// Code session transcripts. Pure: friction.mjs reads the files, this counts,
// and tests/friction.spec.ts pins it against synthetic lines.

const PREFIX = /^(review-cycle: )+/;
const RELOAD = /^(\S+ changed — )?reload(ed|\s+failed)\b/;

// A message's class: its cause, up to the first sentence or clause break, with
// quoted parts and numbers folded so one refusal reads the same each time.
export function classOf(text) {
  const cause = text
    .replace(/^<tool_use_error>/, '')
    .replace(PREFIX, '')
    .split(/\. |: | \(|\n/)[0]
    .replaceAll(/`[^`]*`/g, '`…`')
    .replaceAll(/\d+/g, 'N');
  return cause.split(/\s+/).slice(0, 8).join(' ').trim();
}

// One transcript entry's gate message, or null: `refusal` stopped a tool call,
// `note` was added to the agent's context, `notice` was shown to the user.
export function gateMessage(entry) {
  if (entry.type === 'user' && Array.isArray(entry.message?.content)) {
    for (const part of entry.message.content) {
      const text = typeof part.content === 'string' ? part.content : '';
      if (part.type === 'tool_result' && text.startsWith('<tool_use_error>review-cycle: ')) {
        return { kind: 'refusal', text };
      }
    }
  }
  const a = entry.attachment;
  if (entry.type === 'attachment' && a?.type === 'hook_additional_context') {
    const text = (a.content ?? []).find((c) => typeof c === 'string' && PREFIX.test(c));
    if (text) return { kind: 'note', text };
  }
  // Claude Code itself announces a plugin's reload under the plugin's name.
  const text = entry.type === 'system' && typeof entry.content === 'string' ? entry.content : '';
  const own = text.replace(PREFIX, '');
  if (own !== text && !RELOAD.test(own)) return { kind: 'notice', text };
  return null;
}

// A prompt the user typed, not one a hook, a plugin, a background task or the
// harness injected under the user's role. Recent transcripts mark it with
// origin.kind; older ones are read from the text.
const INJECTED =
  /^(<task-notification|<command-|<local-command|This session is being continued|The \S+ plugin sent a message|Another Claude session)/;
const isTurn = (entry) => {
  if (entry.type !== 'user' || entry.isMeta) return false;
  if (entry.origin !== undefined) return entry.origin?.kind === 'human';
  const text = entry.message?.content;
  return typeof text === 'string' && !INJECTED.test(text);
};

// The counts for one session's entries, those before `since` left out:
// `refused` counts the turns that met at least one refusal.
export function sessionOf(entries, since = 0, trim = true) {
  const s = { turns: 0, refused: 0, refusal: {}, note: {}, notice: {} };
  let marked = false;
  let cut = false;
  for (const entry of entries) {
    if (Date.parse(entry.timestamp ?? '') < since) {
      cut = true;
      continue;
    }
    if (isTurn(entry)) {
      s.turns++;
      marked = false;
    }
    const m = gateMessage(entry);
    // In a session the window cut into, what came before its first turn
    // answers a turn outside it; `trim` false counts it, where no rate is read.
    if (!m || (trim && cut && s.turns === 0)) continue;
    s[m.kind][classOf(m.text)] = (s[m.kind][classOf(m.text)] ?? 0) + 1;
    if (m.kind === 'refusal' && !marked && s.turns > 0) {
      s.refused++;
      marked = true;
    }
  }
  return s;
}

const total = (byClass) => Object.values(byClass).reduce((n, k) => n + k, 0);
const ranked = (byClass) =>
  Object.entries(byClass)
    .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([cause, count]) => ({ cause, count }));

// Totals across sessions with any turn, and the classes by count. A subagent's
// prompts are its parent's, not the user's, so pass `all` to count its
// sessions whatever their turns, and read no rate from them.
export function frictionOf(sessions, all = false) {
  const active = all ? sessions : sessions.filter((s) => s.turns > 0);
  const merged = { refusal: {}, note: {}, notice: {} };
  for (const s of active) {
    for (const kind of Object.keys(merged)) {
      for (const [c, n] of Object.entries(s[kind])) merged[kind][c] = (merged[kind][c] ?? 0) + n;
    }
  }
  return {
    sessions: active.length,
    turns: active.reduce((n, s) => n + s.turns, 0),
    refusedTurns: active.reduce((n, s) => n + s.refused, 0),
    refusals: total(merged.refusal),
    notes: total(merged.note),
    notices: total(merged.notice),
    byRefusal: ranked(merged.refusal),
    byNote: ranked(merged.note),
    byNotice: ranked(merged.notice),
  };
}
