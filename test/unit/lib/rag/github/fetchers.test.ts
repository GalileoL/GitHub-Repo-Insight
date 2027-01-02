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

describe('fetchRepoData stable releases', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const release = (tag: string, day: number, prerelease = tag.includes('canary')) => ({
    tag_name: tag,
    name: tag,
    body: '',
    html_url: `https://github.com/owner/repo/releases/tag/${tag}`,
    published_at: new Date(Date.UTC(2026, 0, day)).toISOString(),
    prerelease,
  });
  /** 20 canaries, newest first. */
  const canaries = Array.from({ length: 20 }, (_, i) => release(`v2.0.0-canary.${20 - i}`, 220 - i));

  /** GraphQL returns `newest`; the REST calls see `all`. */
  function stubGitHub(newest: ReturnType<typeof release>[], all = newest, options: { fail?: boolean } = {}) {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/graphql')) {
        return Response.json({
          data: {
            repository: {
              releases: {
                nodes: newest.map((r) => ({
                  tagName: r.tag_name, name: r.name, body: r.body, url: r.html_url,
                  publishedAt: r.published_at, isPrerelease: r.prerelease,
                })),
              },
            },
          },
        });
      }
      calls.push(url.replace('https://api.github.com/repos/owner/repo', ''));
      if (options.fail) return new Response('', { status: 502 });
      if (url.endsWith('/releases/latest')) {
        const stable = all.find((r) => !r.prerelease);
        return stable ? Response.json(stable) : new Response('', { status: 404 });
      }
      return Response.json(all.slice(0, 100));
    }));
    return calls;
  }

  const tags = async () => (await fetchRepoData('owner/repo', 'token')).releases.map((r) => r.tag_name);

  it('swaps the oldest pre-releases for the newest stable releases', async () => {
    const stable = [5, 4, 3, 2].map((n) => release(`v1.${n}.0`, n * 10));
    const calls = stubGitHub(canaries, [...canaries, ...stable]);

    const kept = await tags();

    expect(kept).toHaveLength(20);
    expect(kept.slice(0, 17)).toEqual(canaries.slice(0, 17).map((r) => r.tag_name));
    expect(kept.slice(17)).toEqual(['v1.5.0', 'v1.4.0', 'v1.3.0']);
    expect(calls).toEqual(['/releases/latest', '/releases?per_page=100']);
  });

  it('finds a stable release that is more than a page back', async () => {
    const many = Array.from({ length: 100 }, (_, i) => release(`v2.0.0-canary.${200 - i}`, 500 - i));
    stubGitHub(many.slice(0, 20), [...many, release('v1.0.0', 1)]);

    const kept = await tags();

    expect(kept).toHaveLength(20);
    expect(kept.at(-1)).toBe('v1.0.0');
  });

  it('keeps the pre-releases when the repository has no stable release', async () => {
    stubGitHub(canaries);

    expect(await tags()).toEqual(canaries.map((r) => r.tag_name));
  });

  it.each([
    ['no pre-releases', [release('v1.1.0', 2), release('v1.0.0', 1)]],
    ['no releases', []],
  ])('makes no extra request with %s', async (_case, newest) => {
    const calls = stubGitHub(newest);

    expect(await tags()).toEqual(newest.map((r) => r.tag_name));
    expect(calls).toEqual([]);
  });

  it('fails rather than dropping stored stable releases when GitHub cannot answer', async () => {
    stubGitHub(canaries, canaries, { fail: true });

    await expect(fetchRepoData('owner/repo', 'token')).rejects.toThrow('GitHub API error 502');
  });

  it('still looks for stable releases when dropped drafts leave fewer than 20', async () => {
    stubGitHub(canaries.slice(0, 19), [...canaries, release('v1.0.0', 1)]);

    expect(await tags()).toContain('v1.0.0');
  });

  it('keeps the release GitHub marks as latest ahead of later backports', async () => {
    const backports = [3, 2, 1].map((n) => release(`v1.0.${n}`, 200 + n));
    const current = release('v2.5.0', 100);
    // GitHub marks `current` as latest; the stub answers with the first stable one it holds.
    stubGitHub(canaries, [current, ...backports, ...canaries]);

    expect(await tags()).toEqual(expect.arrayContaining(['v2.5.0', 'v1.0.3', 'v1.0.2']));
  });

  it('adds stable releases after falling back to REST', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/graphql')) return new Response('', { status: 500 });
      if (url.endsWith('/releases/latest')) return Response.json(release('v1.0.0', 1));
      if (url.includes('/releases?per_page=20')) return Response.json(canaries);
      if (url.includes('/readme')) return new Response('', { status: 404 });
      return Response.json(url.includes('per_page=100') && url.includes('/releases') ? canaries : []);
    }));

    const kept = await tags();

    expect(kept).toHaveLength(20);
    expect(kept.at(-1)).toBe('v1.0.0');
  });

  it('asks only for the latest release when there are enough stable ones', async () => {
    const newest = [...canaries.slice(0, 17), ...[3, 2, 1].map((n) => release(`v1.0.${n}`, 100 + n))];
    const calls = stubGitHub(newest);

    expect(await tags()).toEqual(newest.map((r) => r.tag_name));
    expect(calls).toEqual(['/releases/latest']);
  });

  it('indexes the latest release even when several backports are newer', async () => {
    const newest = [...canaries.slice(0, 17), ...[3, 2, 1].map((n) => release(`v1.0.${n}`, 200 + n))];
    stubGitHub(newest, [release('v2.5.0', 100), ...newest]);

    const kept = await tags();

    expect(kept).toHaveLength(20);
    expect(kept).toContain('v2.5.0');
    expect(kept).not.toContain(canaries[16].tag_name);
  });
});
