import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkRepoAccess } from '../../../../../lib/rag/auth/repo-access.js';

function stubGitHub(status: number, body: unknown = {}) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('checkRepoAccess', () => {
  afterEach(() => vi.unstubAllGlobals());

  it("checks with the caller's token and returns the canonical name", async () => {
    const fetchMock = stubGitHub(200, { id: 1, full_name: 'React/React', private: false });
    expect(await checkRepoAccess('facebook/react', 'tok')).toEqual({ allowed: true, repo: 'react/react', indexKey: 'public:1' });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.github.com/repos/facebook/react',
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer tok' }) }),
    );
  });

  it('keys repos by visibility and ID so renames and visibility changes cannot expose them', async () => {
    stubGitHub(200, { id: 42, full_name: 'org/secret', private: true });
    expect(await checkRepoAccess('org/secret', 'tok')).toEqual({ allowed: true, repo: 'org/secret', indexKey: 'private:42' });
  });

  it.each([
    ['readable', new Response('[]'), { allowed: true, indexKey: 'private:42' }],
    ['empty', new Response('{}', { status: 409 }), { allowed: true, indexKey: 'private:42' }],
    ['metadata only', new Response('{"message":"Resource not accessible by personal access token"}', { status: 403 }), { allowed: false, status: 404 }],
    ['rate limited', new Response('{"message":"You have exceeded a secondary rate limit."}', { status: 403 }), { allowed: false, status: 503 }],
    ['failing', new Response('{}', { status: 500 }), { allowed: false, status: 503 }],
  ])('requires contents access to private repos (%s)', async (_name, commits, expected) => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ id: 42, full_name: 'org/secret', private: true }))
      .mockResolvedValueOnce(commits);
    vi.stubGlobal('fetch', fetchMock);
    expect(await checkRepoAccess('org/secret', 'tok')).toMatchObject(expected);
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.github.com/repositories/42/commits?per_page=1');
  });

  it.each([[401, 401], [404, 404], [403, 503], [429, 503], [500, 503]])(
    'denies on GitHub %i with %i',
    async (upstream, status) => {
      stubGitHub(upstream);
      expect(await checkRepoAccess('org/secret', 'tok')).toMatchObject({ allowed: false, status });
    },
  );

  it('denies when GitHub is unreachable or the response is malformed', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network'); }));
    expect(await checkRepoAccess('org/secret', 'tok')).toMatchObject({ allowed: false, status: 503 });
    stubGitHub(200, { id: 42, full_name: 'org/secret' });
    expect(await checkRepoAccess('org/secret', 'tok')).toMatchObject({ allowed: false, status: 503 });
  });

  it('rejects dot segments without calling GitHub', async () => {
    const fetchMock = stubGitHub(200, { full_name: 'a/b' });
    expect(await checkRepoAccess('../user', 'tok')).toMatchObject({ allowed: false, status: 404 });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
