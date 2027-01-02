/**
 * The only place that creates Upstash clients.
 *
 * Preview deployments use the same Redis database and Vector index as production, so on
 * `VERCEL_ENV=preview` every vector goes to its own namespace and every Redis key gets a
 * prefix. Production and local development use the default namespace and unprefixed keys.
 */
import { Redis } from '@upstash/redis';
import { Index } from '@upstash/vector';

const PREVIEW_VECTOR_NAMESPACE = 'preview';
const PREVIEW_REDIS_PREFIX = 'preview:';

/**
 * The Redis commands the app may use, and where each takes its keys. Commands not listed
 * here do not exist on the preview client: add one only together with its key positions.
 */
const REDIS_COMMANDS = {
  get: 'first',
  set: 'first',
  incr: 'first',
  expire: 'first',
  sadd: 'first',
  srem: 'first',
  smembers: 'first',
  hset: 'first',
  hgetall: 'first',
  del: 'every',
  exists: 'every',
  eval: 'script',
} as const;

export type AppRedis = Pick<Redis, keyof typeof REDIS_COMMANDS>;

/** No `reset`, and no way to pick another namespace. */
export type AppIndex = Pick<ReturnType<Index['namespace']>, 'upsert' | 'query' | 'fetch' | 'range' | 'delete'>;

function isPreview(): boolean {
  // A deployed function (Vercel runs them on Lambda) always has VERCEL_ENV, unless system
  // environment variables are not exposed. Previews would then use production data.
  if (!process.env.VERCEL_ENV && process.env.AWS_LAMBDA_FUNCTION_NAME) {
    console.warn('VERCEL_ENV is not set: using production Upstash data, also if this is a preview.');
  }
  return process.env.VERCEL_ENV === 'preview';
}

const previewKey = (key: unknown) => `${PREVIEW_REDIS_PREFIX}${String(key)}`;

function prefixArgs(kind: (typeof REDIS_COMMANDS)[keyof typeof REDIS_COMMANDS], args: unknown[]): unknown[] {
  if (kind === 'every') return args.map(previewKey);
  // eval(script, keys, argv): scripts must reach keys through KEYS only.
  if (kind === 'script') return [args[0], (args[1] as unknown[]).map(previewKey), ...args.slice(2)];
  return [previewKey(args[0]), ...args.slice(1)];
}

function withPreviewPrefix(redis: Redis): AppRedis {
  const client = redis as unknown as Record<string, (...args: unknown[]) => unknown>;
  return Object.fromEntries(
    Object.entries(REDIS_COMMANDS).map(([name, kind]) => [
      name,
      (...args: unknown[]) => client[name](...prefixArgs(kind, args)),
    ]),
  ) as unknown as AppRedis;
}

export function isRedisConfigured(): boolean {
  return !!(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);
}

export function createRedis(): AppRedis {
  const redis = new Redis({
    url: process.env.UPSTASH_REDIS_REST_URL!,
    token: process.env.UPSTASH_REDIS_REST_TOKEN!,
  });
  return isPreview() ? withPreviewPrefix(redis) : redis;
}

export function createVectorIndex(): AppIndex {
  const index = new Index({
    url: process.env.UPSTASH_VECTOR_REST_URL!,
    token: process.env.UPSTASH_VECTOR_REST_TOKEN!,
  });
  return isPreview() ? index.namespace(PREVIEW_VECTOR_NAMESPACE) : index;
}
