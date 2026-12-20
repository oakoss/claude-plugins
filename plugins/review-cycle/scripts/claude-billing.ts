// A subscription login can still consume usage credits. The installed CLI exposes
// no account-level prohibition on overages, so no status document authorizes a turn.
export function billingBlock(status: unknown): string | null {
  if (
    !status ||
    typeof status !== 'object' ||
    !('loggedIn' in status) ||
    status.loggedIn !== true ||
    !('authMethod' in status) ||
    status.authMethod !== 'claude.ai' ||
    !('apiProvider' in status) ||
    status.apiProvider !== 'firstParty' ||
    !('subscriptionType' in status) ||
    !['pro', 'max'].includes(String(status.subscriptionType)) ||
    'apiKeySource' in status
  )
    return 'Claude subscription authentication unverified';
  return 'Cannot verify that Claude usage credits and automatic fallback are disabled';
}
