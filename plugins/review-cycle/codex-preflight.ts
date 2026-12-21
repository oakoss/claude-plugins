import { codexReviewer } from './codex-review';
import { must } from './hooks/base/git';
import {
  assignedPublication,
  matchesDestination,
  publicationGate,
  type Assignment,
  type Publication,
  type ReviewHost,
} from './hooks/codex-publication';
import { actOnRefusal } from './hooks/publish/act-on';
import { offerOf, questionFor } from './hooks/publish/offers';
import { approvalLifetime, type ApprovalDisplay } from './scripts/codex-approval.mjs';

// Only a client that captures a reply directly in its prompt can provide this.
type Host = ReviewHost & {
  askDirect?: (display: ApprovalDisplay, write: Publication) => Promise<string>;
};

function affirmative(display: ApprovalDisplay, write: Publication, reply: unknown) {
  if (typeof reply !== 'string') return false;
  const text = reply.trim();
  if (!/^(?:yes|yes please|go ahead|do it)[.!]?$/i.test(text)) return false;
  const { offer } = offerOf(JSON.parse(display.action));
  return (
    !!offer &&
    actOnRefusal(
      offer,
      text,
      { text, before: display.question },
      { current: write.branch, defaults: [write.baseBranch] },
    ) === null
  );
}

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
  display: ApprovalDisplay,
  write: Publication,
) => Promise<{ decision: string }>;

function matches(
  request: NativeRequest,
  root: string,
  write: Publication,
  display: ApprovalDisplay,
) {
  const p = request.params;
  if (
    request.method !== 'item/commandExecution/requestApproval' ||
    p.kind !== 'command' ||
    p.cwd !== root ||
    !Array.isArray(p.availableDecisions) ||
    !p.availableDecisions.includes('accept') ||
    write.tool === 'mcp' ||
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

function independentAssignment(
  host: ReviewHost,
  work: Work,
  controller: AbortController,
): Assignment {
  const { root, git } = host;
  const threads = new Set<string>();
  return {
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
  };
}

type WorkflowHost = ReviewHost & {
  gh: ReviewHost['git'];
  ask: (question: string) => Promise<void>;
};

// Only the coordinator can opt an assigned task into writes. Keep native approvals preview-only.
export function codexWorkflow(host: WorkflowHost, work: Work, signal?: AbortSignal) {
  const controller = new AbortController();
  const { root, git, gh } = host;
  const gate = assignedPublication(
    { root, git, current: () => host.current() },
    independentAssignment(host, work, controller),
    async (write) => {
      const { repository, branch, baseBranch, head, base } = write;
      const slug = repository.slice('github.com/'.length);
      if (write.tool === 'git') {
        const target = `refs/heads/${branch}`;
        const destination = await must(
          'remote',
          git(['git', 'remote', 'get-url', '--push', '--all', write.remote], { cwd: root }),
        );
        const url = destination.stdout.trimEnd();
        if (!matchesDestination(repository, url) || controller.signal.aborted)
          throw new Error('Destination unavailable');
        await must(
          'push',
          git(
            [
              'git',
              'push',
              '--no-follow-tags',
              '--recurse-submodules=no',
              url,
              `${head}:${target}`,
            ],
            { cwd: root },
          ),
        );
        const tip = await must(
          'ls-remote',
          git(['git', 'ls-remote', '--refs', url, target], { cwd: root }),
        );
        if (tip.stdout.trimEnd() !== `${head}\t${target}`) throw new Error('Push unconfirmed');
        return 'pushed';
      }
      if (write.tool !== 'gh' || typeof host.ask !== 'function' || controller.signal.aborted)
        throw new Error('Cannot open PR');
      const created = await must(
        'create PR',
        gh(
          [
            'gh',
            'api',
            '--hostname',
            'github.com',
            '--method',
            'POST',
            `repos/${slug}/pulls`,
            '--input',
            '-',
          ],
          {
            cwd: root,
            stdin: JSON.stringify({
              head: branch,
              base: baseBranch,
              title: write.title,
              body: write.body,
              draft: write.draft,
            }),
          },
        ),
      );
      const pr = JSON.parse(created.stdout);
      if (
        !Number.isSafeInteger(pr?.number) ||
        pr.number <= 0 ||
        pr.state !== 'open' ||
        pr.merged !== false ||
        pr.head?.repo?.full_name !== slug ||
        pr.base?.repo?.full_name !== slug ||
        pr.head.ref !== branch ||
        pr.head.sha !== head ||
        pr.base.ref !== baseBranch ||
        pr.base.sha !== base ||
        pr.draft !== write.draft ||
        controller.signal.aborted
      )
        throw new Error('PR unconfirmed');
      await host.ask(questionFor({ step: 'merge', pulls: [`${slug}#${pr.number}`] }));
      return 'opened';
    },
  );
  function cancel() {
    controller.abort();
    gate.cancel();
    signal?.removeEventListener('abort', cancel);
  }
  if (signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, { once: true });
  return { ...gate, cancel };
}

// The App Server client owns the request and human renderer. Never register either as a model tool.
export function codexPreflight(host: Host, work: Work, signal?: AbortSignal) {
  const { root, git } = host;
  const controller = new AbortController();
  const gate = publicationGate(
    { root, git, current: () => host.current() },
    independentAssignment(host, work, controller),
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
      const result = await gate.preview();
      if (result !== 'approval-required') return result;
      const ask = host.askDirect;
      if (request ? !present : !ask) return result;
      const prompt = await gate.prepare();
      if (
        !prompt ||
        (request &&
          (JSON.stringify(prompt.display) !== binding ||
            !matches(request, root, prompt.write, prompt.display)))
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
          request && present
            ? present(request, prompt.display, prompt.write).then((r) => r?.decision === 'accept')
            : ask?.(prompt.display, prompt.write).then((reply) =>
                affirmative(prompt.display, prompt.write, reply),
              ),
        ]);
        if (response !== true || controller.signal.aborted) return 'unapproved';
      } finally {
        clearTimeout(timer);
        controller.signal.removeEventListener('abort', stop);
      }
      const proof = prompt.confirm();
      return await gate.preview(proof);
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
