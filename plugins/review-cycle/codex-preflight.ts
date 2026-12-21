import { codexReviewer } from './codex-review';
import {
  previewGate,
  type Assignment,
  type Publication,
  type ReviewHost,
} from './hooks/codex-publication';
import { approvalChannel, approvalLifetime } from './scripts/codex-approval.mjs';

type Host = Omit<ReviewHost, 'approval'>;
type Work = Omit<Assignment, 'reviewer' | 'check'>;
type NativeRequest = {
  method: string;
  id: string | number;
  params: {
    threadId: string;
    turnId: string;
    itemId: string;
    cwd: string;
    command: string;
    kind: string;
    availableDecisions: unknown[];
  };
};

type Present = (
  request: NativeRequest,
  display: object,
  write: Publication,
) => Promise<{ decision: string }>;

function matches(request: NativeRequest, root: string, write: Publication, display: object) {
  const p = request.params;
  if (
    request.method !== 'item/commandExecution/requestApproval' ||
    p.kind !== 'command' ||
    p.cwd !== root ||
    !Array.isArray(p.availableDecisions) ||
    !p.availableDecisions.includes('accept') ||
    write.tool === 'mcp' ||
    !('session' in display && 'turn' in display && 'call' in display) ||
    p.threadId !== display.session ||
    p.turnId !== display.turn ||
    p.itemId !== display.call
  )
    return false;
  const command =
    write.tool === 'git'
      ? `git push --dry-run ${write.remote} ${write.head}:refs/heads/${write.branch}`
      : `gh pr create --dry-run --repo ${write.repository} --head ${write.branch} --base ${write.baseBranch}${write.draft ? ' --draft' : ''}`;
  return (
    p.command === command ||
    ['/bin/zsh', '/bin/bash'].some((shell) => p.command === `${shell} -lc '${command}'`)
  );
}

// The App Server client owns the request and human renderer. Never register either as a model tool.
export function codexPreflight(host: Host, work: Work, signal?: AbortSignal) {
  const { root, git } = host;
  const threads = new Set<string>();
  const controller = new AbortController();
  const gate = previewGate(
    { root, git, current: () => host.current(), approval: approvalChannel() },
    {
      ...work,
      settings: () => work.settings(),
      reviewer(id) {
        if (!id.startsWith('codex/')) return;
        let session: string | undefined;
        const runner = codexReviewer(root, controller.signal, (thread) => {
          if (threads.has(thread)) throw new Error('Expected an independent Codex thread');
          threads.add(thread);
          session = thread;
        });
        return { ...runner, session: () => session };
      },
      async check(request, command) {
        if (controller.signal.aborted || command !== 'git diff --check')
          throw new Error('Unsupported check');
        const result = await git(
          [
            'git',
            '--no-replace-objects',
            'diff',
            '--check',
            '--no-ext-diff',
            '--no-textconv',
            request.base,
            request.head,
            '--',
          ],
          { cwd: root },
        );
        return result.exitCode;
      },
    },
  );
  function cancel() {
    controller.abort();
    gate.cancel();
    signal?.removeEventListener('abort', cancel);
  }
  if (signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, { once: true });

  let busy = false;
  const seen = new Set<string | number>();
  async function run(request?: NativeRequest, present?: Present) {
    if (busy) return 'busy';
    if (controller.signal.aborted) return 'unapproved';
    busy = true;
    try {
      let binding: string | undefined;
      if (request) {
        if (
          seen.has(request.id) ||
          !(typeof request.id === 'string' ? request.id.trim() : Number.isSafeInteger(request.id))
        )
          return 'unapproved';
        seen.add(request.id);
        const candidate = await gate.prepare();
        if (!candidate || !matches(request, root, candidate.write, candidate.display))
          return 'unapproved';
        binding = JSON.stringify(candidate.display);
      }
      const result = await gate.publishAssigned();
      if (result !== 'approval-required' || !request || !present) return result;
      const prompt = await gate.prepare();
      if (
        !prompt ||
        JSON.stringify(prompt.display) !== binding ||
        !matches(request, root, prompt.write, prompt.display)
      )
        return 'unapproved';
      if (controller.signal.aborted) return 'unapproved';
      const interrupted = Promise.withResolvers<null>();
      const stop = () => interrupted.resolve(null);
      controller.signal.addEventListener('abort', stop, { once: true });
      const timer = setTimeout(stop, approvalLifetime);
      try {
        const response = await Promise.race([
          interrupted.promise,
          present(request, prompt.display, prompt.write),
        ]);
        if (response?.decision !== 'accept' || controller.signal.aborted) return 'unapproved';
      } finally {
        clearTimeout(timer);
        controller.signal.removeEventListener('abort', stop);
      }
      const proof = prompt.confirm();
      return await gate.publish(proof);
    } catch {
      cancel();
      return 'unavailable';
    } finally {
      busy = false;
    }
  }
  return {
    preview: () => run(),
    receipts: gate.receipts,
    cancel,
    async onApproval(request: NativeRequest, present: Present) {
      // The native command must never execute, even after a successful preview.
      return { decision: 'cancel' as const, status: await run(request, present) };
    },
  };
}
