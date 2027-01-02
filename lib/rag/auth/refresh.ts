import { createHash } from 'node:crypto';
import { createSignedPayload, randomUrlSafeString, verifySignedPayload } from './cookies.js';
import type { AppRedis } from '../../upstash.js';

/*
 * GitHub refresh tokens work once, and parallel requests all carry the same one.
 * One request (on any instance) takes a Redis lock and refreshes; the others use its result.
 */

/**
 * How long the result stays available to requests that still carry the old cookie. A long indexing
 * run only delivers the new cookie when it responds, so this outlasts any request.
 */
const RESULT_TTL_SECONDS = 15 * 60;
/** Longer than a holder can spend asking GitHub, so a live holder keeps its lock. */
const LOCK_TTL_SECONDS = 15;
const GITHUB_TIMEOUT_MS = 8_000;
const WAIT_TIMEOUT_MS = 10_000;
const WAIT_STEP_MS = 200;
/**
 * A request that used the token may fail to publish its result, and its new cookie only reaches the
 * browser when its response ends. So a rejection counts when it still stands after any request is over.
 */
const REJECTION_CONFIRM_MS = 15 * 60 * 1000;
/** As long as the session cookie, so an occasional visitor's second rejection still finds the first. */
const REJECTION_TTL_SECONDS = 30 * 24 * 60 * 60;
const RELEASE_OWN_LOCK = "if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) end return 0";

/** GitHub's and OAuth's codes for a refresh token that will never work. */
const REJECTED_ERRORS = new Set(['bad_refresh_token', 'invalid_grant']);

export interface RefreshedTokens {
  token: string;
  refreshToken?: string;
  tokenExpiresAt?: number;
  refreshTokenExpiresAt?: number;
}

export type RefreshOutcome =
  | { kind: 'ok'; tokens: RefreshedTokens }
  /** The refresh token is dead and no other request can have used it: the session is over. */
  | { kind: 'rejected' }
  /** Nothing is known (network, GitHub, Redis, a slow holder): keep the session. */
  | { kind: 'unavailable' };

export function parsePositiveSeconds(value: unknown): number | undefined {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined;
}

async function requestRefresh(refreshToken: string): Promise<RefreshOutcome> {
  const clientId = process.env.GITHUB_APP_CLIENT_ID;
  const clientSecret = process.env.GITHUB_APP_CLIENT_SECRET;
  if (!clientId || !clientSecret) return { kind: 'unavailable' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GITHUB_TIMEOUT_MS);
  try {
    const response = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }),
      signal: controller.signal,
    });
    if (response.status >= 500) return { kind: 'unavailable' };

    const body = (await response.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: unknown;
      refresh_token_expires_in?: unknown;
      error?: string;
    };
    if (body.error && REJECTED_ERRORS.has(body.error)) return { kind: 'rejected' };
    if (!response.ok || body.error || !body.access_token) return { kind: 'unavailable' };

    const now = Date.now();
    const expiresIn = parsePositiveSeconds(body.expires_in);
    const refreshExpiresIn = parsePositiveSeconds(body.refresh_token_expires_in);
    return {
      kind: 'ok',
      tokens: {
        token: body.access_token,
        refreshToken: body.refresh_token,
        tokenExpiresAt: expiresIn ? now + expiresIn * 1000 : undefined,
        refreshTokenExpiresAt: refreshExpiresIn ? now + refreshExpiresIn * 1000 : undefined,
      },
    };
  } catch {
    return { kind: 'unavailable' };
  } finally {
    clearTimeout(timer);
  }
}

async function readResult(redis: AppRedis, resultKey: string): Promise<RefreshOutcome | null> {
  // Encrypted and signed like the session cookie.
  const tokens = verifySignedPayload<RefreshedTokens>((await redis.get<string>(resultKey)) ?? undefined);
  return tokens ? { kind: 'ok', tokens } : null;
}

async function waitForResult(redis: AppRedis, resultKey: string, lockKey: string): Promise<RefreshOutcome> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, WAIT_STEP_MS));
    const holding = await redis.get(lockKey);
    // Read after the lock: the holder publishes its result before it releases.
    const result = await readResult(redis, resultKey);
    if (result) return result;
    if (!holding) break;
  }
  return { kind: 'unavailable' };
}

async function publish(redis: AppRedis, resultKey: string, outcome: RefreshOutcome): Promise<void> {
  if (outcome.kind !== 'ok') return;
  await redis.set(resultKey, createSignedPayload({ ...outcome.tokens }), { ex: RESULT_TTL_SECONDS });
}

/** What a rejection by GitHub means once a lost race is taken into account. */
async function judgeRejection(redis: AppRedis, resultKey: string, rejectedKey: string): Promise<RefreshOutcome> {
  const winner = await readResult(redis, resultKey);
  if (winner) return winner;
  await redis.set(rejectedKey, Date.now(), { nx: true, ex: REJECTION_TTL_SECONDS });
  const firstRejected = await redis.get<number>(rejectedKey);
  return firstRejected && Date.now() - firstRejected >= REJECTION_CONFIRM_MS
    ? { kind: 'rejected' }
    : { kind: 'unavailable' };
}

export async function refreshOnce(redis: AppRedis, refreshToken: string): Promise<RefreshOutcome> {
  const id = createHash('sha256').update(refreshToken).digest('hex');
  const resultKey = `auth:refresh:result:${id}`;
  const lockKey = `auth:refresh:lock:${id}`;
  const owner = randomUrlSafeString(12);
  let waiting = false;

  try {
    const shared = await readResult(redis, resultKey);
    if (shared) return shared;

    if (!(await redis.set(lockKey, owner, { nx: true, ex: LOCK_TTL_SECONDS }))) {
      waiting = true;
      return await waitForResult(redis, resultKey, lockKey);
    }

    // The previous holder may have finished between the read and the lock.
    const late = await readResult(redis, resultKey);
    if (late) {
      // A failed release is harmless, the lock expires: the result must not be lost over it.
      await redis.eval(RELEASE_OWN_LOCK, [lockKey], [owner]).catch(() => {});
      return late;
    }
  } catch {
    // Another request holds the lock: asking GitHub now could take the token from it.
    if (waiting) return { kind: 'unavailable' };
    // Without Redis, still try, but a rejection may only mean that another request won.
    const direct = await requestRefresh(refreshToken);
    await publish(redis, resultKey, direct).catch(() => {});
    return direct.kind === 'rejected' ? { kind: 'unavailable' } : direct;
  }

  let outcome = await requestRefresh(refreshToken);
  try {
    if (outcome.kind === 'rejected') {
      outcome = await judgeRejection(redis, resultKey, `auth:refresh:rejected:${id}`);
    } else {
      await publish(redis, resultKey, outcome);
    }
    // Only after the result is published, so that waiting requests cannot miss it.
    await redis.eval(RELEASE_OWN_LOCK, [lockKey], [owner]);
  } catch {
    // A lock that is not released expires. A rejection that could not be checked does not count.
    if (outcome.kind === 'rejected') return { kind: 'unavailable' };
  }
  return outcome;
}
