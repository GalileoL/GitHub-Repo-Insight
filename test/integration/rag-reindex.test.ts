import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Runs the ingest handler with the real chunking, embedding and storage code against
 * in-memory stand-ins for GitHub, OpenAI, Upstash Vector and Upstash Redis.
 */
const fake = vi.hoisted(() => {
  type Vec = { id: string; vector: number[]; metadata: Record<string, unknown> };
  const vectors = new Map<string, Vec>();
  const kv = new Map<string, unknown>();
  return {
    vectors,
    kv,
    set: vi.fn(async (key: string, value: unknown, options?: { nx?: boolean; ex?: number }) => {
      if (options?.nx && kv.has(key)) return null;
      kv.set(key, value);
      return 'OK' as string | null;
    }),
    upsert: vi.fn(async (batch: Vec[]) => { for (const v of batch) vectors.set(v.id, v); }),
    remove: vi.fn(async (ids: string[]) => { for (const id of ids) vectors.delete(id); }),
    range: vi.fn(async ({ cursor, limit, prefix = '' }: { cursor: number | string; limit: number; prefix?: string }) => {
      const all = [...vectors.values()].filter((v) => v.id.startsWith(prefix));
      const end = Number(cursor) + limit;
      return { vectors: all.slice(Number(cursor), end), nextCursor: end < all.length ? String(end) : '' };
    }),
    embed: vi.fn(),
    fetchRepoData: vi.fn(),
    fetchRepoSourceFiles: vi.fn(),
    checkRepoAccess: vi.fn(),
    checkIngestRateLimit: vi.fn(),
  };
});

vi.mock('@upstash/vector', () => ({
  Index: class { upsert = fake.upsert; delete = fake.remove; range = fake.range; },
}));
vi.mock('@upstash/redis', () => ({
  Redis: class {
    get = async (key: string) => fake.kv.get(key) ?? null;
    set = fake.set;
    del = async (key: string) => { fake.kv.delete(key); };
    eval = async (script: string, [key]: string[], [token]: string[]) => {
      if (fake.kv.get(key) !== token) return 0;
      if (script.includes("'del'")) fake.kv.delete(key);
      return 1;
    };
  },
}));
vi.mock('openai', () => ({ default: class { embeddings = { create: fake.embed }; } }));
vi.mock('../../lib/rag/llm/index.js', () => ({ prewarmEmbeddings: vi.fn() }));
vi.mock('../../lib/rag/github/fetchers.js', () => ({
  fetchRepoData: fake.fetchRepoData,
  fetchRepoSourceFiles: fake.fetchRepoSourceFiles,
}));
vi.mock('../../lib/rag/auth/repo-access.js', () => ({ checkRepoAccess: fake.checkRepoAccess }));
vi.mock('../../lib/rag/auth/index.js', () => ({
  authenticateRequest: async () => ({ authenticated: true, login: 'alice', token: 'gh' }),
  checkIngestRateLimit: fake.checkIngestRateLimit,
}));
vi.mock('../../lib/admin/alert-manager.js', () => ({
  incrementAlertStreak: vi.fn(), resetAlertStreak: vi.fn(), checkAndFireStreakAlert: vi.fn(),
}));

process.env.UPSTASH_REDIS_REST_URL = 'https://redis.test';
process.env.UPSTASH_REDIS_REST_TOKEN = 'token';

import handler from '../../api/rag/ingest.js';
import { countRepoChunks, fetchAllRepoChunks } from '../../lib/rag/storage/index.js';

const KEY = 'public:42';
const LOCK = `rag:ingest-lock:${KEY}`;

async function ingest() {
  const res = {
    statusCode: 200,
    body: {} as Record<string, unknown>,
    setHeader() {},
    status(code: number) { this.statusCode = code; return this; },
    lockHeldAtResponse: false,
    json(body: Record<string, unknown>) {
      this.body = body;
      this.lockHeldAtResponse = fake.kv.has(LOCK);
      return this;
    },
  };
  await handler({ method: 'POST', body: { repo: 'owner/repo' } } as never, res as never);
  return res;
}

/** Serve `files` as the repo's source, each exporting a symbol that names its version. */
function serve(files: string[], version: string, failedPaths: string[] = []) {
  fake.fetchRepoData.mockResolvedValue({ readme: null, issues: [], pulls: [], releases: [], commits: [] });
  fake.fetchRepoSourceFiles.mockResolvedValue({
    files: files.map((path) => ({ path, content: `func ${version}() {}`, size: 10 })),
    headSha: version,
    failedPaths,
  });
}

/** What a reader sees: file path → indexed version. */
async function readIndex() {
  const chunks = await fetchAllRepoChunks(KEY);
  return Object.fromEntries(chunks.map(({ chunk }) => [chunk.metadata.filePath, chunk.metadata.lastIndexedSha]));
}

const many = (count: number) => Array.from({ length: count }, (_, i) => `pkg/f${i}.go`);

describe('re-indexing', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    fake.vectors.clear();
    fake.kv.clear();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fake.checkRepoAccess.mockResolvedValue({ allowed: true, repo: 'owner/repo', indexKey: KEY });
    fake.checkIngestRateLimit.mockResolvedValue({ allowed: true, limit: 5, remaining: 4 });
    fake.embed.mockImplementation(async ({ input }: { input: string[] }) => ({ data: input.map(() => ({ embedding: [1] })) }));

    // Another repo whose key shares a prefix must never be touched.
    fake.vectors.set('public:421:code:x.go', { id: 'public:421:code:x.go', vector: [1], metadata: { repo: 'public:421' } });
    serve(['a.go', 'b.go', 'old.go'], 'V1');
    expect((await ingest()).statusCode).toBe(200);
  });

  it('replaces the index and removes stale chunks of this repo only', async () => {
    serve(['a.go', 'b.go', 'new.go'], 'V2');
    const res = await ingest();

    expect(res.body).toMatchObject({ status: 'ok', chunksIndexed: 3, staleCleanupFailed: false });
    expect(await readIndex()).toEqual({ 'a.go': 'V2', 'b.go': 'V2', 'new.go': 'V2' });
    expect(await countRepoChunks(KEY)).toBe(3);
    expect(fake.vectors.has('public:421:code:x.go')).toBe(true);
    expect(fake.kv.has(LOCK)).toBe(false);
  });

  it('keeps the old index untouched when embedding fails', async () => {
    serve(['a.go'], 'V2');
    fake.embed.mockRejectedValue(new Error('embedding down'));

    expect((await ingest()).statusCode).toBe(500);
    expect(await readIndex()).toEqual({ 'a.go': 'V1', 'b.go': 'V1', 'old.go': 'V1' });
    expect(await countRepoChunks(KEY)).toBe(3);
    expect(fake.kv.has(LOCK)).toBe(false);
  });

  it('keeps every old file readable when an upsert fails halfway, and recovers on the next run', async () => {
    serve([...many(150), 'a.go', 'b.go'], 'V2');
    const write = fake.upsert.getMockImplementation()!;
    fake.upsert.mockImplementationOnce(write).mockRejectedValueOnce(new Error('vector down'));

    expect((await ingest()).statusCode).toBe(500);
    expect(fake.remove).not.toHaveBeenCalled();
    expect(await readIndex()).toMatchObject({ 'a.go': 'V1', 'b.go': 'V1', 'old.go': 'V1' });
    expect(await countRepoChunks(KEY)).toBe(3);

    serve(['a.go'], 'V3');
    expect((await ingest()).statusCode).toBe(200);
    expect(await readIndex()).toEqual({ 'a.go': 'V3' });
  });

  it('does not report a first index that failed halfway as indexed', async () => {
    fake.vectors.clear();
    fake.kv.clear();
    serve(many(150), 'V1');
    const write = fake.upsert.getMockImplementation()!;
    fake.upsert.mockImplementationOnce(write).mockRejectedValueOnce(new Error('vector down'));

    expect((await ingest()).statusCode).toBe(500);
    expect(await countRepoChunks(KEY)).toBe(0);
  });

  it.each(['range', 'remove'] as const)('serves the new index when cleanup fails in %s, and cleans up next time', async (step) => {
    serve(['a.go', 'new.go'], 'V2');
    fake[step].mockRejectedValueOnce(new Error('vector down'));

    const res = await ingest();
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', staleCleanupFailed: true });
    expect(await readIndex()).toEqual({ 'a.go': 'V2', 'new.go': 'V2', 'b.go': 'V1', 'old.go': 'V1' });
    expect(await countRepoChunks(KEY)).toBe(4);

    expect((await ingest()).body).toMatchObject({ staleCleanupFailed: false });
    expect(await readIndex()).toEqual({ 'a.go': 'V2', 'new.go': 'V2' });
  });

  it('keeps the old chunk of a file GitHub failed to return, and counts it', async () => {
    serve(['a.go'], 'V2', ['b.go', 'never-indexed.go']);
    expect((await ingest()).body).toMatchObject({ status: 'ok', sourceFilesFailed: 2 });
    expect(await readIndex()).toEqual({ 'a.go': 'V2', 'b.go': 'V1' });
    expect(await countRepoChunks(KEY)).toBe(2);
  });

  it('keeps them even when nothing else is left to index', async () => {
    serve([], 'V2', ['b.go']);
    expect((await ingest()).body).toMatchObject({ status: 'ok', chunksIndexed: 0 });
    expect(await readIndex()).toEqual({ 'b.go': 'V1' });
    expect(await countRepoChunks(KEY)).toBe(1);
  });

  it('does not let a slow reader overwrite a newer count', async () => {
    fake.kv.delete(`rag:chunk-count:${KEY}`);
    const list = fake.range.getMockImplementation()!;
    fake.range.mockImplementationOnce(async (args) => {
      const page = await list(args);
      fake.kv.set(`rag:chunk-count:${KEY}`, 1); // an ingest finishes meanwhile
      return page;
    });
    await countRepoChunks(KEY);
    expect(await countRepoChunks(KEY)).toBe(1);
  });

  it('proceeds when the lock in the way is its own, left by a retried request', async () => {
    fake.set.mockImplementationOnce(async (key, value) => {
      fake.kv.set(key, value);
      return null;
    });
    expect((await ingest()).statusCode).toBe(200);
  });

  it('takes a lock that expires and releases it before responding', async () => {
    fake.set.mockClear();
    const res = await ingest();
    expect(fake.set).toHaveBeenCalledWith(LOCK, expect.any(String), { nx: true, ex: 300 });
    expect(res.lockHeldAtResponse).toBe(false);
  });

  it('rejects an overlapping run without spending quota or touching the index', async () => {
    serve(['a.go', 'first.go'], 'V2');
    let finishEmbedding!: () => void;
    fake.embed.mockImplementationOnce(({ input }: { input: string[] }) => new Promise((resolve) => {
      finishEmbedding = () => resolve({ data: input.map(() => ({ embedding: [1] })) });
    }));
    const first = ingest();
    await vi.waitFor(() => expect(finishEmbedding).toBeDefined());
    fake.checkIngestRateLimit.mockClear();

    expect((await ingest()).statusCode).toBe(409);
    expect(fake.checkIngestRateLimit).not.toHaveBeenCalled();
    expect(fake.kv.has(LOCK)).toBe(true);

    finishEmbedding();
    expect((await first).statusCode).toBe(200);
    expect(await readIndex()).toEqual({ 'a.go': 'V2', 'first.go': 'V2' });
  });

  it('writes nothing after losing the lock, and leaves the new holder’s lock alone', async () => {
    serve(['a.go'], 'V2');
    fake.upsert.mockClear();
    fake.embed.mockImplementationOnce(async ({ input }: { input: string[] }) => {
      fake.kv.set(LOCK, 'other-run');
      return { data: input.map(() => ({ embedding: [1] })) };
    });

    expect((await ingest()).statusCode).toBe(409);
    expect(fake.upsert).not.toHaveBeenCalled();
    expect(fake.kv.get(LOCK)).toBe('other-run');
  });

  it('stops between write requests when the lock is lost', async () => {
    serve(many(250), 'V2');
    const write = fake.upsert.getMockImplementation()!;
    fake.upsert.mockClear();
    fake.upsert.mockImplementationOnce(async (batch) => {
      await write(batch);
      fake.kv.set(LOCK, 'other-run');
    });

    expect((await ingest()).statusCode).toBe(500);
    expect(fake.upsert).toHaveBeenCalledTimes(1);
    expect(fake.remove).not.toHaveBeenCalled();
  });

  it('stops between delete requests when the lock is lost', async () => {
    serve(many(250), 'V1');
    await ingest();
    fake.remove.mockClear();
    const remove = fake.remove.getMockImplementation()!;
    fake.remove.mockImplementationOnce(async (ids) => {
      await remove(ids);
      fake.kv.set(LOCK, 'other-run');
    });

    serve([], 'V2');
    expect((await ingest()).body).toMatchObject({ status: 'ok', staleCleanupFailed: true });
    expect(fake.remove).toHaveBeenCalledTimes(1);
    expect(await countRepoChunks(KEY)).toBe(150);
  });

  it('deletes nothing if the lock is lost while writing', async () => {
    serve(['a.go'], 'V2');
    const write = fake.upsert.getMockImplementation()!;
    fake.upsert.mockImplementationOnce(async (batch) => {
      await write(batch);
      fake.kv.set(LOCK, 'other-run');
    });

    expect((await ingest()).body).toMatchObject({ staleCleanupFailed: true });
    expect(fake.remove).not.toHaveBeenCalled();
  });

  it('rechecks access after all preparation, immediately before writing', async () => {
    serve(['a.go'], 'V2');
    fake.upsert.mockClear();
    fake.checkRepoAccess
      .mockResolvedValueOnce({ allowed: true, repo: 'owner/repo', indexKey: KEY })
      .mockResolvedValueOnce({ allowed: true, repo: 'owner/repo', indexKey: 'private:42' });

    expect((await ingest()).statusCode).toBe(409);
    expect(fake.upsert).not.toHaveBeenCalled();
    expect(fake.remove).not.toHaveBeenCalled();
  });
});
