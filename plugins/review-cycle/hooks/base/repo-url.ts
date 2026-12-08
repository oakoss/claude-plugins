// Which repository a remote URL names. Pure.

// `host/owner/name`, lowercased, from `git@github.com:o/r.git`,
// `https://github.com/o/r` or `ssh://git@github.com/o/r.git`; null for a local
// path or anything else, which names no repository a pull request lives on.
export function repoOf(url: string): string | null {
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/)(.+)$/.exec(url);
  let host: string;
  let path: string;
  if (scp !== null && !url.includes('://')) {
    host = scp[1] ?? '';
    path = scp[2] ?? '';
  } else {
    try {
      const u = new URL(url);
      if (!['https:', 'http:', 'ssh:', 'git:'].includes(u.protocol)) return null;
      host = u.hostname;
      path = u.pathname;
    } catch {
      return null;
    }
  }
  const parts = path
    .replace(/^\/+/, '')
    .replace(/\.git\/?$/, '')
    .replace(/\/+$/, '')
    .split('/');
  if (host === '' || parts.length !== 2 || parts.some((x) => x === '')) return null;
  return `${host}/${parts.join('/')}`.toLowerCase();
}

// What two URLs of one repository share: its `host/owner/name`, or for a local
// path or other URL naming none, the URL itself.
export const remoteIdentity = (url: string): string => repoOf(url.trim()) ?? url.trim();
