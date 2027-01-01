import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchFileContentDetailed,
  fetchRepoData,
  fetchRepoSourceFiles,
  prioritizeFetchedSourceFiles,
  prioritizeSourceFilePaths,
} from '../../../../../lib/rag/github/fetchers.js';

function makeHeaders(values: Record<string, string> = {}) {
  return {
    get(name: string) {
      return values[name.toLowerCase()] ?? values[name] ?? null;
    },
  };
}
import { MAX_SOURCE_FILES } from '../../../../../lib/rag/limits.js';

describe('fetchRepoData', () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('uses one GraphQL request and merges duplicate repository data', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe('https://api.github.com/graphql');
      expect(init?.method).toBe('POST');

      const body = JSON.parse(String(init?.body ?? '{}')) as { query: string; variables: { owner: string; name: string } };
      expect(body.variables).toEqual({ owner: 'owner', name: 'repo' });
      expect(body.query).toContain('issuesCreated');
      expect(body.query).toContain('pullsUpdated');
      expect(body.query).toContain('HEAD:README.md');

      return {
        ok: true,
        status: 200,
        headers: makeHeaders(),
        json: async () => ({
          data: {
            repository: {
              readme: { text: '# README' },
              issuesCreated: {
                nodes: [
                  {
                    number: 1,
                    title: 'First issue',
                    body: 'Issue body',
                    state: 'OPEN',
                    url: 'https://github.com/owner/repo/issues/1',
                    createdAt: '2024-03-01T00:00:00Z',
                    author: { login: 'alice' },
                    labels: { nodes: [{ name: 'bug' }] },
                  },
                ],
              },
              issuesUpdated: {
                nodes: [
                  {
                    number: 1,
                    title: 'First issue',
                    body: 'Issue body',
                    state: 'OPEN',
                    url: 'https://github.com/owner/repo/issues/1',
                    createdAt: '2024-03-01T00:00:00Z',
                    author: { login: 'alice' },
                    labels: { nodes: [{ name: 'bug' }] },
                  },
                  {
                    number: 2,
                    title: 'Second issue',
                    body: null,
                    state: 'CLOSED',
                    url: 'https://github.com/owner/repo/issues/2',
                    createdAt: '2024-03-02T00:00:00Z',
                    author: { login: null },
                    labels: { nodes: null },
                  },
                ],
              },
              pullsCreated: {
                nodes: [
                  {
                    number: 10,
                    title: 'First PR',
                    body: 'PR body',
                    state: 'MERGED',
                    mergedAt: '2024-03-10T00:00:00Z',
                    url: 'https://github.com/owner/repo/pull/10',
                    createdAt: '2024-03-03T00:00:00Z',
                    author: { login: 'bob' },
                    labels: { nodes: [{ name: 'enhancement' }] },
                    files: { nodes: [{ path: 'src/a.ts' }] },
                  },
                ],
              },
              pullsUpdated: {
                nodes: [
                  {
                    number: 10,
                    title: 'First PR',
                    body: 'PR body',
                    state: 'MERGED',
                    mergedAt: '2024-03-10T00:00:00Z',
                    url: 'https://github.com/owner/repo/pull/10',
                    createdAt: '2024-03-03T00:00:00Z',
                    author: { login: 'bob' },
                    labels: { nodes: [{ name: 'enhancement' }] },
                    files: { nodes: [{ path: 'src/b.ts' }] },
                  },
                ],
              },
              releases: {
                nodes: [
                  {
                    tagName: 'v1.0.0',
                    name: 'Release 1',
                    body: 'Release notes',
                    url: 'https://github.com/owner/repo/releases/tag/v1.0.0',
                    publishedAt: '2024-03-15T00:00:00Z',
                    isPrerelease: false,
                  },
                  {
                    tagName: 'v2.0.0',
                    name: 'Draft',
                    body: null,
                    url: 'https://github.com/owner/repo/releases/tag/untagged',
                    publishedAt: null,
                    isPrerelease: false,
                  },
                ],
              },
              defaultBranchRef: {
                target: {
                  history: {
                    nodes: [
                      {
                        oid: 'abc123',
                        message: 'Initial commit',
                        url: 'https://github.com/owner/repo/commit/abc123',
                        committedDate: '2024-03-20T00:00:00Z',
                        author: { name: 'alice', date: '2024-03-20T00:00:00Z' },
                      },
                    ],
                  },
                },
              },
            },
          },
        }),
      } as Response;
    });

    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    const result = await fetchRepoData('owner/repo', 'token-123');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.readme).toBe('# README');
    expect(result.issues).toHaveLength(2);
    expect(result.issues[0]?.number).toBe(1);
    expect(result.pulls).toHaveLength(1);
    expect(result.pulls[0]?.changedFiles).toEqual(['src/a.ts', 'src/b.ts']);
    expect(result.releases).toHaveLength(1);
    expect(result.commits).toHaveLength(1);
  });

  it('rejects invalid repo format with extra segments', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    await expect(fetchRepoData('owner/repo/extra', 'token-123')).rejects.toThrow(
      'Invalid repo format: owner/repo/extra',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('fetchRepoData REST fallback', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function mockRest(readmeStatus: number) {
    globalThis.fetch = vi.fn(async (url: string) => {
      if (url.endsWith('/graphql')) return new Response('', { status: 502 });
      if (url.endsWith('/readme')) return new Response('', { status: readmeStatus });
      if (/\/pulls\/1\/files/.test(url)) return new Response('', { status: 502 });
      if (url.includes('/pulls?')) {
        return Response.json([{ number: 1, title: 'x', state: 'open', created_at: '2024-01-01', labels: [] }]);
      }
      return Response.json([]);
    }) as unknown as typeof globalThis.fetch;
  }

  it('fails instead of reporting an unreachable README as missing', async () => {
    mockRest(503);
    await expect(fetchRepoData('owner/repo', 'token')).rejects.toThrow('503');
  });

  it('marks changed files that could not be fetched as unknown', async () => {
    mockRest(404);
    const data = await fetchRepoData('owner/repo', 'token');
    expect(data.readme).toBeNull();
    expect(data.pulls[0].changedFiles).toBeUndefined();
  });
});

describe('fetchFileContentDetailed', () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('treats a pre-aborted external signal as a timeout without issuing a request', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    const controller = new AbortController();
    controller.abort();

    await expect(
      fetchFileContentDetailed('owner/repo', 'src/app.ts', 'token-123', { signal: controller.signal }),
    ).resolves.toEqual({ ok: false, reason: 'timeout' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('prioritizeSourceFilePaths', () => {
  const rankingData = {
    commits: [
      {
        sha: 'c1',
        message: 'refactor retry handler in src/auth/retry.ts',
        html_url: 'https://github.com/owner/repo/commit/c1',
        date: '2024-03-20T00:00:00Z',
        author: 'alice',
      },
      {
        sha: 'c2',
        message: 'retry cleanup and refresh flow',
        html_url: 'https://github.com/owner/repo/commit/c2',
        date: '2024-03-21T00:00:00Z',
        author: 'bob',
      },
    ],
    pulls: [
      {
        number: 1,
        title: 'Retry improvements',
        body: null,
        state: 'MERGED',
        merged_at: '2024-03-22T00:00:00Z',
        html_url: 'https://github.com/owner/repo/pull/1',
        created_at: '2024-03-18T00:00:00Z',
        user: 'alice',
        labels: [],
        changedFiles: ['src/auth/retry.ts', 'src/App.tsx'],
      },
    ],
  };

  it('keeps guaranteed entry paths inside the capped selection', () => {
    const ranked = prioritizeSourceFilePaths([
      { path: 'src/feature/z.ts', size: 200 },
      { path: 'api/rag/ask.ts', size: 150 },
      { path: 'src/index.ts', size: 180 },
      { path: 'src/App.tsx', size: 400 },
      { path: 'lib/rag/index.ts', size: 120 },
    ], rankingData, 2);

    expect(ranked).toHaveLength(2);
    expect(ranked.map((item) => item.path)).toContain('api/rag/ask.ts');
    expect(ranked.every((item) => (
      item.path === 'api/rag/ask.ts'
      || item.path === 'src/index.ts'
      || item.path === 'src/App.tsx'
      || item.path === 'lib/rag/index.ts'
    ))).toBe(true);
  });

  it('prefers hotter files over colder ones in the competitive tier', () => {
    const ranked = prioritizeSourceFilePaths([
      { path: 'src/auth/retry.ts', size: 500 },
      { path: 'src/ui/theme.ts', size: 100 },
      { path: 'src/cache/store.ts', size: 110 },
    ], rankingData, 2);

    expect(ranked[0]?.path).toBe('src/auth/retry.ts');
  });

  it('does not over-rank generic basenames from broad commit wording', () => {
    const ranked = prioritizeSourceFilePaths([
      { path: 'src/auth.ts', size: 400 },
      { path: 'src/retry-flow.ts', size: 600 },
    ], {
      commits: [
        {
          sha: 'c3',
          message: 'auth cleanup and auth token fixes',
          html_url: 'https://github.com/owner/repo/commit/c3',
          date: '2024-03-22T00:00:00Z',
          author: 'alice',
        },
      ],
      pulls: [],
    }, 2);

    expect(ranked.map((item) => item.path)).toEqual(['src/retry-flow.ts', 'src/auth.ts']);
  });

  it('rebalances guaranteed overflow by entry priority instead of alphabetical order', () => {
    const ranked = prioritizeSourceFilePaths([
      { path: 'api/z-last.ts', size: 140 },
      { path: 'api/a-first.ts', size: 160 },
      { path: 'src/index.ts', size: 120 },
    ], {
      commits: [
        {
          sha: 'c4',
          message: 'touch api/z-last.ts',
          html_url: 'https://github.com/owner/repo/commit/c4',
          date: '2024-03-22T00:00:00Z',
          author: 'alice',
        },
      ],
      pulls: [],
    }, 2);

    expect(ranked.map((item) => item.path)).toEqual(['api/z-last.ts', 'api/a-first.ts']);
  });
});

describe('source file caps', () => {
  const monorepo = [
    ...Array.from({ length: 2000 }, (_, i) => ({ path: `packages/big/src/f${i}.ts`, size: 9000 })),
    ...Array.from({ length: 50 }, (_, i) => ({ path: `packages/p${i}/src/core.ts`, size: 300 })),
    { path: 'packages/big/src/index.ts', size: 100 },
    { path: 'examples/demo/src/index.ts', size: 9000 },
  ];

  it('covers every package, entry points first, and is independent of input order', () => {
    const selected = prioritizeSourceFilePaths(monorepo).map((item) => item.path);

    expect(selected).toHaveLength(MAX_SOURCE_FILES);
    expect(selected[0]).toBe('packages/big/src/index.ts');
    expect(selected.filter((path) => path.endsWith('/core.ts'))).toHaveLength(50);
    expect(selected).not.toContain('examples/demo/src/index.ts');
    expect(prioritizeSourceFilePaths([...monorepo].reverse()).map((item) => item.path)).toEqual(selected);
  });

  it('includes supporting code when there is room', () => {
    const selected = prioritizeSourceFilePaths([
      { path: 'scripts/release.js', size: 9000 },
      { path: 'lib/router.js', size: 10 },
    ]).map((item) => item.path);
    expect(selected).toEqual(['lib/router.js', 'scripts/release.js']);
  });

  it('stays within the byte budget', () => {
    const selected = prioritizeSourceFilePaths(
      [{ path: 'a/a.ts', size: 80 }, { path: 'b/b.ts', size: 70 }, { path: 'c/c.ts', size: 20 }],
      undefined, 10, 100,
    );
    expect(selected.map((item) => item.path)).toEqual(['a/a.ts', 'c/c.ts']);
  });
});

describe('fetchRepoSourceFiles', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function mockGitHub(paths: string[], respond: (path: string) => Response) {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/git/trees/')) {
        return Response.json({
          sha: 'head', truncated: false, tree: paths.map((path) => ({ path, type: 'blob', size: 10 })),
        });
      }
      return respond(url.split('/contents/')[1]);
    });
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    return fetchMock;
  }

  it('bounds GitHub requests for a large repo', async () => {
    const paths = Array.from({ length: 5000 }, (_, i) => `pkg/m${i}/a.go`);
    const fetchMock = mockGitHub(paths, () => new Response('func A() {}'));

    const result = await fetchRepoSourceFiles('owner/repo', 'token');

    expect(result.files).toHaveLength(MAX_SOURCE_FILES);
    expect(fetchMock).toHaveBeenCalledTimes(MAX_SOURCE_FILES + 1);
  });

  it('separates temporary failures from files that are gone', async () => {
    mockGitHub(['pkg/a.go', 'pkg/b.go', 'pkg/c.go'], (path) => (
      path === 'pkg/a.go' ? new Response('func A() {}') : new Response('', { status: path === 'pkg/b.go' ? 502 : 404 })
    ));

    const result = await fetchRepoSourceFiles('owner/repo', 'token');

    expect(result.files.map((file) => file.path)).toEqual(['pkg/a.go']);
    expect(result.failedPaths).toEqual(['pkg/b.go']);
  });

  it.each([403, 429])('stops at the first batch when GitHub answers %i', async (status) => {
    const paths = Array.from({ length: 100 }, (_, i) => `pkg/m${i}/a.go`);
    const fetchMock = mockGitHub(paths, () => new Response('', { status }));

    await expect(fetchRepoSourceFiles('owner/repo', 'token')).rejects.toThrow('GitHub refused');
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(11);
  });

  it('fails when most files could not be fetched', async () => {
    mockGitHub(['pkg/a.go', 'pkg/b.go', 'pkg/c.go'], (path) => (
      path === 'pkg/a.go' ? new Response('func A() {}') : new Response('', { status: 500 })
    ));
    await expect(fetchRepoSourceFiles('owner/repo', 'token')).rejects.toThrow('2 of 3 source files');
  });
});

describe('prioritizeFetchedSourceFiles', () => {
  const rankingData = {
    commits: [],
    pulls: [
      {
        number: 1,
        title: 'Expose router helpers',
        body: null,
        state: 'MERGED',
        merged_at: '2024-03-22T00:00:00Z',
        html_url: 'https://github.com/owner/repo/pull/1',
        created_at: '2024-03-18T00:00:00Z',
        user: 'alice',
        labels: [],
        changedFiles: ['src/router.ts'],
      },
    ],
  };

  it('uses export-rich files as a secondary ordering signal after fetch', () => {
    const ranked = prioritizeFetchedSourceFiles([
      {
        path: 'src/router.ts',
        size: 300,
        content: 'export function classifyQuery() {}\nexport const DEFAULTS = {}',
      },
      {
        path: 'src/theme.ts',
        size: 300,
        content: 'const palette = {}',
      },
    ], rankingData);

    expect(ranked[0]?.path).toBe('src/router.ts');
  });
});
