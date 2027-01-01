import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  authenticateRequest: vi.fn(),
  checkRepoAccess: vi.fn(),
  checkIngestRateLimit: vi.fn(),
  fetchRepoData: vi.fn(),
  fetchRepoSourceFiles: vi.fn(),
  chunkRepoData: vi.fn(),
  embedTexts: vi.fn(),
  prewarmEmbeddings: vi.fn(),
  upsertChunks: vi.fn(),
  deleteStaleRepoChunks: vi.fn(),
  countRepoChunks: vi.fn(),
  acquireIngestLock: vi.fn(),
  renewIngestLock: vi.fn(),
  releaseIngestLock: vi.fn(),
  setRepoChunkCount: vi.fn(),
  clearRepoChunkCount: vi.fn(),
  normalizeRepo: vi.fn((repo: string) => repo.toLowerCase()),
  incrementAlertStreak: vi.fn(),
  resetAlertStreak: vi.fn(),
  checkAndFireStreakAlert: vi.fn(),
}));

vi.mock('../../../../lib/rag/auth/index.js', () => ({
  authenticateRequest: mocks.authenticateRequest,
  checkIngestRateLimit: mocks.checkIngestRateLimit,
}));

vi.mock('../../../../lib/rag/github/fetchers.js', () => ({
  fetchRepoData: mocks.fetchRepoData,
  fetchRepoSourceFiles: mocks.fetchRepoSourceFiles,
}));

vi.mock('../../../../lib/rag/chunking/index.js', () => ({
  chunkRepoData: mocks.chunkRepoData,
  getUnverifiedChunkIds: () => [],
}));

vi.mock('../../../../lib/rag/embeddings/index.js', () => ({
  embedTexts: mocks.embedTexts,
}));

vi.mock('../../../../lib/rag/llm/index.js', () => ({
  prewarmEmbeddings: mocks.prewarmEmbeddings,
}));

vi.mock('../../../../lib/rag/auth/repo-access.js', () => ({
  checkRepoAccess: mocks.checkRepoAccess,
}));

vi.mock('../../../../lib/rag/storage/index.js', () => ({
  upsertChunks: mocks.upsertChunks,
  deleteStaleRepoChunks: mocks.deleteStaleRepoChunks,
  countRepoChunks: mocks.countRepoChunks,
  acquireIngestLock: mocks.acquireIngestLock,
  renewIngestLock: mocks.renewIngestLock,
  releaseIngestLock: mocks.releaseIngestLock,
  setRepoChunkCount: mocks.setRepoChunkCount,
  clearRepoChunkCount: mocks.clearRepoChunkCount,
  normalizeRepo: mocks.normalizeRepo,
}));

vi.mock('../../../../lib/admin/alert-manager.js', () => ({
  incrementAlertStreak: mocks.incrementAlertStreak,
  resetAlertStreak: mocks.resetAlertStreak,
  checkAndFireStreakAlert: mocks.checkAndFireStreakAlert,
}));

import handler from '../../../../api/rag/ingest.js';

type MockReq = {
  method?: string;
  body?: Record<string, unknown>;
};

type MockRes = {
  statusCode: number;
  body: unknown;
  headers: Record<string, string>;
  status: (code: number) => MockRes;
  json: (payload: unknown) => MockRes;
  setHeader: (name: string, value: string) => void;
};

function createMockRes(): MockRes {
  return {
    statusCode: 200,
    body: undefined,
    headers: {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    setHeader(name, value) {
      this.headers[name] = value;
    },
  };
}

describe('api/rag/ingest handler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.checkRepoAccess.mockImplementation(async (repo: string) => ({ allowed: true, repo: repo.toLowerCase(), indexKey: repo.toLowerCase() }));
    mocks.authenticateRequest.mockResolvedValue({
      authenticated: true,
      login: 'alice',
      token: 'gh-token',
    });
    mocks.checkIngestRateLimit.mockResolvedValue({
      allowed: true,
      limit: 5,
      remaining: 4,
    });
    mocks.fetchRepoData.mockResolvedValue({
      readme: 'README',
      issues: [],
      pulls: [],
      releases: [],
      commits: [],
    });
    mocks.incrementAlertStreak.mockResolvedValue(undefined);
    mocks.deleteStaleRepoChunks.mockResolvedValue([]);
    mocks.acquireIngestLock.mockResolvedValue(true);
    mocks.renewIngestLock.mockResolvedValue(true);
    mocks.checkAndFireStreakAlert.mockResolvedValue(undefined);
    mocks.resetAlertStreak.mockResolvedValue(undefined);
  });

  it('fails before destructive reindex when code summary source fetch fails', async () => {
    mocks.fetchRepoSourceFiles.mockRejectedValue(new Error('source fetch failed'));

    const req: MockReq = {
      method: 'POST',
      body: { repo: 'Owner/Repo' },
    };
    const res = createMockRes();

    await handler(req as never, res as never);

    expect(res.statusCode).toBe(503);
    expect(res.body).toMatchObject({
      status: 'error',
      codeSummaryFailed: true,
      chunksIndexed: 0,
    });
    expect(mocks.deleteStaleRepoChunks).not.toHaveBeenCalled();
    expect(mocks.upsertChunks).not.toHaveBeenCalled();
    expect(mocks.chunkRepoData).not.toHaveBeenCalled();
  });

  it('rejects repos the caller cannot access without spending quota', async () => {
    mocks.checkRepoAccess.mockResolvedValue({ allowed: false, status: 404, error: 'denied' });
    const res = createMockRes();

    await handler({ method: 'POST', body: { repo: 'org/secret' } } as never, res as never);

    expect(res.statusCode).toBe(404);
    expect(mocks.checkIngestRateLimit).not.toHaveBeenCalled();
    expect(mocks.fetchRepoData).not.toHaveBeenCalled();
  });

  it('stores private repo chunks only under the private index key', async () => {
    mocks.checkRepoAccess.mockResolvedValue({ allowed: true, repo: 'org/secret', indexKey: 'private:42' });
    mocks.fetchRepoSourceFiles.mockResolvedValue({ files: [], headSha: 'sha' });
    mocks.chunkRepoData.mockReturnValue([
      { id: 'org/secret:readme:0', content: 'x', metadata: { repo: 'org/secret', type: 'readme', title: 't', githubUrl: 'https://github.com/org/secret' } },
    ]);
    mocks.embedTexts.mockResolvedValue([[1]]);
    const res = createMockRes();

    await handler({ method: 'POST', body: { repo: 'org/secret' } } as never, res as never);

    expect(res.statusCode).toBe(200);
    expect(mocks.fetchRepoData).toHaveBeenCalledWith('org/secret', 'gh-token');
    expect(mocks.deleteStaleRepoChunks).toHaveBeenCalledWith('private:42', new Set(['private:42:readme:0']), expect.any(Function));
    expect(mocks.acquireIngestLock).toHaveBeenCalledWith('private:42', expect.any(String));
    expect(mocks.setRepoChunkCount).toHaveBeenCalledWith('private:42', 1);
    expect(mocks.upsertChunks.mock.calls[0][0]).toEqual([
      expect.objectContaining({ id: 'private:42:readme:0', metadata: expect.objectContaining({ repo: 'private:42' }) }),
    ]);
  });

  it.each([
    [{ allowed: true, repo: 'org/product', indexKey: 'private:42' }, 409],
    [{ allowed: false, status: 404, error: 'denied' }, 404],
  ])('stores nothing if the repo changes during ingestion', async (current, status) => {
    mocks.checkRepoAccess
      .mockResolvedValueOnce({ allowed: true, repo: 'org/product', indexKey: 'public:42' })
      .mockResolvedValueOnce(current);
    mocks.fetchRepoSourceFiles.mockResolvedValue({ files: [], headSha: 'sha' });
    mocks.chunkRepoData.mockReturnValue([
      { id: 'org/product:readme:0', content: 'x', metadata: { repo: 'org/product', type: 'readme' } },
    ]);
    mocks.embedTexts.mockResolvedValue([[1]]);
    const res = createMockRes();

    await handler({ method: 'POST', body: { repo: 'org/product' } } as never, res as never);

    expect(res.statusCode).toBe(status);
    expect(mocks.deleteStaleRepoChunks).not.toHaveBeenCalled();
    expect(mocks.upsertChunks).not.toHaveBeenCalled();
    expect(mocks.setRepoChunkCount).not.toHaveBeenCalled();
  });

  it('removes old chunks when a repo no longer has anything to index', async () => {
    mocks.fetchRepoSourceFiles.mockResolvedValue({ files: [], headSha: 'sha' });
    mocks.chunkRepoData.mockReturnValue([]);
    mocks.embedTexts.mockResolvedValue([]);
    const res = createMockRes();

    await handler({ method: 'POST', body: { repo: 'owner/repo' } } as never, res as never);

    expect(res.statusCode).toBe(200);
    expect(mocks.deleteStaleRepoChunks).toHaveBeenCalledWith('owner/repo', new Set(), expect.any(Function));
    expect(mocks.setRepoChunkCount).toHaveBeenCalledWith('owner/repo', 0);
  });
});
