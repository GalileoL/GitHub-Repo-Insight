import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VercelRequest } from '@vercel/node';

/**
 * Runs the app's storage, auth and admin code through the real Upstash clients and records
 * what goes over the wire: on a preview nothing may name a production key or namespace.
 */
function recordUpstash() {
  const commands: string[][] = [];
  const vectorPaths: string[] = [];

  const reply = (command: string[]): unknown => {
    switch (command[0].toLowerCase()) {
      case 'smembers':
        return ['req_1'];
      case 'hgetall':
        return [];
      case 'get':
        return null;
      case 'set':
        return 'OK';
      default:
        return 1;
    }
  };

  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const { host, pathname } = new URL(String(url));
    const body = JSON.parse(String(init.body)) as unknown;
    if (host === 'vector.test') {
      vectorPaths.push(pathname);
      const result = pathname.startsWith('/range') ? { vectors: [], nextCursor: '' } : [];
      return new Response(JSON.stringify({ result }), { status: 200 });
    }
    const base64 = new Headers(init.headers).get('upstash-encoding') === 'base64';
    const encode = (value: unknown): unknown => {
      if (typeof value === 'string' && value !== 'OK') return base64 ? Buffer.from(value).toString('base64') : value;
      return Array.isArray(value) ? value.map(encode) : value;
    };
    const exec = (command: unknown) => {
      const parts = (command as unknown[]).map(String);
      commands.push(parts);
      // A failed event write, so that the index entry is taken back (srem).
      if (parts[0].toLowerCase() === 'hset' && parts[1].endsWith('req_fail')) return { error: 'ERR refused' };
      return { result: encode(reply(parts)) };
    };
    const batched = /\/(pipeline|multi-exec)$/.test(pathname);
    const payload = batched ? (body as unknown[]).map(exec) : exec(body);
    return new Response(JSON.stringify(payload), { status: 200 });
  }));

  return { commands, vectorPaths };
}

const keysOf = ([name, ...args]: string[]): string[] => {
  const command = name.toLowerCase();
  if (command === 'eval') return args.slice(2, 2 + Number(args[1]));
  if (command === 'del' || command === 'exists') return args;
  return args.slice(0, 1);
};

async function exerciseApp() {
  const storage = await import('../../lib/rag/storage/index.js');
  const auth = await import('../../lib/rag/auth/index.js');
  const { refreshOnce } = await import('../../lib/rag/auth/refresh.js');
  const alerts = await import('../../lib/admin/alert-manager.js');
  const { aggregateDailyMetrics } = await import('../../lib/admin/metrics-aggregator.js');
  const { createRedis } = await import('../../lib/upstash.js');

  const chunk = {
    id: 'o/r:readme:0',
    content: 'x',
    metadata: { repo: 'O/R', type: 'readme' as const, title: 't', url: '' },
  };
  await storage.upsertChunks([chunk], [[0.1]], async () => {});
  await storage.queryVectors([0.1], 1);
  await storage.fetchChunksByIds([chunk.id]);
  await storage.fetchAllRepoChunks('O/R');
  await storage.deleteStaleRepoChunks('O/R', new Set(), async () => {});
  // The range reply is empty, so call delete itself as well.
  const { createVectorIndex } = await import('../../lib/upstash.js');
  await createVectorIndex().delete(['o/r:readme:0']);

  await storage.setRepoChunkCount('o/r', 1);
  await storage.countRepoChunks('o/r');
  await storage.clearRepoChunkCount('o/r');
  await storage.acquireIngestLock('o/r', 'token');
  await storage.renewIngestLock('o/r', 'token');
  await storage.releaseIngestLock('o/r', 'token');
  const session = { requestId: 'req_1', login: 'a', repo: 'o/r', indexKey: 'i', question: 'q', createdAt: 1 };
  await storage.setStreamSession(session);
  await storage.setStreamSessionSnapshot(session);
  await storage.setStreamSessionProgress('req_1', { lastSeq: 1, partialAnswer: 'a' });
  await storage.getStreamSession('req_1');
  await storage.deleteStreamSession('req_1');
  await storage.setShareEntry({ id: 's', repo: 'o/r', question: 'q', answer: 'a', sources: [], createdAt: 1 });
  await storage.getShareEntry('s');
  await storage.deleteShareEntry('s');
  await storage.writeEvalEvent('req_1', 'retrieval', {});
  await storage.writeEvalEventBatch('req_1', { answer: {} });
  await storage.writeEvalEventBatch('req_fail', { answer: {} });
  await storage.writeEvalFeedback('req_1', { vote: 'up' });
  await storage.getEvalFields('req_1');

  await auth.revokeSession('sid');
  await auth.revokeAllSessions('Alice');
  await auth.checkIpRateLimit({ headers: {}, socket: {} } as unknown as VercelRequest);
  await auth.checkRateLimit('Alice');
  await auth.checkIngestRateLimit('Alice');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  await auth.verifyGitHubToken('gh-token');
  // No GitHub app credentials: takes the lock, asks nothing, releases it.
  await refreshOnce(createRedis(), 'refresh-token');

  await alerts.incrementAlertStreak('timeout_streak', 'o/r');
  await alerts.checkAndFireStreakAlert('timeout_streak', 'o/r', 99, {});
  await alerts.checkThresholdAlert('github_rate_limit_low', 'o/r', 100, 1, {});
  await alerts.resetAlertStreak('timeout_streak', 'o/r');
  await aggregateDailyMetrics('2027-01-02');
}

describe('preview data isolation', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://redis.test');
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'token');
    vi.stubEnv('UPSTASH_VECTOR_REST_URL', 'https://vector.test');
    vi.stubEnv('UPSTASH_VECTOR_REST_TOKEN', 'token');
    vi.stubEnv('GITHUB_APP_CLIENT_ID', '');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  async function record(vercelEnv: string) {
    vi.stubEnv('VERCEL_ENV', vercelEnv);
    const wire = recordUpstash();
    await exerciseApp();
    return wire;
  }

  const OPERATIONS = ['upsert', 'query', 'fetch', 'range', 'delete'];
  const COMMANDS = ['del', 'eval', 'exists', 'expire', 'get', 'hgetall', 'hset', 'incr', 'sadd', 'set', 'smembers', 'srem'];

  it('keeps every Redis key and Vector operation of a preview apart', async () => {
    const { commands, vectorPaths } = await record('preview');

    const keys = commands.flatMap(keysOf);
    expect(keys.filter((key) => !/^preview:(rag|auth):/.test(key))).toEqual([]);
    expect([...new Set(commands.map((c) => c[0].toLowerCase()))].sort()).toEqual(COMMANDS);
    expect([...new Set(vectorPaths)].sort()).toEqual(OPERATIONS.map((op) => `/${op}/preview`).sort());
  });

  it('uses the production key names with only the prefix added', async () => {
    const production = (await record('production')).commands.flatMap(keysOf);
    vi.resetModules();
    const preview = (await record('preview')).commands.flatMap(keysOf);

    expect(preview.sort()).toEqual(production.map((key) => `preview:${key}`).sort());
    expect(production).toEqual(expect.arrayContaining([
      'rag:chunk-count:o/r',
      'rag:ingest-lock:o/r',
      'rag:share:s',
      'rag:eval:req_1',
      'auth:revoked:sid:sid',
      'auth:revoked:user:alice',
    ]));
  });

  it.each([
    ['', 'api-function', 1],
    ['', '', 0],
    ['production', 'api-function', 0],
  ])('warns about VERCEL_ENV="%s" in function "%s": %i', async (env, functionName, warnings) => {
    vi.stubEnv('VERCEL_ENV', env);
    vi.stubEnv('AWS_LAMBDA_FUNCTION_NAME', functionName);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { createRedis } = await import('../../lib/upstash.js');

    createRedis();

    expect(warn).toHaveBeenCalledTimes(warnings);
  });

  it.each(['production', 'development', ''])('leaves names unchanged when VERCEL_ENV is "%s"', async (env) => {
    const { commands, vectorPaths } = await record(env);

    const keys = commands.flatMap(keysOf);
    expect(keys.filter((key) => !/^(rag|auth):/.test(key))).toEqual([]);
    expect([...new Set(vectorPaths)].sort()).toEqual(OPERATIONS.map((op) => `/${op}`).sort());
  });
});
