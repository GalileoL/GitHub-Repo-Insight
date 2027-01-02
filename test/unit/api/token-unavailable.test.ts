import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => new Map<string, unknown>());

vi.mock('@upstash/redis', () => ({
  Redis: class {
    async get(key: string) {
      return store.get(key) ?? null;
    }
    async set(key: string, value: unknown, options: { nx?: boolean } = {}) {
      if (options.nx && store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    }
    async eval(_script: string, [key]: string[]) {
      store.delete(key);
      return 1;
    }
    async incr() {
      return 1;
    }
    async expire() {
      return 1;
    }
  },
}));

import authHandler from '../../../api/auth/[action].js';
import githubHandler from '../../../api/github.js';
import askHandler from '../../../api/rag/ask.js';
import feedbackHandler from '../../../api/rag/feedback.js';
import ingestHandler from '../../../api/rag/ingest.js';
import resumeHandler from '../../../api/rag/resume.js';
import shareHandler from '../../../api/rag/share.js';
import statusHandler from '../../../api/rag/status.js';
import { createSignedPayload } from '../../../lib/rag/auth/cookies.js';
import { _resetRedis } from '../../../lib/rag/auth/index.js';

const sessionCookie = (overrides: Record<string, unknown> = {}) =>
  `gh_app_session=${encodeURIComponent(
    createSignedPayload({
      sessionId: 'sid-1',
      token: 'old-access',
      refreshToken: 'old-refresh',
      tokenExpiresAt: Date.now() - 1_000,
      login: 'octocat',
      userId: 1,
      avatarUrl: 'a.png',
      issuedAt: Date.now() - 1_000,
      ...overrides,
    }),
  )}`;

function response() {
  const res = {
    statusCode: 200,
    body: undefined as Record<string, unknown> | undefined,
    headers: {} as Record<string, unknown>,
    setHeader(name: string, value: unknown) {
      res.headers[name] = value;
    },
    getHeader: (name: string) => res.headers[name],
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(body: Record<string, unknown>) {
      res.body = body;
      return res;
    },
    end: () => res,
  };
  return res;
}

const request = (cookie: string | undefined, overrides: Record<string, unknown> = {}) => ({
  method: 'GET',
  query: { path: '/repos/owner/repo', repo: 'owner/repo' },
  body: {},
  headers: { cookie },
  socket: {},
  ...overrides,
});

async function call(handler: unknown, req: unknown) {
  const res = response();
  await (handler as (req: unknown, res: unknown) => Promise<unknown>)(req, res);
  return res;
}

describe('a session without a usable token', () => {
  let originalEnv: NodeJS.ProcessEnv;
  let refreshAnswer: () => Response;
  let apiCalls: Array<string | undefined>;

  beforeEach(() => {
    originalEnv = { ...process.env };
    process.env.AUTH_SESSION_SECRET = 'test-secret';
    process.env.GITHUB_APP_CLIENT_ID = 'client-id';
    process.env.GITHUB_APP_CLIENT_SECRET = 'client-secret';
    process.env.UPSTASH_REDIS_REST_URL = 'https://fake-redis.upstash.io';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'fake-token';
    store.clear();
    _resetRedis();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    refreshAnswer = () => new Response('unavailable', { status: 503 });
    apiCalls = [];
    vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit) => {
      if (String(url).includes('/login/oauth/access_token')) return refreshAnswer();
      apiCalls.push(new Headers(init?.headers).get('authorization') ?? undefined);
      return Response.json({ id: 1 });
    });
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const unavailable = { code: 'session_token_unavailable', retryable: true };

  it('is a retryable error from the proxy, not an anonymous request', async () => {
    const res = await call(githubHandler, request(sessionCookie()));

    expect(res.statusCode).toBe(503);
    expect(res.body).toMatchObject(unavailable);
    expect(res.headers['Cache-Control']).toBe('private, no-store');
    expect(apiCalls).toEqual([]);
  });

  it('is the same error for GraphQL requests', async () => {
    const req = request(sessionCookie(), { method: 'POST', body: { path: '/graphql', query: '{viewer{login}}' } });

    expect((await call(githubHandler, req)).body).toMatchObject(unavailable);
    expect(apiCalls).toEqual([]);
  });

  it.each([
    ['ask', askHandler, { method: 'POST', body: { repo: 'owner/repo', question: 'q' } }],
    ['resume', resumeHandler, { method: 'POST', body: { requestId: 'r', lastSeq: 0 } }],
    ['ingest', ingestHandler, { method: 'POST', body: { repo: 'owner/repo' } }],
    ['feedback', feedbackHandler, { method: 'POST', body: { requestId: 'r', thumbsUp: true } }],
    ['share', shareHandler, { method: 'POST', body: { repo: 'owner/repo', question: 'q', answer: 'a' } }],
    ['status', statusHandler, {}],
  ])('is the same error from /api/rag/%s', async (_name, handler, overrides) => {
    const res = await call(handler, request(sessionCookie(), overrides));

    expect(res.statusCode).toBe(503);
    expect(res.body).toMatchObject(unavailable);
  });

  it('is final once GitHub has rejected the refresh token for good', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    refreshAnswer = () => Response.json({ error: 'bad_refresh_token' });
    const cookie = sessionCookie();
    expect((await call(githubHandler, request(cookie))).body).toMatchObject(unavailable);
    vi.setSystemTime(Date.now() + 16 * 60_000);

    const res = await call(githubHandler, request(cookie));

    expect(res.statusCode).toBe(401);
    expect(res.body).toMatchObject({ code: 'session_token_unavailable', retryable: false });
  });

  const final = { code: 'session_token_unavailable', retryable: false };
  const cookiesSet = (res: ReturnType<typeof response>) => [res.headers['Set-Cookie'] ?? []].flat() as string[];

  /** Gets the session rejected for good, and returns the cookies the browser then holds. */
  async function rejectedSession() {
    vi.useFakeTimers({ toFake: ['Date'] });
    refreshAnswer = () => Response.json({ error: 'bad_refresh_token' });
    const cookie = sessionCookie();
    await call(githubHandler, request(cookie));
    vi.setSystemTime(Date.now() + 16 * 60_000);
    const res = await call(githubHandler, request(cookie));
    return [cookie, ...cookiesSet(res).map((c) => c.split(';')[0])].join('; ');
  }

  it('stays final on the requests that follow, instead of turning anonymous', async () => {
    const cookie = await rejectedSession();

    expect((await call(githubHandler, request(cookie))).body).toMatchObject(final);
    expect((await call(statusHandler, request(cookie))).body).toMatchObject(final);
    expect(apiCalls).toEqual([]);
  });

  it('becomes a visitor once the session check has reported the sign-out', async () => {
    const cookie = await rejectedSession();

    const check = await call(authHandler, request(cookie, { query: { action: 'session' } }));

    expect(check.body).toEqual({ authenticated: false, user: null });
    // Only this session's own cookie is written, so a late response cannot undo a newer sign-in.
    const written = cookiesSet(check);
    expect(written.map((c) => c.split('=')[0])).toEqual(['gh_app_tokens_sid-1']);
    const signIn = cookie.split('; ')[0];
    const later = await call(githubHandler, request(`${signIn}; ${written[0].split(';')[0]}`));
    expect(later.statusCode).toBe(200);
    expect(apiCalls).toEqual([undefined]);
  });

  it.each([
    ['its refresh token has expired', { refreshTokenExpiresAt: Date.now() - 1 }],
    ['its expired token has no refresh token', { refreshToken: undefined }],
  ])('is final when %s, until the session check reports it', async (_name, overrides) => {
    const cookie = sessionCookie(overrides);
    expect((await call(githubHandler, request(cookie))).body).toMatchObject(final);
    expect((await call(statusHandler, request(cookie))).body).toMatchObject(final);
    expect(apiCalls).toEqual([]);

    const check = await call(authHandler, request(cookie, { query: { action: 'session' } }));

    expect(check.body).toEqual({ authenticated: false, user: null });
    const reported = `${cookie}; ${cookiesSet(check)[0].split(';')[0]}`;
    expect((await call(githubHandler, request(reported))).statusCode).toBe(200);
  });

  it('treats a rejected session that was also revoked as a visitor', async () => {
    const cookie = await rejectedSession();
    store.set('auth:revoked:sid:sid-1', '1');

    expect((await call(githubHandler, request(cookie))).statusCode).toBe(200);
    expect(apiCalls).toEqual([undefined]);
  });

  it('leaves visitors without a session anonymous', async () => {
    const res = await call(githubHandler, request(undefined));

    expect(res.statusCode).toBe(200);
    expect(apiCalls).toEqual([undefined]);
    expect((await call(statusHandler, request(undefined))).statusCode).toBe(401);
  });

  it('uses a token that is still valid while refreshing fails', async () => {
    const res = await call(githubHandler, request(sessionCookie({ tokenExpiresAt: Date.now() + 30_000 })));

    expect(res.statusCode).toBe(200);
    expect(apiCalls).toEqual(['Bearer old-access']);
  });
});
