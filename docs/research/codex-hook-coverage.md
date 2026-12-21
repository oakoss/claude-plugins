# Codex hook coverage

Run `node scripts/probe-hooks.mjs` from the repository root. The probe uses a temporary
home, a loopback Responses fixture, a local stdio MCP server and the installed Codex
binary. It creates trust state only for its own fixture definitions. Its command and
MCP handlers log independent traces. The model responses are scripted. The tools run.

## Observed on macOS with codex-cli 0.179.0

| Host and path | Command and MCP handler events |
| --- | --- |
| `codex exec` and `codex app-server` normal turn | SessionStart, UserPromptSubmit, PreToolUse and PostToolUse for each successful call, Stop |
| CLI SIGINT and App Server `turn/interrupt` during an MCP call | UserPromptSubmit, PreToolUse, Interrupt. Neither PostToolUse nor Stop ran. |
| App Server direct `mcpServer/tool/call` | Neither tool hook ran. The MCP server received the call even under explicit denial. |

Both handlers saw the same name and `tool_use_id` before and after each call.
The fixture pairs were `Bash` / `shell1` for `exec_command`, `apply_patch` / `patch1`
and `mcp__probe__ping` / `ping1`. The IDs came from the scripted calls.
Use the workspace and call ID together when correlating edits.

| PreToolUse fixture on both hosts | Observed outcome for all three tools |
| --- | --- |
| Untrusted definitions | No fixture hooks ran. Tools executed. |
| Changed command and MCP definitions | Both modified handlers skipped. Unchanged post hooks still ran. |
| Missing MCP hook server | Handler failed. Tools executed. |
| Command exit 1 with stderr or exit 2 with empty stderr | Handler failed. Tools executed. |
| Command exit 2 with stderr | Blocked, no post hook. |
| Explicit JSON denial from either handler | Blocked, no post hook. |

The probe printed `app-server + exec mcp-deny blocked` and
`Direct app-server ping reached MCP without tool hooks, including under explicit deny.`
Require authorization at the publication boundary. A post hook can arrive without a
pre hook. The MCP server received the interrupted call before either Interrupt handler ran.
Reconcile the destination before retrying an interrupted write.

## Approval provenance

On Codex CLI 0.179.0, `node scripts/probe-hooks.mjs` submitted a forged approval
with `thread/queue/add`. The local Responses fixture received it with the user
role. The probe printed `queued user message denied`, `simulated click accepted`,
`direct MCP denied` and `exec shell + MCP missing provenance denied`. It used
an echo command and a local MCP ping. The positive case simulates a trusted
UI callback. It establishes no desktop or unattended approval capability.

The same probe sent “yes” and “merge PR 123” programmatically through both
`turn/start` and `thread/queue/add`. Both appeared as user messages with
the same prompt hook fields. Neither path proved human authorship. The
private prompt fixture in `git-trees.spec.ts` simulates the client capturing
a direct answer before it enters the message stream.

Keep one `approvalChannel()` from the review-cycle script `codex-approval.mjs`
inside the preview client. Derive the scope there from the live
session, turn, call, shell or MCP path, Claude action input, resolved
`host/owner/repo` and target, base, head, tree, review pass ID and SHA-256
digest of the exact write payload. Show the action, destination, reviewed
revision and actual payload to the human. Keep the returned `confirm` callback
private to that control. Never expose it to an agent, RPC caller or message
handler. Without that separation, keep publication disabled.

Call `consume` with the freshly resolved scope and original in-memory proof
when confirming a preview. Every attempt consumes the decision. Replacement,
cancellation, restart or five minutes from the request invalidate it. Call
`cancel` on interruption. Verify review coverage independently.

## Limits

The direct call exercises the local App Server API. ChatGPT desktop, Codex desktop
UI routing and remote orchestration remain unverified. Keep their coverage unknown.
The [Codex hooks reference](https://developers.openai.com/codex/hooks/) describes
trust and event templates. Repeat the probe after a host update.

For Claude Code 2.1.353, `claude plugin test ./plugins/review-cycle` reported
`860 pass` and `0 fail`, including simulated MCP publication and interruption cases.
The Claude test kit does not establish live host trust or direct-call behavior.
