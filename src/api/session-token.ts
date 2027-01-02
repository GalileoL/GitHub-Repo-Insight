/*
 * The server answers with this code when the visitor is signed in but their GitHub token could not
 * be renewed. It is neither a missing repository nor a sign-out, so nothing stored is touched.
 */
const CODE = 'session_token_unavailable';
const RETRY_DELAYS_MS = [1000, 2000, 4000];
/** No new try starts later than this, however long each request takes. */
const RETRY_WINDOW_MS = 15_000;

export const SESSION_TOKEN_MESSAGE = 'GitHub access could not be renewed. Try again in a moment, or sign in again.';

export class SessionTokenError extends Error {
  constructor() {
    super(SESSION_TOKEN_MESSAGE);
    this.name = 'SessionTokenError';
  }
}

/** For React Query: one retry as usual, none for an error that has already been retried. */
export const retryQuery = (failureCount: number, error: Error) =>
  !(error instanceof SessionTokenError) && failureCount < 1;

export const signInAgainUrl = () =>
  `/api/auth/start?returnTo=${encodeURIComponent(window.location.pathname + window.location.search)}`;

function wait(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
  });
}

/** `fetch` that waits out a token renewal. The server turns these requests down before doing any work. */
export async function fetchWithTokenRetry(...[input, init]: Parameters<typeof fetch>): Promise<Response> {
  const deadline = Date.now() + RETRY_WINDOW_MS;
  for (let attempt = 0; ; attempt++) {
    const res = await (init ? fetch(input, init) : fetch(input));
    if (res.status !== 503 && res.status !== 401) return res;
    const body = (await res
      .clone()
      .json()
      .catch(() => null)) as { code?: string; retryable?: boolean } | null;
    if (body?.code !== CODE) return res;
    const delay = RETRY_DELAYS_MS[attempt];
    if (!body.retryable || delay === undefined || Date.now() + delay > deadline) throw new SessionTokenError();
    await wait(delay, init?.signal);
  }
}
