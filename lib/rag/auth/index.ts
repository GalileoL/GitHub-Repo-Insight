import { Redis } from '@upstash/redis';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createHash } from 'node:crypto';
import {
  buildSetCookie,
  buildClearCookie,
  createSignedPayload,
  parseCookieHeader,
  randomUrlSafeString,
  verifySignedPayload,
} from './cookies.js';
import { parsePositiveSeconds, refreshOnce, type RefreshedTokens } from './refresh.js';
import type { UnusableToken } from './token-unavailable.js';

type AuthAuditEvent =
  | 'login'
  | 'logout'
  | 'token_refresh'
  | 'token_refresh_failed'
  | 'auth_failed'
  | 'session_revoked'
  | 'ip_rate_limited';

interface AuditLogEntry {
  category: 'auth_audit';
  event: AuthAuditEvent;
  login?: string;
  ip?: string;
  sessionId?: string;
  detail?: string;
  ts: string;
}

export function logAuthEvent(req: VercelRequest, event: AuthAuditEvent, extra?: Partial<Pick<AuditLogEntry, 'login' | 'sessionId' | 'detail'>>): void {
  const forwarded = req.headers['x-forwarded-for'];
  const first = Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(',')[0]?.trim();
  const remoteAddress = req.socket?.remoteAddress?.trim();
  const ip = first || remoteAddress || '0.0.0.0';
  const entry: AuditLogEntry = {
    category: 'auth_audit',
    event,
    ip,
    ts: new Date().toISOString(),
    ...extra,
  };
  console.log(JSON.stringify(entry));
}

/** Daily question limit for regular users (configurable via env) */
const DAILY_LIMIT = Math.max(1, Number(process.env.RAG_DAILY_LIMIT) || 20);

/** Daily ingest (index) limit for regular users (configurable via env) */
const DAILY_INGEST_LIMIT = Math.max(1, Number(process.env.RAG_DAILY_INGEST_LIMIT) || 5);

/** Admin users with unlimited access (GitHub login) */
const ADMIN_USERS = new Set(
  (process.env.ADMIN_GITHUB_USERS ?? '')
    .split(',')
    .map((u) => u.trim().toLowerCase())
    .filter((u) => u.length > 0),
);

let redis: Redis | null = null;

/** Reset cached Redis client (for testing only). */
export function _resetRedis(): void {
  redis = null;
}

const GITHUB_SESSION_COOKIE = 'gh_app_session';
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;
/**
 * A refresh writes only this cookie, named after its own session. The session cookie is written at
 * sign-in, sign-out and by the quick session check, so a slow response cannot replace a newer sign-in.
 */
export const RENEWAL_COOKIE_PREFIX = 'gh_app_tokens_';

/** `ended`: GitHub will not renew the session. `reported`: the session check has told the app. */
type SessionRenewal = { sid: string } & (RefreshedTokens | { ended: true; reported?: true });

const sessionKey = (payload: GitHubSessionPayload) => payload.sessionId ?? `${payload.userId}-${payload.issuedAt}`;

interface GitHubSessionPayload {
  sessionId?: string;
  token: string;
  refreshToken?: string;
  tokenExpiresAt?: number;
  refreshTokenExpiresAt?: number;
  login: string;
  userId: number;
  avatarUrl: string;
  issuedAt: number;
}

function getRedis(): Redis {
  if (!redis) {
    redis = new Redis({
      url: process.env.UPSTASH_REDIS_REST_URL!,
      token: process.env.UPSTASH_REDIS_REST_TOKEN!,
    });
  }
  return redis;
}

export interface AuthResult {
  authenticated: boolean;
  login?: string;
  isAdmin?: boolean;
  error?: string;
  /** Set when there is a session whose token could not be renewed. */
  unusable?: UnusableToken;
}

export interface SessionUser {
  login: string;
  id: number;
  avatar_url: string;
}

export interface AuthenticatedRequestResult extends AuthResult {
  token?: string;
}

function extractBearerToken(headerValue: string | undefined): string | undefined {
  const token = (headerValue ?? '').replace(/^Bearer\s+/i, '').trim();
  return token || undefined;
}

function parseSignInCookie(req: VercelRequest): GitHubSessionPayload | null {
  const cookies = parseCookieHeader(req.headers.cookie);
  const payload = verifySignedPayload<GitHubSessionPayload>(cookies[GITHUB_SESSION_COOKIE]);
  if (!payload) return null;
  if (!payload.token || !payload.login || !payload.userId || !payload.avatarUrl) return null;
  if (!Number.isFinite(payload.issuedAt) || payload.issuedAt <= 0) return null;
  return payload;
}

function readRenewal(req: VercelRequest, session: GitHubSessionPayload): SessionRenewal | null {
  const cookies = parseCookieHeader(req.headers.cookie);
  const renewal = verifySignedPayload<SessionRenewal>(cookies[RENEWAL_COOKIE_PREFIX + sessionKey(session)]);
  return renewal?.sid === sessionKey(session) ? renewal : null;
}

/** No later request can get a token for this session. */
function cannotBeRenewed(payload: GitHubSessionPayload): boolean {
  const now = Date.now();
  if (payload.refreshTokenExpiresAt && now > payload.refreshTokenExpiresAt) return true;
  return !payload.refreshToken && !!payload.tokenExpiresAt && now > payload.tokenExpiresAt;
}

function applyRenewal(signedIn: GitHubSessionPayload, renewal: RefreshedTokens): GitHubSessionPayload {
  return {
    ...signedIn,
    token: renewal.token,
    refreshToken: renewal.refreshToken ?? signedIn.refreshToken,
    tokenExpiresAt: renewal.tokenExpiresAt ?? signedIn.tokenExpiresAt,
    refreshTokenExpiresAt: renewal.refreshTokenExpiresAt ?? signedIn.refreshTokenExpiresAt,
  };
}

/** The sign-in of a session GitHub will not renew, until the session check has reported it. */
function parseUnreportedEndedSession(req: VercelRequest): GitHubSessionPayload | null {
  const signedIn = parseSignInCookie(req);
  if (!signedIn) return null;
  const renewal = readRenewal(req, signedIn);
  if (renewal && 'ended' in renewal) return renewal.reported ? null : signedIn;
  return cannotBeRenewed(renewal ? applyRenewal(signedIn, renewal) : signedIn) ? signedIn : null;
}

/** The session with the tokens of its latest refresh. */
function parseSessionCookie(req: VercelRequest): GitHubSessionPayload | null {
  const signedIn = parseSignInCookie(req);
  if (!signedIn) return null;
  const renewal = readRenewal(req, signedIn);
  if (renewal && 'ended' in renewal) return null;
  const payload = renewal ? applyRenewal(signedIn, renewal) : signedIn;
  return cannotBeRenewed(payload) ? null : payload;
}

/** Check whether a specific session or all sessions for a user have been revoked. */
async function isSessionRevoked(payload: GitHubSessionPayload): Promise<boolean> {
  try {
    const r = getRedis();

    // Check individual session revocation
    if (payload.sessionId) {
      const revoked = await r.get<string>(`auth:revoked:sid:${payload.sessionId}`);
      if (revoked) return true;
    }

    // Check bulk revocation (all sessions issued before a timestamp)
    const revokedBefore = await r.get<number>(`auth:revoked:user:${payload.login.toLowerCase()}`);
    if (revokedBefore && payload.issuedAt < revokedBefore) return true;

    return false;
  } catch {
    // Fail-open to avoid auth outage when Redis is temporarily unavailable.
    return false;
  }
}

/** Revoke a single session by its sessionId. */
export async function revokeSession(sessionId: string): Promise<void> {
  const r = getRedis();
  await r.set(`auth:revoked:sid:${sessionId}`, '1', { ex: SESSION_MAX_AGE_SECONDS });
}

/** Revoke all existing sessions for a user. New sessions created after this call remain valid. */
export async function revokeAllSessions(login: string): Promise<void> {
  const r = getRedis();
  await r.set(`auth:revoked:user:${login.toLowerCase()}`, Date.now(), { ex: SESSION_MAX_AGE_SECONDS });
}

function appendSetCookie(res: VercelResponse, cookie: string): void {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', cookie);
    return;
  }

  if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, cookie]);
    return;
  }

  res.setHeader('Set-Cookie', [String(existing), cookie]);
}

function setSessionCookie(res: VercelResponse, payload: GitHubSessionPayload): void {
  const signed = createSignedPayload(payload as unknown as Record<string, unknown>);
  appendSetCookie(res, buildSetCookie(GITHUB_SESSION_COOKIE, signed, SESSION_MAX_AGE_SECONDS));
}

function setRenewalCookie(res: VercelResponse, renewal: SessionRenewal): void {
  const signed = createSignedPayload({ ...renewal });
  appendSetCookie(res, buildSetCookie(RENEWAL_COOKIE_PREFIX + renewal.sid, signed, SESSION_MAX_AGE_SECONDS));
}

export async function clearGitHubSession(req: VercelRequest, res: VercelResponse): Promise<void> {
  const payload = parseSignInCookie(req);
  if (payload) appendSetCookie(res, buildClearCookie(RENEWAL_COOKIE_PREFIX + sessionKey(payload)));
  if (payload?.sessionId) {
    try {
      await revokeSession(payload.sessionId);
    } catch {
      // Keep logout resilient even when Redis is unavailable.
    }
  }
  logAuthEvent(req, 'logout', { login: payload?.login, sessionId: payload?.sessionId });
  appendSetCookie(res, buildClearCookie(GITHUB_SESSION_COOKIE));
}

export function getSessionUser(req: VercelRequest): SessionUser | null {
  const payload = parseSessionCookie(req);
  if (!payload) return null;
  return {
    login: payload.login,
    id: payload.userId,
    avatar_url: payload.avatarUrl,
  };
}

/** Like `getSessionUser`, but a signed-out or revoked session does not count. */
export async function getActiveSessionUser(req: VercelRequest, res: VercelResponse): Promise<SessionUser | null> {
  const ended = parseUnreportedEndedSession(req);
  // The app now shows signed out, so from here on this browser is an ordinary visitor.
  if (ended) setRenewalCookie(res, { sid: sessionKey(ended), ended: true, reported: true });
  const payload = parseSessionCookie(req);
  if (!payload || (await isSessionRevoked(payload))) return null;
  // Keeps a session that is in use from expiring: refreshes do not extend the session cookie.
  if (readRenewal(req, payload)) setSessionCookie(res, payload);
  return getSessionUser(req);
}

interface OAuthTokenExchangeResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  refresh_token_expires_in?: number;
}

export async function establishGitHubSession(
  res: VercelResponse,
  tokenResponse: OAuthTokenExchangeResponse,
  user: { login: string; id: number; avatar_url: string },
): Promise<void> {
  if (!tokenResponse.access_token) {
    throw new Error('Missing access token in OAuth token response.');
  }

  const now = Date.now();
  const expiresIn = parsePositiveSeconds(tokenResponse.expires_in);
  const refreshExpiresIn = parsePositiveSeconds(tokenResponse.refresh_token_expires_in);
  const sessionId = randomUrlSafeString(16);
  const payload: GitHubSessionPayload = {
    sessionId,
    token: tokenResponse.access_token,
    refreshToken: tokenResponse.refresh_token,
    tokenExpiresAt: expiresIn ? now + expiresIn * 1000 : undefined,
    refreshTokenExpiresAt: refreshExpiresIn ? now + refreshExpiresIn * 1000 : undefined,
    login: user.login,
    userId: user.id,
    avatarUrl: user.avatar_url,
    issuedAt: now,
  };

  setSessionCookie(res, payload);
}

function shouldAttemptRefresh(payload: GitHubSessionPayload): boolean {
  if (!payload.refreshToken) return false;
  if (!payload.tokenExpiresAt) return false;
  return Date.now() >= payload.tokenExpiresAt - 60_000;
}

/** No `token` and no `unusable`: the request has no session and is anonymous. */
export async function resolveGitHubToken(
  req: VercelRequest,
  res: VercelResponse,
): Promise<{ token?: string; unusable?: UnusableToken }> {
  const bearerToken = extractBearerToken(req.headers.authorization);
  if (bearerToken) return { token: bearerToken };

  const session = parseSessionCookie(req);
  if (!session) {
    // The app still says signed in, so this must not pass as a visitor's request.
    const ended = parseUnreportedEndedSession(req);
    return ended && !(await isSessionRevoked(ended)) ? { unusable: 'rejected' } : {};
  }

  if (await isSessionRevoked(session)) {
    // No cookie is cleared: this response may arrive after a newer sign-in.
    logAuthEvent(req, 'session_revoked', { login: session.login, sessionId: session.sessionId });
    return {};
  }

  if (!shouldAttemptRefresh(session)) {
    return { token: session.token };
  }

  const outcome = await refreshOnce(getRedis(), session.refreshToken!);

  // A sign-out or revocation that happened during the refresh wins: write no cookie and hand out no token.
  if (await isSessionRevoked(session)) return {};

  if (outcome.kind !== 'ok') {
    logAuthEvent(req, 'token_refresh_failed', {
      login: session.login,
      sessionId: session.sessionId,
      detail: outcome.kind,
    });
    if (!session.tokenExpiresAt || Date.now() <= session.tokenExpiresAt) return { token: session.token };
    // The ID is not revoked: that would also end a session that another request renewed.
    if (outcome.kind === 'rejected') setRenewalCookie(res, { sid: sessionKey(session), ended: true });
    return { unusable: outcome.kind };
  }

  logAuthEvent(req, 'token_refresh', { login: session.login, sessionId: session.sessionId });
  // `issuedAt` is not renewed, so "revoke all sessions" still covers this session.
  setRenewalCookie(res, { sid: sessionKey(session), ...outcome.tokens });
  return { token: outcome.tokens.token };
}

/** Cache TTL for verified tokens (seconds). */
const TOKEN_VERIFY_CACHE_TTL = 300; // 5 minutes

function tokenCacheKey(token: string): string {
  const hash = createHash('sha256').update(token).digest('hex');
  return `auth:token:${hash}`;
}

/** Verify a GitHub token and return the user login. Results are cached in Redis for 5 minutes. */
export async function verifyGitHubToken(token: string | undefined): Promise<AuthResult> {
  if (!token) {
    return { authenticated: false, error: 'Authentication required. Please sign in with GitHub.' };
  }

  const cacheKey = tokenCacheKey(token);
  const r = getRedis();

  // Check cache first
  let cached: string | null = null;
  try {
    cached = await r.get<string>(cacheKey);
  } catch {
    // Cache failures should not block auth; continue with GitHub verification.
  }
  if (cached) {
    const isAdmin = ADMIN_USERS.has(cached.toLowerCase());
    return { authenticated: true, login: cached, isAdmin };
  }

  try {
    const res = await fetch('https://api.github.com/user', {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
      },
    });

    if (!res.ok) {
      return { authenticated: false, error: 'Invalid or expired GitHub token. Please sign in again.' };
    }

    const user = (await res.json()) as { login: string };
    const login = user.login;
    const isAdmin = ADMIN_USERS.has(login.toLowerCase());

    // Cache successful verification
    try {
      await r.set(cacheKey, login, { ex: TOKEN_VERIFY_CACHE_TTL });
    } catch {
      // Cache write failures are non-fatal.
    }

    return { authenticated: true, login, isAdmin };
  } catch {
    return { authenticated: false, error: 'Failed to verify authentication.' };
  }
}

export async function authenticateRequest(req: VercelRequest, res: VercelResponse): Promise<AuthenticatedRequestResult> {
  // IP-based rate limit runs before any auth work to prevent brute-force
  const ipLimit = await checkIpRateLimit(req);
  if (!ipLimit.allowed) {
    logAuthEvent(req, 'ip_rate_limited');
    return { authenticated: false, error: ipLimit.error };
  }

  const { token, unusable } = await resolveGitHubToken(req, res);
  if (unusable) return { authenticated: false, unusable };
  const auth = await verifyGitHubToken(token);
  if (!auth.authenticated) {
    logAuthEvent(req, 'auth_failed', { detail: auth.error });
    return auth;
  }

  return {
    ...auth,
    token,
  };
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  limit: number;
  error?: string;
}

/** Per-IP request limit per 15-minute window (pre-auth, prevents brute-force). */
const IP_RATE_LIMIT = Math.max(1, Number(process.env.IP_RATE_LIMIT) || 100);
const IP_RATE_WINDOW_SECONDS = 900; // 15 minutes

function getClientIp(req: VercelRequest): string {
  const forwarded = req.headers['x-forwarded-for'];
  const first = Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(',')[0]?.trim();
  const remoteAddress = req.socket?.remoteAddress?.trim();
  return first || remoteAddress || '0.0.0.0';
}

/** IP-based rate limiting applied before authentication to prevent brute-force. */
export async function checkIpRateLimit(req: VercelRequest): Promise<RateLimitResult> {
  try {
    const ip = getClientIp(req);
    const r = getRedis();
    const key = `auth:ip:${ip}`;

    const next = await r.incr(key);
    if (next === 1) {
      await r.expire(key, IP_RATE_WINDOW_SECONDS);
    }

    if (next > IP_RATE_LIMIT) {
      return {
        allowed: false,
        remaining: 0,
        limit: IP_RATE_LIMIT,
        error: 'Too many requests. Please try again later.',
      };
    }

    return {
      allowed: true,
      remaining: IP_RATE_LIMIT - next,
      limit: IP_RATE_LIMIT,
    };
  } catch {
    // Fail-open to avoid turning Redis outages into global auth failures.
    return {
      allowed: true,
      remaining: IP_RATE_LIMIT,
      limit: IP_RATE_LIMIT,
    };
  }
}

/** Check and increment the daily usage counter for a user */
export async function checkRateLimit(login: string): Promise<RateLimitResult> {
  // Admin users are unlimited
  if (ADMIN_USERS.has(login.toLowerCase())) {
    return { allowed: true, remaining: Infinity, limit: Infinity };
  }

  const r = getRedis();
  const normalizedLogin = login.toLowerCase();
  const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
  const key = `rag:usage:${normalizedLogin}:${today}`;

  // INCR-first flow avoids race conditions from separate GET + INCR reads.
  const next = await r.incr(key);
  if (next === 1) {
    await r.expire(key, 60 * 60 * 48);
  }

  if (next > DAILY_LIMIT) {
    return {
      allowed: false,
      remaining: 0,
      limit: DAILY_LIMIT,
      error: `Daily limit reached (${DAILY_LIMIT} questions/day). Try again tomorrow.`,
    };
  }

  return {
    allowed: true,
    remaining: DAILY_LIMIT - next,
    limit: DAILY_LIMIT,
  };
}

/** Check and increment the daily ingest counter for a user */
export async function checkIngestRateLimit(login: string): Promise<RateLimitResult> {
  if (ADMIN_USERS.has(login.toLowerCase())) {
    return { allowed: true, remaining: Infinity, limit: Infinity };
  }

  const r = getRedis();
  const normalizedLogin = login.toLowerCase();
  const today = new Date().toISOString().slice(0, 10);
  const key = `rag:ingest:${normalizedLogin}:${today}`;

  // INCR-first flow avoids race conditions from separate GET + INCR reads.
  const next = await r.incr(key);
  if (next === 1) {
    await r.expire(key, 60 * 60 * 48);
  }

  if (next > DAILY_INGEST_LIMIT) {
    return {
      allowed: false,
      remaining: 0,
      limit: DAILY_INGEST_LIMIT,
      error: `Daily index limit reached (${DAILY_INGEST_LIMIT}/day). Try again tomorrow.`,
    };
  }

  return {
    allowed: true,
    remaining: DAILY_INGEST_LIMIT - next,
    limit: DAILY_INGEST_LIMIT,
  };
}
