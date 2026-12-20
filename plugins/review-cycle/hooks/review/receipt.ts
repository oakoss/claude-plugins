import type { CodexCommand } from './codex-log';
import { combinedReview } from './combined';
import { assignmentFor, legId, type Provider, type ReviewRequest } from './request';
import { objectId } from './stored-reviews';
import { receiptLines } from './witness';

export type Task = ReturnType<typeof assignmentFor>;
export type Finding = Readonly<{
  path: string | null;
  line: number | null;
  severity: 'critical' | 'important' | 'minor' | 'suggestion';
  description: string;
  evidence: string;
  recommendation: string;
}>;

const text = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

function finding(v: unknown): v is Finding {
  return (
    record(v) &&
    (v.path === null || text(v.path)) &&
    (v.line === null ||
      (v.path !== null &&
        typeof v.line === 'number' &&
        Number.isSafeInteger(v.line) &&
        v.line > 0)) &&
    (v.severity === 'critical' ||
      v.severity === 'important' ||
      v.severity === 'minor' ||
      v.severity === 'suggestion') &&
    text(v.description) &&
    text(v.evidence) &&
    text(v.recommendation)
  );
}

type Check = Readonly<{
  command: string;
  status: 'passed' | 'failed' | 'uncertain' | 'unavailable';
  evidence: string;
  source: 'reported' | 'observed' | 'missing';
}>;

// Only the adapter can supply observations. It selects verification commands, excluding reads.
export function codexCheck(command: CodexCommand, outputFailed: boolean): Check {
  const uncertain = command.guessed || command.masked;
  return {
    command: command.command,
    status: uncertain
      ? 'uncertain'
      : command.status === 'succeeded' && !outputFailed
        ? 'passed'
        : 'failed',
    source: 'observed',
    evidence: command.lastOutputLine || command.firstOutputLine || command.status,
  };
}

type Stop = 'failed' | 'skipped' | 'timed-out' | 'cancelled' | 'capped' | 'dropped';
type Result =
  | { outcome: Stop; reason: string; observations?: readonly Check[]; verifiedAt?: number }
  | {
      outcome: 'completed';
      verifiedAt?: number;
      report: unknown;
      observedTrees: readonly [string, string];
      observations?: readonly Check[];
    };

function normalize(task: Task, result: Result) {
  if (result.outcome !== 'completed')
    return {
      outcome: result.outcome,
      reason: result.reason,
      checks: result.observations ?? [],
      verifiedAt: result.verifiedAt,
    };
  const { report, observedTrees, observations } = result;
  if (
    !record(report) ||
    report.version !== task.version ||
    report.passId !== task.passId ||
    report.legId !== task.legId ||
    !Array.isArray(report.findings) ||
    !report.findings.every(finding) ||
    !Array.isArray(report.checks) ||
    !observedTrees.every((id) => objectId(id)) ||
    observedTrees.length !== 2
  )
    throw new Error('Malformed or mismatched review report');
  const findings = report.findings.map(
    ({ path, line, severity, description, evidence, recommendation }: Finding) => ({
      path,
      line,
      severity,
      description,
      evidence,
      recommendation,
    }),
  );
  const reported = report.checks.map((item: unknown): Check => {
    if (
      !record(item) ||
      !text(item.command) ||
      !text(item.evidence) ||
      (item.status !== 'passed' && item.status !== 'failed' && item.status !== 'unavailable')
    )
      throw new Error('Malformed verification evidence');
    return {
      command: item.command,
      status: item.status,
      evidence: item.evidence,
      source: 'reported',
    };
  });
  const checks = [...(observations ?? reported)];
  for (const command of task.checks) {
    if (!checks.some((check) => check.command === command))
      checks.push({
        command,
        status: 'unavailable',
        source: 'missing',
        evidence: 'No result supplied',
      });
  }
  const answer = report.answer;
  const hasAnswer = typeof answer === 'string';
  const legacy = hasAnswer ? receiptLines(answer) : null;
  function grade(): 'unknown' | 'static-analysis-only' | 'partial' | 'executed' {
    if (observations === undefined && hasAnswer) {
      if (!legacy?.execution || !legacy.failed) return 'unknown';
      if (legacy.execution === 'none') return 'static-analysis-only';
    }
    if (
      !checks.some(
        (check) =>
          check.status === 'passed' &&
          (check.source === 'observed' || task.checks.includes(check.command)),
      )
    )
      return 'static-analysis-only';
    if (observations === undefined && legacy && legacy.failed !== 'none') return 'partial';
    return checks.every((check) => check.status === 'passed') ? 'executed' : 'partial';
  }
  return {
    outcome: 'completed' as const,
    verifiedAt: result.verifiedAt,
    observedTrees,
    treeMatches: observedTrees.every((tree) => tree === task.tree),
    findings,
    checks,
    grade: grade(),
    legacy,
  };
}

export type Runner = {
  provider: Provider;
  model: string;
  unavailable?: string;
  run: (task: Task) => Result | Promise<Result>;
};

async function execute(task: Task, runner?: Runner) {
  const start = Date.now();
  const run = async () => {
    if (runner && runner.provider !== task.leg.provider)
      return { outcome: 'failed' as const, reason: 'Wrong provider' };
    if (!runner || runner.unavailable !== undefined)
      return { outcome: 'skipped' as const, reason: runner?.unavailable ?? 'Provider unavailable' };
    try {
      return normalize(task, await runner.run(task));
    } catch (error) {
      return {
        outcome: 'failed' as const,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  };
  const result = await run();
  return {
    version: task.version,
    passId: task.passId,
    legId: task.legId,
    provider: task.leg.provider,
    model: runner?.model ?? null,
    required: task.leg.required,
    durationMs: Date.now() - start,
    ...result,
  };
}

export type ExecutionReceipt = Awaited<ReturnType<typeof execute>>;

// Cache the in-flight promise too. Only a new pass may spend the same leg again.
export function reviewPass(request: ReviewRequest, origin: 'coordinator' | 'reviewer') {
  if (origin !== 'coordinator') throw new Error('Reviewers cannot delegate reviews');
  const pending = new Map<string, Promise<ExecutionReceipt>>();
  function receipts() {
    return Promise.all(
      request.legs.map((leg) => pending.get(legId(leg)) ?? execute(assignmentFor(request, leg))),
    );
  }
  return {
    run(id: string, runner?: Runner) {
      const leg = request.legs.find((item) => legId(item) === id);
      if (!leg) throw new Error('Unknown review leg');
      const prior = pending.get(id);
      if (prior) return prior;
      const task = assignmentFor(request, leg);
      const attempt = Promise.resolve().then(() => execute(task, runner));
      pending.set(id, attempt);
      return attempt;
    },
    receipts,
    async summary(readCurrent: () => Promise<ReviewRequest>) {
      return combinedReview(request, await receipts(), readCurrent);
    },
  };
}
