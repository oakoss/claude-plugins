import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { promisify } from 'node:util';

import { expect, test } from 'vitest';

import { skillText } from '../../../../tests/skills';

const skill = skillText('pr-kit', 'get-pr-comments');

test.for(['pulls/17/reviews', 'issues/17/comments', 'commits/abc/check-runs'])(
  'the reader fetches feedback past item 100 from %s',
  async (route, { onTestFinished }) => {
    const path = `/repos/fixture/ledger/${route}`;
    const checks = route.endsWith('check-runs');
    const reviews = route.endsWith('reviews');
    const line = skill
      .replaceAll('<owner>/<repo>', 'fixture/ledger')
      .replaceAll('<number>', '17')
      .replaceAll('<headRefOid>', 'abc')
      .split('\n')
      .find((s) => s.includes(path.slice(1)));
    const [, pagination, endpoint, filter] =
      /^gh api (--paginate )?'([^']+)' --jq '([^']+)'$/.exec(line ?? '') ?? [];
    expect(endpoint).toBe(`${path.slice(1)}?per_page=100`);
    if (!endpoint || !filter) throw new Error(`Missing feedback command for ${route}`);

    const requests: string[] = [];
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://api.github.localhost');
      requests.push(`${req.method} ${url.pathname}${url.search}`);
      const last = url.searchParams.get('page') === '2';
      if (!last) res.setHeader('Link', `<${url.href}&page=2>; rel="next"`);
      res.setHeader('Content-Type', 'application/json');
      const row = checks
        ? {
            app: { slug: 'pullfrog' },
            name: last ? 'Verdict' : 'Run',
            status: 'completed',
            conclusion: 'success',
          }
        : {
            user: { login: 'pullfrog[bot]' },
            body: last ? 'Last feedback' : 'Earlier feedback',
            ...(reviews && {
              state: last ? 'APPROVED' : 'COMMENTED',
              submitted_at: '2026-12-20T12:00:00Z',
              commit_id: 'abc',
            }),
          };
      const page = last ? [row] : Array.from({ length: 100 }, () => row);
      res.end(JSON.stringify(checks ? { check_runs: page } : page));
    });
    onTestFinished(() => {
      server.close();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture port');

    // gh uses HTTP for github.localhost, so a loopback proxy can serve its real pagination requests.
    const { stdout } = await promisify(execFile)(
      'gh',
      ['api', ...(pagination ? [pagination.trim()] : []), endpoint, '--jq', filter],
      {
        env: {
          PATH: process.env.PATH,
          GH_HOST: 'github.localhost',
          GH_TOKEN: 'fixture',
          GH_NO_UPDATE_NOTIFIER: '1',
          HTTP_PROXY: `http://127.0.0.1:${address.port}`,
        },
        timeout: 5000,
      },
    );
    expect(requests).toEqual([`GET ${path}?per_page=100`, `GET ${path}?per_page=100&page=2`]);
    const rows = stdout
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s));
    expect(rows).toHaveLength(101);
    if (checks) {
      expect(rows[0].name).toBe('Run');
      expect(rows.at(-1)).toEqual({
        app: 'pullfrog',
        name: 'Verdict',
        status: 'completed',
        conclusion: 'success',
      });
      return;
    }
    expect(rows.at(-1)).toMatchObject({ author: 'pullfrog[bot]', body: 'Last feedback' });
    if (reviews) {
      expect(rows[0].state).toBe('COMMENTED');
      expect(rows.at(-1)).toMatchObject({
        state: 'APPROVED',
        submitted_at: '2026-12-20T12:00:00Z',
        commit_id: 'abc',
      });
    }
  },
);
