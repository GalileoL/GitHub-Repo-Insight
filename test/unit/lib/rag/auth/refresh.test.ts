import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const redisState = vi.hoisted(() => ({
  /** Return true to make one command fail. */
  fails: (() => false) as (command: string, key: string) => boolean,
  store: new Map<string, { value: unknown; expiresAt: number }>(),
  down: false,
  writes: [] as Array<{ key: string; value: unknown; ex?: number }>,
}));

vi.mock('@upstash/redis', () => ({
  Redis: class {
    private live(key: string, command = 'other') {
      if (redisState.down || redisState.fails(command, key)) throw new Error('redis unavailable');
      const entry = redisState.store.get(key);
      return entry && entry.expiresAt > Date.now() ? entry : undefined;
    }
    async get(key: string) {
      return this.live(key, 'get')?.value ?? null;
    }
    async set(key: string, value: unknown, options: { ex?: number; nx?: boolean } = {}) {
      if (this.live(key, 'set') && options.nx) return null;
      redisState.writes.push({ key, value, ex: options.ex });
      redisState.store.set(key, { value, expiresAt: Date.now() + (options.ex ?? 1e9) * 1000 });
      return 'OK';
    }
    /** The only script in use: delete the lock if this request still owns it. */
    async eval(_script: string, [key]: string[], [owner]: string[]) {
      if (this.live(key)?.value === owner) redisState.store.delete(key);
      return 1;
    }
  },
}));

import authHandler from '../../../../../api/auth/[action].js';
import { createSignedPayload, verifySignedPayload } from '../../../../../lib/rag/auth/cookies.js';
import {
  _resetRedis,
  clearGitHubSession,
  establishGitHubSession,
  getActiveSessionUser,
  resolveGitHubToken,
  revokeAllSessions,
} from '../../../../../lib/rag/auth/index.js';

const NEW_TOKENS = {
  access_token: 'new-access-secret',
  refresh_token: 'new-refresh-secret',
  expires_in: 28_800,
  refresh_token_expires_in: 15_897_600,
};

const session = (overrides: Record<string, unknown> = {}) => ({
  sessionId: 'sid-1',
  token: 'old-access-secret',
  refreshToken: 'old-refresh-secret',
  tokenExpiresAt: Date.now() - 1_000,
  refreshTokenExpiresAt: Date.now() + 86_400_000,
  login: 'octocat',
  userId: 1,
  avatarUrl: 'https://example.com/a.png',
  issuedAt: Date.now() - 3_600_000,
  ...overrides,
});

function request(payload = session()) {
  const cookie = `gh_app_session=${encodeURIComponent(createSignedPayload(payload))}`;
  return { headers: { cookie }, socket: {} } as never;
}

function response() {
  const headers: Record<string, string | string[]> = {};
  return {
    setHeader: (name: string, value: string | string[]) => void (headers[name] = value),
    getHeader: (name: string) => headers[name],
  } as never;
}

const getGitHubAccessToken = async (...args: Parameters<typeof resolveGitHubToken>) =>
  (await resolveGitHubToken(...args)).token;

type Res = { getHeader: (name: string) => string | string[] | undefined };
const cookiesOf = (res: Res) => [res.getHeader('Set-Cookie') ?? []].flat();
const cookieOf = (res: Res) => cookiesOf(res).join('\n');
const renewalIn = (res: Res) => {
  const cookie = cookiesOf(res).find((c) => c.startsWith('gh_app_tokens_sid-1='));
  return verifySignedPayload<Record<string, unknown>>(
    cookie && decodeURIComponent(cookie.split(';')[0].split('=')[1]),
  );
};

const ended = (res: Res) => renewalIn(res)?.ended === true;

/** The request a browser would send after receiving these responses. */
function browser(...responses: Res[]) {
  const jar = new Map<string, string>();
  for (const cookie of responses.flatMap(cookiesOf)) {
    const [pair] = cookie.split(';');
    const name = pair.slice(0, pair.indexOf('='));
    if (cookie.includes('Max-Age=0')) jar.delete(name);
    else jar.set(name, pair);
  }
  return { headers: { cookie: [...jar.values()].join('; ') }, socket: {} } as never;
}

async function signIn(res: ReturnType<typeof response>, login: string, token: string) {
  await establishGitHubSession(res, { access_token: token }, { login, id: 2, avatar_url: 'a.png' });
}

const revoked = () => [...redisState.store.keys()].some((key) => key.startsWith('auth:revoked:'));

/** GitHub as it behaves: a refresh token works exactly once. */
function github() {
  const used = new Set<string>();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const { refresh_token } = JSON.parse(String(init?.body)) as { refresh_token: string };
    const first = !used.has(refresh_token);
    used.add(refresh_token);
    await gate;
    return Response.json(first ? NEW_TOKENS : { error: 'bad_refresh_token' });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, release };
}

const answer = (respond: () => Promise<Response>) => {
  const fetchMock = vi.fn(respond);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

describe('GitHub access token refresh', () => {
  let originalEnv: NodeJS.ProcessEnv;
  let logged: string[];

  beforeEach(() => {
    originalEnv = { ...process.env };
    process.env.AUTH_SESSION_SECRET = 'test-secret';
    process.env.GITHUB_APP_CLIENT_ID = 'client-id';
    process.env.GITHUB_APP_CLIENT_SECRET = 'client-secret';
    redisState.store.clear();
    redisState.writes = [];
    redisState.down = false;
    redisState.fails = () => false;
    logged = [];
    vi.spyOn(console, 'log').mockImplementation((...args) => void logged.push(args.join(' ')));
    _resetRedis();
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('shares one refresh between parallel requests with the same expired token', async () => {
    const { fetchMock, release } = github();
    const responses = [response(), response(), response(), response()];

    const payload = session();
    const tokens = responses.map((res) => getGitHubAccessToken(request(payload), res));
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();

    expect(await Promise.all(tokens)).toEqual(Array(4).fill('new-access-secret'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(revoked()).toBe(false);
    const renewals = responses.map((res) => renewalIn(res));
    expect(renewals.every((r) => r?.refreshToken === 'new-refresh-secret')).toBe(true);
    // Identical payloads, so it does not matter which response the browser processes last.
    expect(new Set(renewals.map((r) => JSON.stringify(r))).size).toBe(1);
    // The session cookie is left alone, so a slow response cannot replace a newer sign-in.
    expect(responses.flatMap(cookiesOf).every((c) => c.startsWith('gh_app_tokens_sid-1='))).toBe(true);
  });

  it('gives a late request with the old cookie the shared result', async () => {
    const { fetchMock, release } = github();
    release();
    await getGitHubAccessToken(request(), response());
    const res = response();

    expect(await getGitHubAccessToken(request(), res)).toBe('new-access-secret');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(ended(res)).toBe(false);
  });

  it('still shares the result while the request that refreshed is running minutes later', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { fetchMock, release } = github();
    release();
    const payload = session();
    await getGitHubAccessToken(request(payload), response());
    vi.setSystemTime(Date.now() + 14 * 60_000);

    expect(await getGitHubAccessToken(request(payload), response())).toBe('new-access-secret');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('clears the refreshed tokens of earlier sessions at sign-in, keeping the new session', async () => {
    const flow = createSignedPayload({ state: 's', codeVerifier: 'v', returnTo: '/', createdAt: Date.now() });
    answer(async () => Response.json({ access_token: 't', login: 'hubot', id: 2, avatar_url: 'a.png' }));
    const req = {
      method: 'POST',
      query: { action: 'github' },
      body: { code: 'c', state: 's' },
      headers: { host: 'localhost:3000', cookie: `gh_oauth_flow=${flow}; gh_app_tokens_sid-1=old` },
      socket: {},
    };
    const res = response() as Res & Record<string, unknown>;
    res.status = () => res;
    res.json = () => res;

    await authHandler(req as never, res as never);

    const cookies = cookiesOf(res);
    expect(cookies.find((c) => c.startsWith('gh_app_tokens_sid-1='))).toContain('Max-Age=0');
    expect(cookies.find((c) => c.startsWith('gh_app_session='))).toContain('Max-Age=2592000');
  });

  it('stores the shared tokens encrypted and briefly, and never logs them', async () => {
    github().release();

    await getGitHubAccessToken(request(), response());

    expect(redisState.writes.length).toBeGreaterThan(0);
    const dump = JSON.stringify([redisState.writes, logged]);
    for (const secret of ['new-access-secret', 'new-refresh-secret', 'old-access-secret', 'old-refresh-secret']) {
      expect(dump).not.toContain(secret);
    }
    expect(redisState.writes.every((write) => write.ex !== undefined && write.ex <= 900)).toBe(true);
  });

  it.each([
    ['a network error', () => Promise.reject(new TypeError('fetch failed'))],
    ['a GitHub 503', async () => new Response('unavailable', { status: 503 })],
    ['an unreadable answer', async () => new Response('<html>')],
    ['a client configuration error', async () => Response.json({ error: 'incorrect_client_credentials' })],
  ])('keeps the session after %s, and refreshes on a later request', async (_name, respond) => {
    answer(respond);
    const res = response();

    expect(await getGitHubAccessToken(request(), res)).toBeUndefined();
    expect(cookieOf(res)).toBe('');
    expect(revoked()).toBe(false);

    github().release();
    expect(await getGitHubAccessToken(request(), response())).toBe('new-access-secret');
  });

  const rejectAll = () => answer(async () => Response.json({ error: 'bad_refresh_token' }));

  it('ends the session only when GitHub still rejects the token 15 minutes later', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    rejectAll();
    const payload = session();
    const first = response();
    expect(await getGitHubAccessToken(request(payload), first)).toBeUndefined();
    vi.setSystemTime(Date.now() + 14 * 60_000);
    await getGitHubAccessToken(request(payload), first);
    expect(cookieOf(first)).toBe('');

    vi.setSystemTime(Date.now() + 60_000);
    const res = response();
    await getGitHubAccessToken(request(payload), res);

    expect(ended(res)).toBe(true);
    expect(revoked()).toBe(false);
    const signedIn = response();
    await signIn(signedIn, 'octocat', 'fresh');
    expect(await getActiveSessionUser(browser(signedIn, res), response())).toMatchObject({ login: 'octocat' });
  });

  it('remembers the first rejection for a visitor who returns days later', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    rejectAll();
    const payload = session({ refreshTokenExpiresAt: Date.now() + 180 * 86_400_000 });
    await getGitHubAccessToken(request(payload), response());
    vi.setSystemTime(Date.now() + 25 * 60 * 60_000);
    const res = response();

    await getGitHubAccessToken(request(payload), res);

    expect(ended(res)).toBe(true);
  });

  it.each([
    ['could not reach Redis at all', (command: string) => command !== 'none'],
    ['could not publish its result', (command: string, key: string) => command === 'set' && key.includes(':result:')],
  ])('keeps the winner signed in when it %s', async (_name, fails) => {
    const { release } = github();
    release();
    redisState.fails = fails;
    const winner = response();
    await getGitHubAccessToken(request(), winner);
    redisState.fails = () => false;
    redisState.store.clear();

    const loser = response();
    expect(await getGitHubAccessToken(request(), loser)).toBeUndefined();

    expect(cookieOf(loser)).toBe('');
  });

  it('does not ask GitHub when a waiting request loses Redis', async () => {
    const { fetchMock, release } = github();
    const holder = getGitHubAccessToken(request(), response());
    await new Promise((resolve) => setTimeout(resolve, 20));
    let polls = 0;
    redisState.fails = (command, key) => command === 'get' && key.includes(':lock:') && ++polls > 0;

    expect(await getGitHubAccessToken(request(), response())).toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    release();
    expect(await holder).toBe('new-access-secret');
  });

  it('leaves a lock alone that another request holds by now', async () => {
    const { release } = github();
    const pending = getGitHubAccessToken(request(), response());
    await new Promise((resolve) => setTimeout(resolve, 20));
    const key = [...redisState.store.keys()].find((k) => k.startsWith('auth:refresh:lock:'))!;
    redisState.store.set(key, { value: 'someone-else', expiresAt: Date.now() + 15_000 });
    release();
    await pending;

    expect(redisState.store.get(key)?.value).toBe('someone-else');
  });

  it('releases the lock when the result turns up just after taking it', async () => {
    const { fetchMock } = github();
    redisState.fails = (command, key) => {
      // The previous holder publishes between this request's first read and its lock.
      if (command === 'set' && key.startsWith('auth:refresh:lock:')) {
        redisState.store.set(key.replace(':lock:', ':result:'), {
          value: createSignedPayload({ token: 'winner-access' }),
          expiresAt: Date.now() + 60_000,
        });
      }
      return false;
    };

    expect(await getGitHubAccessToken(request(), response())).toBe('winner-access');

    expect(fetchMock).not.toHaveBeenCalled();
    expect([...redisState.store.keys()].some((key) => key.startsWith('auth:refresh:lock:'))).toBe(false);
  });

  it('cannot replace a newer sign-in with a late response of the old session', async () => {
    github().release();
    const slow = response();
    await getGitHubAccessToken(request(), slow);
    const signedIn = response();
    await signIn(signedIn, 'hubot', 'hubot-token');

    const later = browser(signedIn, slow);

    expect(await getGitHubAccessToken(later, response())).toBe('hubot-token');
    expect(await getActiveSessionUser(later, response())).toMatchObject({ login: 'hubot' });
  });

  it('uses the refreshed tokens, and the session check extends the session with them', async () => {
    const { fetchMock, release } = github();
    release();
    const payload = session();
    const refreshed = response();
    await getGitHubAccessToken(request(payload), refreshed);
    const original = { getHeader: () => `gh_app_session=${encodeURIComponent(createSignedPayload(payload))}` };
    const jar = browser(original, refreshed);

    expect(await getGitHubAccessToken(jar, response())).toBe('new-access-secret');
    const check = response();
    await getActiveSessionUser(jar, check);

    expect(cookieOf(check)).toMatch(/^gh_app_session=.*Max-Age=2592000/);
    expect(await getGitHubAccessToken(browser(check), response())).toBe('new-access-secret');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not end the session when a lost race turns up after the rejection', async () => {
    answer(async () => {
      // Another instance published its result while this one was asking GitHub.
      const key = [...redisState.store.keys()].find((k) => k.startsWith('auth:refresh:lock:'))!;
      redisState.store.set(key.replace(':lock:', ':result:'), {
        value: createSignedPayload({ token: 'winner-access', refreshToken: 'winner-refresh' }),
        expiresAt: Date.now() + 60_000,
      });
      return Response.json({ error: 'bad_refresh_token' });
    });
    const res = response();

    expect(await getGitHubAccessToken(request(), res)).toBe('winner-access');
    expect(ended(res)).toBe(false);
  });

  it('leaves the session alone when the request holding the refresh does not finish in time', async () => {
    const { fetchMock } = github();
    vi.useFakeTimers();
    void getGitHubAccessToken(request(), response());
    await vi.advanceTimersByTimeAsync(0);
    // A holder that hangs past its own GitHub timeout, as if the instance froze.
    fetchMock.mockClear();
    const res = response();
    const loser = getGitHubAccessToken(request(), res);

    await vi.advanceTimersByTimeAsync(12_000);

    expect(await loser).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(cookieOf(res)).toBe('');
    expect(revoked()).toBe(false);
  });

  it('lets a sign-out during the refresh win', async () => {
    const { release } = github();
    const res = response();
    const pending = getGitHubAccessToken(request(), res);
    await new Promise((resolve) => setTimeout(resolve, 20));

    await clearGitHubSession(request(), response());
    release();

    expect(await pending).toBeUndefined();
    expect(cookieOf(res)).toBe('');
  });

  it('lets a revocation of all sessions during the refresh win', async () => {
    const { release } = github();
    const res = response();
    const pending = getGitHubAccessToken(request(), res);
    await new Promise((resolve) => setTimeout(resolve, 20));

    await revokeAllSessions('octocat');
    release();

    expect(await pending).toBeUndefined();
    expect(cookieOf(res)).toBe('');
  });

  it('does not report a revoked session as signed in', async () => {
    expect(await getActiveSessionUser(request(), response())).toMatchObject({ login: 'octocat' });

    await clearGitHubSession(request(), response());

    expect(await getActiveSessionUser(request(), response())).toBeNull();
  });

  describe('without Redis', () => {
    beforeEach(() => {
      redisState.down = true;
    });

    it('still refreshes', async () => {
      github().release();
      const res = response();

      expect(await getGitHubAccessToken(request(), res)).toBe('new-access-secret');
      expect(renewalIn(res)?.refreshToken).toBe('new-refresh-secret');
    });

    it('never ends the session, because a lost race cannot be ruled out', async () => {
      answer(async () => Response.json({ error: 'bad_refresh_token' }));
      const res = response();

      expect(await getGitHubAccessToken(request(), res)).toBeUndefined();
      expect(cookieOf(res)).toBe('');
    });
  });
});
