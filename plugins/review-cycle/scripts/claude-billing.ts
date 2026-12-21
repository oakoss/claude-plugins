import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const restricted = Object.freeze([
  '--safe-mode',
  '--restricted',
  '--strict-mcp-config',
  '--settings',
  JSON.stringify({ fallbackModel: [], switchModelsOnFlag: false }),
  '--model',
  'sonnet',
]);

const day = 86_400_000;
const verifiedVersion = '2.1.353';
export class UnverifiedVersion extends Error {}
const helper = fileURLToPath(new URL('claude-usage.py', import.meta.url));
type Options = {
  cwd: string;
  env: Record<string, string>;
  encoding: 'utf8';
  killSignal: 'SIGKILL';
};

function identity(binary: string, options: Options) {
  const auth = spawnSync(binary, [...restricted, 'auth', 'status', '--json'], {
    ...options,
    timeout: 10_000,
  });
  if (auth.error || auth.status !== 0) return null;
  let login;
  try {
    login = JSON.parse(auth.stdout);
  } catch {
    return null;
  }
  if (
    login?.loggedIn !== true ||
    login.storedClaudeAiLogin !== true ||
    login.apiProvider !== 'firstParty' ||
    login.authMethod !== 'claude.ai' ||
    !['pro', 'max'].includes(login.subscriptionType) ||
    'apiKeySource' in login ||
    typeof login.email !== 'string' ||
    !login.email ||
    !login.orgId ||
    login.orgId !== login.storedLoginOrganizationUuid ||
    !(Date.parse(login.loginExpiresAt) > Date.now())
  )
    return null;
  return {
    email: login.email,
    key: JSON.stringify([
      login.email,
      login.orgId,
      login.subscriptionType,
      login.planTier,
      login.loginExpiresAt,
    ]),
  };
}

function dialog(binary: string, options: Options, email: string, usage: boolean) {
  const probe = spawnSync(
    '/usr/bin/python3',
    ['-I', helper, usage ? 'usage' : 'status', verifiedVersion, binary, ...restricted],
    {
      ...options,
      env: { ...options.env, TERM: 'xterm-256color' },
      timeout: 18_000,
    },
  );
  if (probe.error || typeof probe.stdout !== 'string') return false;
  const lines = new Set(probe.stdout.split('\n').map((line) => line.trim()));
  for (const line of lines) {
    const version = /^Version: (\d+\.\d+\.\d+)$/.exec(line)?.[1];
    if (version && version !== verifiedVersion)
      throw new UnverifiedVersion(
        `Claude Code ${version} detected. Subscription controls verified only for ${verifiedVersion}.`,
      );
  }
  if (probe.status !== 0) return false;
  if (/failed|unavailable|could not|error|managed settings/i.test(probe.stdout)) return false;
  // Only accept the CLI and settings sources whose fallback controls we verified.
  if (
    !lines.has(`Version: ${verifiedVersion}`) ||
    !lines.has(`Email: ${email}`) ||
    !lines.has('Model: sonnet (claude-sonnet-5-5)') ||
    !lines.has('Setting sources: Command line arguments')
  )
    return false;
  if (!usage) return true;
  return (
    lines.has('Current week (all models)') &&
    lines.has('Usage credits are off · /usage-credits to turn them on') &&
    !/refreshing usage|usage credits are on|100% used/i.test(probe.stdout)
  );
}

type Proof = { key: string; verifiedAt: number };

// One instance per coordinator session, shared across its review cycles.
export function subscriptionSession(binary: string) {
  let proof: Proof | undefined;
  let pending: { key: string; result: Promise<Proof | undefined> } | undefined;
  function invalidate() {
    proof = undefined;
    pending = undefined;
  }
  function fresh(value: Proof, key: string) {
    const age = Date.now() - value.verifiedAt;
    return value.key === key && age >= 0 && age < day;
  }
  async function verify(options: Options) {
    const account = identity(binary, options);
    if (!account) {
      invalidate();
      return;
    }
    if (proof && fresh(proof, account.key)) {
      if (dialog(binary, options, account.email, false)) return proof;
      invalidate();
      return;
    }
    if (pending?.key === account.key) return pending.result;
    invalidate();
    const result = Promise.resolve().then(() => {
      if (pending?.result !== result) return;
      pending = undefined;
      if (!dialog(binary, options, account.email, true)) return;
      proof = { key: account.key, verifiedAt: Date.now() };
      return proof;
    });
    pending = { key: account.key, result };
    return result;
  }
  function current(value: Proof, options: Options) {
    const account = identity(binary, options);
    return proof === value && account !== null && fresh(value, account.key);
  }
  return { verify, current, invalidate };
}
