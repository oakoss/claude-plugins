// Which pull requests a text names by one number, each as the repository it
// is in: `owner/name`, HERE for the session's own, `?/name` for a name alone
// that no full name in the text explains. Pure; act-on.ts reads a reply's
// question through it.

export const HERE = 'here';

const escaped = (n: string) => n.replaceAll(/\D/g, '');

// Whether a text names one pull request and no other, this one. An issue
// written `#12` counts as another, since nothing here tells them apart.
export function namesOnly(text: string, number: string, repo: string, here: string | null) {
  // A list counts whole: "PRs #446, 447 and 448".
  const lists = text.matchAll(
    /(?:#|\/pull\/|(?<!\w)(?:PRs?|pull requests?)\s+)(\d+(?:(?:,\s*(?:(?:and|or|then)\s+)?|\s+(?:and|or|then|&)\s+|-)#?\d+)*)(?!\w|\.\d)/gi,
  );
  const numbers = new Set([...lists].flatMap((m) => m[1]?.match(/\d+/g) ?? []));
  if (numbers.size !== 1 || !numbers.has(number)) return false;
  const found = mentionsOf(text, number, here);
  return found.size === 1 && found.has(repo);
}

export function mentionsOf(text: string, number: string, here: string | null): Set<string> {
  const n = escaped(number);
  const home = here?.toLowerCase() ?? null;
  // A markdown link names what its URL names, whatever its text says.
  const plain = text
    .replaceAll(/\[[^\]]*\]\(([^)\s]+)\)/g, ' $1 ')
    .replaceAll(/(?<![\w./-])(?:PR|pull request|pull)\s*#/gi, '#');
  const full = new Set<string>();
  const names: string[] = [];
  let bare = false;
  const url = new RegExp(
    String.raw`(?<![\w.-])(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\/pull\/${n}(?!\d)`,
    'gi',
  );
  for (const m of plain.matchAll(url)) full.add(m[1]?.toLowerCase() ?? '');
  const ref = new RegExp(String.raw`(?<![\w./#-])([\w.-]+(?:\/[\w.-]+)?)?#${n}(?!\w|\.\d)`, 'gi');
  for (const m of plain.matchAll(ref)) {
    const repo = m[1]?.toLowerCase();
    if (repo === undefined) bare = true;
    else if (repo.includes('/')) full.add(repo);
    else names.push(repo);
  }
  const found = new Set<string>();
  for (const repo of full) found.add(repo === home ? HERE : repo);
  if (bare) found.add(HERE);
  for (const name of new Set(names)) {
    const fits = [...full].filter((r) => r.endsWith(`/${name}`));
    // The session's repository explains a name only when no full name does.
    if (fits.length === 0 && home?.endsWith(`/${name}`)) fits.push(home);
    const only = fits.length === 1 ? fits[0] : undefined;
    found.add(only === undefined ? `?/${name}` : only === home ? HERE : only);
  }
  return found;
}
