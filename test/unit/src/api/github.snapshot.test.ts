import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { githubApi } from '../../../../src/api/github.js';

function makeHeaders(values: Record<string, string> = {}) {
  return {
    get(name: string) {
      return values[name.toLowerCase()] ?? values[name] ?? null;
    },
  };
}

describe('githubApi.getRepoSnapshot', () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('maps GraphQL repository snapshot to dashboard repo + languages', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        path?: string;
        method?: string;
        query: string;
        variables: Record<string, string>;
      };
      expect(_url).toBe('/api/github');
      expect(body).toMatchObject({ path: '/graphql', method: 'POST' });
      expect(body.variables).toEqual({ owner: 'owner', name: 'repo' });
      expect(body.query).toContain('DashboardRepoSnapshot');
      expect(body.query).toContain('languages(first: 100');

      return {
        ok: true,
        status: 200,
        headers: makeHeaders({
          'x-ratelimit-limit': '5000',
          'x-ratelimit-remaining': '4999',
          'x-ratelimit-reset': '1700000000',
          'x-ratelimit-used': '1',
        }),
        json: async () => ({
          data: {
            repository: {
              databaseId: 123,
              name: 'repo',
              nameWithOwner: 'owner/repo',
              description: 'desc',
              url: 'https://github.com/owner/repo',
              stargazerCount: 10,
              forkCount: 2,
              watchers: { totalCount: 4 },
              issues: { totalCount: 6 },
              licenseInfo: { name: 'MIT License', spdxId: 'MIT' },
              createdAt: '2024-01-01T00:00:00Z',
              updatedAt: '2024-01-02T00:00:00Z',
              pushedAt: '2024-01-03T00:00:00Z',
              primaryLanguage: { name: 'TypeScript' },
              defaultBranchRef: { name: 'main' },
              owner: { login: 'owner', avatarUrl: 'https://example.com/avatar.png' },
              languages: {
                edges: [
                  { size: 1200, node: { name: 'TypeScript' } },
                  { size: 300, node: { name: 'CSS' } },
                ],
              },
            },
          },
        }),
      } as Response;
    });

    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    const snapshot = await githubApi.getRepoSnapshot('owner', 'repo');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(snapshot.repo.full_name).toBe('owner/repo');
    expect(snapshot.repo.id).toBe(123);
    expect(snapshot.repo.owner.avatar_url).toBe('https://example.com/avatar.png');
    expect(snapshot.languages).toEqual({
      TypeScript: 1200,
      CSS: 300,
    });
  });

  it('loads contributors with a single REST request and no GraphQL', async () => {
    const list = [{ login: 'alice', avatar_url: '', html_url: '', contributions: 2 }];
    const fetchMock = vi.fn(async (url: string) => {
      expect(new URL(url).searchParams.get('path')).toBe('/repos/owner/repo/contributors?per_page=30');
      return new Response(JSON.stringify(list), { status: 200 });
    });
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    await expect(githubApi.getContributors('owner', 'repo')).resolves.toEqual(list);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fetches monthly issue/pr counts in one GraphQL request', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-15T00:00:00Z'));

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        path?: string;
        method?: string;
        query: string;
        variables: Record<string, string>;
      };

      expect(_url).toBe('/api/github');
      expect(body.path).toBe('/graphql');
      expect(body.method).toBe('POST');
      expect(body.query).toContain('query MonthlyIssuePrCounts');
      expect(body.query).toContain('issue_');
      expect(body.query).toContain('pr_');
      expect(Object.keys(body.variables).length).toBe(6);

      return {
        ok: true,
        status: 200,
        headers: makeHeaders({
          'x-ratelimit-limit': '5000',
          'x-ratelimit-remaining': '4999',
          'x-ratelimit-reset': '1700000000',
          'x-ratelimit-used': '1',
        }),
        json: async () => ({
          data: {
            issue_2026_01: { issueCount: 5 },
            pr_2026_01: { issueCount: 2 },
            issue_2026_02: { issueCount: 7 },
            pr_2026_02: { issueCount: 3 },
            issue_2026_03: { issueCount: 4 },
            pr_2026_03: { issueCount: 1 },
          },
        }),
      } as Response;
    });

    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    const counts = await githubApi.getMonthlyIssuePrCounts('owner', 'repo', 3);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(counts).toEqual([
      { month: '2026-01', issues: 5, pullRequests: 2 },
      { month: '2026-02', issues: 7, pullRequests: 3 },
      { month: '2026-03', issues: 4, pullRequests: 1 },
    ]);

    vi.useRealTimers();
  });
});

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers });
}

function stubGitHub(graphql: () => Response, rest: (path: string) => Response) {
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) =>
    init?.method === 'POST' ? graphql() : rest(new URL(url).searchParams.get('path') ?? ''),
  ) as unknown as typeof globalThis.fetch;
}

describe('githubApi without GraphQL access', () => {
  const originalFetch = globalThis.fetch;
  const forbidden = () => json(403, { message: 'GraphQL forbidden' });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('falls back to REST for the repo snapshot', async () => {
    stubGitHub(forbidden, (path) =>
      path.endsWith('/languages')
        ? json(200, { TypeScript: 10 })
        : json(200, {
            full_name: 'owner/repo',
            stargazers_count: 100,
            watchers_count: 100,
            subscribers_count: 7,
            open_issues_count: 12,
          }),
    );

    const snapshot = await githubApi.getRepoSnapshot('owner', 'repo');

    expect(snapshot.languages).toEqual({ TypeScript: 10 });
    expect(snapshot.repo.watchers_count).toBe(7);
    expect(snapshot.repo.open_issues_count).toBe(12);
    expect(snapshot.repo.open_issues_includes_prs).toBe(true);
  });

  it('surfaces a REST 404 as 404', async () => {
    stubGitHub(forbidden, () => json(404, { message: 'Not Found' }));

    await expect(githubApi.getRepoSnapshot('owner', 'missing')).rejects.toMatchObject({
      status: 404,
      message: 'Not Found',
      isRateLimit: false,
    });
  });

  it.each([
    [403, '0', true],
    [403, '12', false],
    [429, '12', true],
  ])('flags REST %i with remaining=%s as isRateLimit=%s', async (status, remaining, expected) => {
    stubGitHub(forbidden, () => json(status, { message: 'rest says no' }, { 'x-ratelimit-remaining': remaining }));

    await expect(githubApi.getRepoSnapshot('owner', 'repo')).rejects.toMatchObject({
      status,
      message: 'rest says no',
      isRateLimit: expected,
    });
    await expect(githubApi.getCommitActivity('owner', 'repo')).rejects.toMatchObject({ isRateLimit: expected });
    await expect(githubApi.getMonthlyIssuePrCounts('owner', 'repo', 1)).rejects.toMatchObject({ isRateLimit: false });
  });

  it('explains why the issue/PR trend is unavailable', async () => {
    stubGitHub(forbidden, () => json(500, {}));

    await expect(githubApi.getMonthlyIssuePrCounts('owner', 'repo', 1)).rejects.toMatchObject({
      status: 403,
      message: expect.stringContaining('sign in with GitHub'),
    });
  });
});
