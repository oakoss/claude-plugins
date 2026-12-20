import { expect, test } from 'vitest';

import { codexCommand } from '../../hooks/review/codex-command';
import { readCodexLog } from '../../hooks/review/codex-log';
import { coverage, hasReceipt, isReviewerType } from '../../hooks/review/witness';

test('Claude accepts a report header separately from grading its evidence', () => {
  const header = '## Review\n**execution:**\n- attempted-but-failed: none';
  expect(hasReceipt(header)).toBe(true);
  expect(hasReceipt(`a\nb\nc\nd\n${header}`)).toBe(false);
  expect(hasReceipt('execution: pnpm test\nFinding\nattempted-but-failed: none')).toBe(false);
  expect(isReviewerType('review-cycle:spec-conformance-analyzer')).toBe(true);
  expect(isReviewerType('review-cycle:cleanup')).toBe(false);
});

test('Claude credits only paths shown and unchanged at both observations', () => {
  const paths = ['stable', 'changed', 'restored', 'unseen'];
  const review = {
    type: 'review-cycle:code-reviewer',
    trees: ['before', 'after'] as const,
    reviewedPaths: paths.slice(0, 3),
  };
  const differences = new Map([
    ['before', new Set(['restored'])],
    ['after', new Set(['changed'])],
  ]);
  expect(coverage(paths, [review], differences).map((row) => row.state)).toEqual([
    'covered',
    'edited-after-review',
    'edited-after-review',
    'never-reviewed',
  ]);
});

test('Claude delegates confirmation to a confined Codex with the same intent and checks', () => {
  const request = {
    scope: { base: 'abc' },
    pass: 'confirmation',
    tier: 'full',
    effort: null,
    brief: 'Check rounding.',
    checks: 'pnpm test',
  } as const;
  const result = codexCommand(request, '/scratch', '/copy', 'high');
  if ('refused' in result) throw new Error(result.refused);
  expect(result.effort).toBe('low');
  expect(result.command).toContain("codex review --base 'abc'");
  expect(result.command).toContain('":workspace_roots"="read"');
  expect(result.command).toContain('network.enabled=false');
  expect(result.command).toContain(request.brief);
  expect(result.command).toContain(request.checks);
  expect(codexCommand({ ...request, brief: '$HOME' }, '/scratch', '/copy', null)).toHaveProperty(
    'refused',
  );
});

test('an uncolored Codex success cannot attest to an earlier command in the script', () => {
  const log = readCodexLog(
    "OpenAI Codex v0.162.1\nexec\n/bin/zsh -lc 'pnpm test; true' in /repo\n succeeded in 5ms:\nfailed",
  );
  expect(log.commands).toMatchObject([{ status: 'succeeded', guessed: true, masked: true }]);
});
