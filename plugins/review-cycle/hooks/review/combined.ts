import type { ExecutionReceipt, Finding } from './receipt';
import { legId, type Provider, type ReviewRequest } from './request';

type Attribution = Finding & { provider: Provider; legId: string };
type Group = {
  path: string | null;
  line: number | null;
  severity: Finding['severity'];
  reports: Attribution[];
};

const rank = { critical: 0, important: 1, minor: 2, suggestion: 3 };

function grouped(receipts: readonly ExecutionReceipt[]) {
  const groups = new Map<string, Group>();
  for (const receipt of receipts) {
    if (receipt.outcome !== 'completed') continue;
    const seen = new Set<string>();
    for (const finding of receipt.findings) {
      const fingerprint = JSON.stringify(finding);
      if (seen.has(fingerprint)) continue;
      seen.add(fingerprint);
      const { path, line, severity, description } = finding;
      // A location groups reports for display. Without a line, match the claim too.
      const key = JSON.stringify([path, line, line === null ? description.trim() : null]);
      const group: Group = groups.get(key) ?? { path, line, severity, reports: [] };
      if (rank[severity] < rank[group.severity]) group.severity = severity;
      group.reports.push({ ...finding, provider: receipt.provider, legId: receipt.legId });
      groups.set(key, group);
    }
  }
  return [...groups.values()].toSorted((a, b) => rank[a.severity] - rank[b.severity]);
}

function verification(receipt: ExecutionReceipt) {
  if (receipt.outcome !== 'completed') return receipt.outcome;
  if (receipt.grade === 'unknown') return 'unknown';
  const observed = receipt.checks.filter((check) => check.source === 'observed');
  if (observed.some((check) => check.status === 'failed')) return 'failed';
  if (observed.some((check) => check.status === 'uncertain')) return 'uncertain';
  if (observed.some((check) => check.status === 'passed'))
    return receipt.checks.every((check) => check.source === 'observed' && check.status === 'passed')
      ? 'executed'
      : 'partial';
  return receipt.checks.some(
    (check) => check.source === 'reported' && check.status !== 'unavailable',
  )
    ? 'reported-only'
    : 'static-analysis-only';
}

export async function combinedReview(
  request: ReviewRequest,
  receipts: readonly ExecutionReceipt[],
  readCurrent: () => Promise<ReviewRequest>,
) {
  const stale: string[] = [];
  const missing: string[] = [];
  const optional: string[] = [];
  const matched: ExecutionReceipt[] = [];
  for (const leg of request.legs) {
    const id = legId(leg);
    const candidates = receipts.filter((item) => item.legId === id);
    const receipt = candidates[0];
    if (!receipt) {
      (leg.required ? missing : optional).push(id);
      continue;
    }
    if (
      candidates.length !== 1 ||
      receipt.version !== request.version ||
      receipt.passId !== request.passId ||
      receipt.provider !== leg.provider ||
      receipt.required !== leg.required
    ) {
      stale.push(id);
      continue;
    }
    matched.push(receipt);
    if (
      receipt.outcome === 'completed' &&
      (!receipt.treeMatches || receipt.observedTrees.some((tree) => tree !== request.tree))
    )
      stale.push(id);
    else if (receipt.outcome !== 'completed' || receipt.grade === 'unknown')
      (leg.required ? missing : optional).push(id);
  }
  if (receipts.some((receipt) => !request.legs.some((leg) => legId(leg) === receipt.legId)))
    stale.push('unexpected reviewer');
  const ordered = matched.toSorted((a, b) => a.legId.localeCompare(b.legId));
  const participants = ordered
    .filter((item) => item.outcome === 'completed')
    .filter((item) => !stale.includes(item.legId) && item.grade !== 'unknown');
  const checks = request.checks.map((command) => {
    const observations = ordered.flatMap((receipt) =>
      ('checks' in receipt ? receipt.checks : [])
        .filter((check) => check.command === command && check.source === 'observed')
        .map((check) => ({ legId: receipt.legId, ...check })),
    );
    const passed =
      observations.length > 0 &&
      observations.every(
        (item) =>
          item.status === 'passed' &&
          item.evidence.trim() !== '' &&
          participants.some((reviewer) => reviewer.legId === item.legId),
      );
    return { command, passed, observations };
  });
  try {
    const current = await readCurrent();
    if (request.base !== current.base) stale.push('base');
    if (request.head !== current.head) stale.push('head');
    if (request.tree !== current.tree) stale.push('tree');
    if (request.passId !== current.passId && stale.length === 0) stale.push('request');
  } catch {
    stale.push('current snapshot unavailable');
  }
  const incomplete =
    missing.length > 0 || participants.length === 0 || checks.some((check) => !check.passed);
  return {
    passId: request.passId,
    coverage: stale.length > 0 ? 'stale' : incomplete ? 'incomplete' : 'complete',
    stale,
    missingRequired: missing,
    missingOptional: optional,
    checks,
    reviewers: ordered.map((receipt) => ({
      legId: receipt.legId,
      provider: receipt.provider,
      model: receipt.model,
      required: receipt.required,
      outcome: receipt.outcome,
      reason: 'reason' in receipt ? receipt.reason : undefined,
      checks: 'checks' in receipt ? receipt.checks : [],
      verification: verification(receipt),
    })),
    findings: grouped(ordered),
  };
}
