// `codex review` prints its own verdict, which may or may not carry the
// receipt lines a brief asks for, but its log records every command it ran.
// Measured on codex-cli 0.162.1 with output redirected to a file: the log opens
// `OpenAI Codex v<version>`; each command is an `exec` line, the command ending
// ` in <cwd>`, then a status line, ` succeeded in <n>ms:` or
// ` exited <code> in <n>ms:`, then its output; a command Codex refuses appears
// only in an error line. The markers are colored only when FORCE_COLOR is set; with color, text
// inside a command's output, which is printed plain, cannot pass for a marker,
// and without it any status may be output, so every status is `guessed`.
// Commands run in parallel and nothing ties a status to its command, so every
// status read while commands overlap is `guessed` too.

export type CodexCommand = {
  command: string;
  cwd: string | null;
  // `unfinished`: the log ends with no status for it. `rejected`: Codex refused
  // to run it.
  status: 'succeeded' | 'exited' | 'rejected' | 'unfinished';
  exitCode: number | null;
  durationMs: number | null;
  // True when the status could belong to another command: it was read while
  // commands overlapped, or from a log without color.
  guessed: boolean;
  // True when the shell script runs more parts after one joined by `;`, a
  // newline, `||`, `|` or `&`: its exit code is the last part's, so an earlier
  // part's failure would not show.
  masked: boolean;
  firstOutputLine: string;
  lastOutputLine: string;
};

export type CodexLog = {
  // False when the text holds no Codex banner.
  recognized: boolean;
  // The `session id:` line of the banner; the review itself runs in a child
  // session whose rollout names this one as its `parent_thread_id`.
  sessionId: string | null;
  commands: CodexCommand[];
};

export type TokenUsage = {
  input: number;
  cachedInput: number;
  output: number;
  reasoningOutput: number;
  total: number;
};

// `sessions` counts the review's descendants: its child, and any session that
// child started, such as Codex's guardian.
export type CodexTokens =
  | ({ sessionId: string; sessions: number; unavailable?: never; running?: never } & TokenUsage)
  | {
      sessionId: string | null;
      unavailable: string;
      // Its rollout's last turn has not completed: Codex is still running.
      running?: true;
      sessions?: never;
      total?: never;
    };

type Run = (argv: readonly string[]) => Promise<{
  exitCode: number;
  stdout: string;
  stderr: string;
  isStdoutTruncated?: boolean;
}>;

const ESC = String.fromCodePoint(27);
const ANSI = new RegExp(`${ESC}\\[[0-9;]*m`, 'g');
const BANNER = /^OpenAI Codex v\S+/;
const SESSION = /^session id: ([0-9a-f-]{36})$/;
// Measured on codex-cli 0.164.0: each count event carries the running total,
// and a turn runs from `task_started` to `task_complete`.
const USAGE = /"type":"token_count","info":\{"total_token_usage":(\{[^}]*\})/g;
const EVENTS = String.raw`"type":"task_(started|complete)"|"type":"token_count","info":\{"total_token_usage":\{[^}]*\}`;
const TURN = /"type":"task_(started|complete)"/g;
const ROLLOUT_ID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/;
const STATUS = /^ (succeeded|exited (\d{1,9})) in (\d{1,9}(?:\.\d+)?)(ms|s):$/;
// With color, the bold command ends in a reset right before ` in <cwd>`.
const COLORED_CWD = new RegExp(`${ESC}\\[0m in (\\/.*)$`);
// Without color, greedy, so the split falls at the last ` in /`.
const CWD = /^(.*) in (\/.*)$/;
const REJECTED =
  /^\d{4}-\d\d-\d\dT\S+Z\s+ERROR .*exec_command failed: .*Rejected\(\\*"`(.*)` rejected/;
// Codex's own lines, which end a command's output in a log without color.
const SECTION = /^(codex|thinking|user|exec)$|^mcp: |^ERROR: |^warning: |^\d{4}-\d\d-\d\dT\S+Z\s/;
const MAX_LINE = 200;

const plain = (s: string) => s.replaceAll(ANSI, '');
// The refused command sits inside two levels of quoted strings.
const unescape = (s: string) => s.replaceAll(/\\(.)/g, '$1');
const clip = (s: string) => (s.length > MAX_LINE ? `${s.slice(0, MAX_LINE - 1)}…` : s);

type Line = { raw: string; text: string; colored: boolean };

const SHELL = /^(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+([\s\S]*)$/;

// The first shell word of `s`, with its quoting removed.
function shellWord(s: string): string {
  let out = '';
  let i = 0;
  while (i < s.length && !/\s/.test(s[i]!)) {
    const c = s[i]!;
    if (c === "'") {
      const end = s.indexOf("'", i + 1);
      out += s.slice(i + 1, end === -1 ? s.length : end);
      i = end === -1 ? s.length : end + 1;
    } else if (c === '"') {
      i++;
      while (i < s.length && s[i] !== '"') {
        if (s[i] === '\\' && '"\\$`'.includes(s[i + 1] ?? '')) i++;
        out += s[i] ?? '';
        i++;
      }
      i++;
    } else {
      if (c === '\\') i++;
      out += s[i] ?? '';
      i++;
    }
  }
  return out;
}

// Words that close or continue a compound command after a separator, rather
// than start a part that would replace the exit code.
const CLOSER = /^(?:then|else|elif|fi|esac)(?=$|[\s;&|)])/;
const HEREDOC = /^<<-?[ \t]*((?:\\.|'[^']*'|"[^"]*"|[^\s;&|<>()\\'"])+)/;
const escapeRegExp = (s: string) => s.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

// Backslash escapes count in every quote but a single one.
function quoteEnd(script: string, i: number): number {
  const q = script[i];
  let j = i + 1;
  while (j < script.length && script[j] !== q) j += q !== "'" && script[j] === '\\' ? 2 : 1;
  return Math.min(j + 1, script.length);
}

// Whether a part of `script` runs after a separator whose failure the exit
// code would hide: `;`, a newline, `||`, `|` or `&`. `&&` hides nothing, a
// newline after an operator continues the line, and text inside quotes,
// `$(…)`, backticks and heredoc bodies is not a separator.
export function masksFailure(command: string): boolean {
  const shell = SHELL.exec(command);
  const script = shell ? shellWord(shell[1] ?? '') : command;
  let separated = false;
  // A part has run since the last separator or operator, so a newline right
  // after `&&` or `|` separates nothing.
  let part = false;
  let substitution = 0;
  const heredocs: string[] = [];
  const begin = (): boolean => {
    if (separated) return true;
    part = true;
    return false;
  };
  const separate = (masks: boolean) => {
    if (part && masks) separated = true;
    part = false;
  };
  let i = 0;
  while (i < script.length) {
    const c = script[i]!;
    const next = script[i + 1] ?? '';
    if (substitution > 0) {
      if (c === "'" || c === '"' || c === '`') i = quoteEnd(script, i);
      else {
        if (c === '(') substitution++;
        if (c === ')') substitution--;
        i += c === '\\' ? 2 : 1;
      }
      continue;
    }
    if (c === '\\' || c === "'" || c === '"' || c === '`') {
      if (begin()) return true;
      i = c === '\\' ? i + 2 : quoteEnd(script, i);
      continue;
    }
    if (c === '$' && next === '(') {
      if (begin()) return true;
      substitution++;
      i += 2;
      continue;
    }
    if (c === '<' && next === '<') {
      if (script[i + 2] === '<') {
        i += 3;
        continue;
      }
      const word = HEREDOC.exec(script.slice(i));
      if (word) {
        heredocs.push(shellWord(word[1] ?? ''));
        i += word[0].length;
        continue;
      }
    }
    if (c === '\n') {
      let at = i + 1;
      // Skip each heredoc body through its delimiter line.
      for (const delimiter of heredocs.splice(0)) {
        const end = new RegExp(`^[ \\t]*${escapeRegExp(delimiter)}[ \\t]*$`, 'm').exec(
          script.slice(at),
        );
        if (!end) return false;
        at += end.index + end[0].length;
      }
      separate(true);
      i = at;
      continue;
    }
    if (c === '&' && next === '&') {
      separate(false);
      i += 2;
      continue;
    }
    const redirect = c === '&' && (next === '>' || /[<>]$/.test(script.slice(0, i)));
    // A backgrounded part's exit code never reaches the script's.
    if (c === '&' && !redirect && part) return true;
    if (c === ';' || c === '|' || (c === '&' && !redirect)) {
      separate(true);
      i += c === '|' && (next === '|' || next === '&') ? 2 : 1;
      continue;
    }
    if (c === '#' && (i === 0 || /\s/.test(script[i - 1]!))) {
      const end = script.indexOf('\n', i);
      i = end === -1 ? script.length : end;
      continue;
    }
    if (/\s/.test(c) || c === '(' || c === '{') {
      i++;
      continue;
    }
    // In command position, a block's end, or the next clause of an if or case,
    // starts no new part; a closed block is itself a part a later separator hides.
    if (!part && (c === ')' || c === '}' || CLOSER.test(script.slice(i)))) {
      separated = false;
      part = c === ')' || c === '}' || /^(?:fi|esac)\b/.test(script.slice(i));
      i += c === ')' || c === '}' ? 1 : (/^\w+/.exec(script.slice(i))?.[0].length ?? 1);
      continue;
    }
    if (begin()) return true;
    i++;
  }
  return false;
}

export function readCodexLog(log: string): CodexLog {
  const lines: Line[] = log
    .split(/\r?\n/)
    .map((raw) => ({ raw, text: plain(raw), colored: raw.includes(ESC) }));
  // Read from the markers, since a command's own output may be colored.
  const colored = lines.some((l) => l.colored && l.text === 'exec');
  const recognized = lines.some((l) => BANNER.test(l.text));
  // The banner precedes every command, so a later match is a command's output.
  const firstExec = lines.findIndex((l) => l.text === 'exec');
  const header = firstExec === -1 ? lines : lines.slice(0, firstExec);
  const sessionId = header.map((l) => SESSION.exec(l.text)?.[1]).find(Boolean) ?? null;
  // With color, only colored lines are markers; without it, any line is.
  const isMarker = (l: Line) => !colored || l.colored;
  const isExec = (l: Line | undefined) => l !== undefined && isMarker(l) && l.text === 'exec';
  const headerEnd = (l: Line): [string, string] | null => {
    if (colored) {
      const m = COLORED_CWD.exec(l.raw);
      return m ? [plain(l.raw.slice(0, m.index)), m[1] ?? ''] : null;
    }
    const m = CWD.exec(l.text);
    return m ? [m[1] ?? '', m[2] ?? ''] : null;
  };
  const commands: CodexCommand[] = [];
  const pending: CodexCommand[] = [];
  let justHeaded: CodexCommand | null = null;
  // Set once a status arrives while two commands are open, until none is.
  let overlapped = false;
  // The command whose output is being read.
  let reading: CodexCommand | null = null;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (isExec(line)) {
      const header: string[] = [];
      let cwd: string | null = null;
      let j = i + 1;
      for (; j < lines.length; j++) {
        const h = lines[j]!;
        // A header cut short ends at the next command.
        if (isExec(h)) break;
        const end = headerEnd(h);
        if (end) {
          header.push(end[0]);
          cwd = end[1];
          j++;
          break;
        }
        header.push(h.text);
      }
      const text = header.join('\n').trim();
      const command: CodexCommand = {
        command: text,
        cwd,
        status: 'unfinished',
        exitCode: null,
        durationMs: null,
        guessed: false,
        masked: masksFailure(text),
        firstOutputLine: '',
        lastOutputLine: '',
      };
      commands.push(command);
      pending.push(command);
      justHeaded = cwd === null ? null : command;
      reading = null;
      i = j;
      continue;
    }
    const status = isMarker(line) ? STATUS.exec(line.text) : null;
    const direct = justHeaded !== null && pending.includes(justHeaded);
    const command = direct ? justHeaded : pending[0];
    if (status && command) {
      // A command still open when another's status arrives could own it,
      // whether or not its own status ever comes.
      overlapped ||= pending.length > 1;
      pending.splice(pending.indexOf(command), 1);
      const code = status[2] === undefined ? 0 : Number(status[2]);
      command.status = code === 0 ? 'succeeded' : 'exited';
      command.exitCode = code;
      const n = Number(status[3]);
      command.durationMs = Math.round(status[4] === 's' ? n * 1000 : n);
      command.guessed = overlapped || !colored;
      if (pending.length === 0) overlapped = false;
      reading = command;
      justHeaded = null;
      i++;
      continue;
    }
    justHeaded = null;
    const rejected = isMarker(line) ? REJECTED.exec(line.text) : null;
    if (rejected) {
      const text = unescape(unescape(rejected[1] ?? ''));
      commands.push({
        command: text,
        cwd: null,
        status: 'rejected',
        exitCode: null,
        durationMs: null,
        guessed: !colored,
        masked: masksFailure(text),
        firstOutputLine: '',
        lastOutputLine: '',
      });
      reading = null;
    } else if (colored ? line.colored : SECTION.test(line.text)) {
      // Codex's own lines (`codex`, `thinking`, hook notes) end a command's output.
      reading = null;
    } else if (reading && line.text.trim() !== '') {
      const text = clip(line.text.trim());
      if (reading.firstOutputLine === '') reading.firstOutputLine = text;
      reading.lastOutputLine = text;
    }
    i++;
  }
  return { recognized, sessionId, commands };
}

// The last running total in a rollout's text, or null when it holds none or a
// count is missing: a missing count must not read as a measured 0.
export function lastTokenUsage(text: string): TokenUsage | null {
  const last = [...text.matchAll(USAGE)].at(-1)?.[1];
  if (last === undefined) return null;
  let u: Record<string, unknown>;
  try {
    u = JSON.parse(last) as Record<string, unknown>;
  } catch {
    return null;
  }
  const n = (k: string): number | null => {
    const v = u[k];
    return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
  };
  const usage = {
    input: n('input_tokens'),
    cachedInput: n('cached_input_tokens'),
    output: n('output_tokens'),
    reasoningOutput: n('reasoning_output_tokens'),
    total: n('total_tokens'),
  };
  return Object.values(usage).includes(null) ? null : (usage as TokenUsage);
}

const pad2 = (v: number) => String(v).padStart(2, '0');

// Codex files a rollout under the local date it started, which a UUIDv7
// session id carries. The days either side cover a review past midnight and a
// reader in another time zone; calendar days, since a day is not always 24 hours.
export function sessionDays(sessionId: string): string[] {
  const start = new Date(Number.parseInt(sessionId.replaceAll('-', '').slice(0, 12), 16));
  return [-1, 0, 1].map((n) => {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + n);
    return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`;
  });
}

// Sums the last total of every descendant session of `sessionId` under
// `sessions` (Codex's sessions directory). grep, not a file read: a review's
// rollout runs to megabytes, past what one read may copy.
export async function codexTokens(
  run: Run,
  exists: (path: string) => Promise<boolean>,
  sessions: string | null,
  sessionId: string | null,
): Promise<CodexTokens> {
  if (sessionId === null) return { sessionId, unavailable: 'the log names no session id' };
  if (sessions === null) return { sessionId, unavailable: 'neither CODEX_HOME nor HOME is set' };
  const no = (why: string): CodexTokens => ({ sessionId, unavailable: why });
  // grep exits 2 for a missing path even when another one matches.
  const dirs: string[] = [];
  for (const day of sessionDays(sessionId)) {
    if (await exists(`${sessions}/${day}`)) dirs.push(`${sessions}/${day}`);
  }
  if (dirs.length === 0) return no(`no rollouts under ${sessions} for the session's day`);
  const files: string[] = [];
  const seen = new Set([sessionId]);
  let parents = [sessionId];
  while (parents.length > 0) {
    const found = await run([
      'grep',
      '-rlF',
      '--include=rollout-*.jsonl',
      ...parents.flatMap((id) => ['-e', `"parent_thread_id":"${id}"`]),
      ...dirs,
    ]);
    if (found.isStdoutTruncated) return no('the list of child sessions passed 4 MiB');
    // A signal reads as exit 1, which only stderr tells from no match.
    if (found.exitCode > 1 || (found.exitCode === 1 && found.stderr.trim() !== '')) {
      return no(`grep exited ${found.exitCode}: ${found.stderr.trim()}`);
    }
    parents = [];
    for (const file of found.stdout.split('\n').filter(Boolean)) {
      const id = ROLLOUT_ID.exec(file)?.[1];
      if (id === undefined || seen.has(id)) continue;
      seen.add(id);
      files.push(file);
      parents.push(id);
    }
  }
  if (files.length === 0) return no(`no child session of ${sessionId} under ${dirs.join(', ')}`);
  const sum: TokenUsage = { input: 0, cachedInput: 0, output: 0, reasoningOutput: 0, total: 0 };
  for (const file of files) {
    const events = await run(['grep', '-oE', EVENTS, file]);
    if (events.isStdoutTruncated) return no(`the token counts in ${file} passed 4 MiB`);
    if (events.exitCode > 1 || (events.exitCode === 1 && events.stderr.trim() !== '')) {
      return no(`grep exited ${events.exitCode}: ${events.stderr.trim()}`);
    }
    if ([...events.stdout.matchAll(TURN)].at(-1)?.[1] !== 'complete') {
      return { sessionId, unavailable: `${file} has not finished`, running: true };
    }
    const usage = lastTokenUsage(events.stdout);
    if (usage === null) return no(`no token total in ${file}`);
    for (const k of Object.keys(sum) as (keyof TokenUsage)[]) sum[k] += usage[k];
  }
  return { sessionId, sessions: files.length, ...sum };
}
