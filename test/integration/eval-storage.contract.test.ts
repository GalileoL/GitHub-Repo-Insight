import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Runs the real @upstash/redis client against an in-memory HTTP fake. Mocking the
 * client itself hid the fact that it JSON-parses hash values on read, which broke
 * feedback (always 404) and the daily report (always 0).
 */
function installFakeUpstash() {
  const hashes = new Map<string, Map<string, string>>();
  const sets = new Map<string, Set<string>>();

  const run = ([name, key, ...args]: string[]): unknown => {
    switch (name.toLowerCase()) {
      case 'hset': {
        const hash = hashes.get(key) ?? new Map<string, string>();
        for (let i = 0; i < args.length; i += 2) hash.set(args[i], args[i + 1]);
        hashes.set(key, hash);
        return args.length / 2;
      }
      case 'hgetall':
        return [...(hashes.get(key) ?? new Map<string, string>())].flat();
      case 'sadd':
        sets.set(key, new Set([...(sets.get(key) ?? []), ...args]));
        return args.length;
      case 'smembers':
        return [...(sets.get(key) ?? [])];
      case 'expire':
        return 1;
      default:
        throw new Error(`Unsupported command: ${name}`);
    }
  };
  const encode = (value: unknown): unknown => {
    if (typeof value === 'string') return Buffer.from(value).toString('base64');
    return Array.isArray(value) ? value.map(encode) : value;
  };

  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as unknown[];
    const base64 = new Headers(init.headers).get('upstash-encoding') === 'base64';
    const exec = (command: unknown) => {
      const result = run((command as unknown[]).map(String));
      return { result: base64 ? encode(result) : result };
    };
    const payload = /\/(pipeline|multi-exec)$/.test(String(url)) ? body.map(exec) : exec(body);
    return new Response(JSON.stringify(payload), { status: 200 });
  }));
}

describe('eval storage through the real Upstash client', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://fake.upstash.io');
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'token');
    installFakeUpstash();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('reads back what it wrote for feedback and the daily report', async () => {
    const storage = await import('../../lib/rag/storage/index.js');
    const { aggregateDailyMetrics } = await import('../../lib/admin/metrics-aggregator.js');
    await storage.writeEvalEventBatch('req_1', {
      retrieval: { login: 'alice', category: 'code' },
      code_fetch: { fetchedFiles: ['src/a.ts'], failedFiles: [], summaryOnlyFallback: false },
      answer: { usedRetrievedCode: true },
    });

    const fields = await storage.getEvalFields('req_1', ['retrieval']);
    expect(JSON.parse(fields!.retrieval)).toMatchObject({ login: 'alice', category: 'code' });

    const metrics = await aggregateDailyMetrics(new Date().toISOString().slice(0, 10));
    expect(metrics.totalRequests).toBe(1);
    expect(metrics.categoryDistribution).toEqual({ code: 1 });
    expect(metrics.answerUsedRetrievedCodeRatio).toBe(1);
  });
});
