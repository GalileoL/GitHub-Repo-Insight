import type { VercelResponse } from '@vercel/node';

/*
 * A session exists, but its access token expired and could not be renewed. Answering as if the
 * visitor were anonymous would make private repositories look missing.
 */

/** `unavailable` may pass on a later try; `rejected` means GitHub will not renew this session. */
export type UnusableToken = 'unavailable' | 'rejected';

export const TOKEN_UNAVAILABLE_CODE = 'session_token_unavailable';
const MESSAGE = 'GitHub access could not be renewed. Try again in a moment, or sign in again.';

export function sendTokenUnavailable(res: VercelResponse, reason: UnusableToken) {
  const retryable = reason === 'unavailable';
  res.setHeader('Cache-Control', 'private, no-store');
  // GitHub clients read `message`, the Ask client reads `error`.
  return res
    .status(retryable ? 503 : 401)
    .json({ error: MESSAGE, message: MESSAGE, code: TOKEN_UNAVAILABLE_CODE, retryable });
}

/** The answer for a request that `authenticateRequest` turned down. */
export function sendUnauthenticated(res: VercelResponse, auth: { error?: string; unusable?: UnusableToken }) {
  if (auth.unusable) return sendTokenUnavailable(res, auth.unusable);
  return res.status(401).json({ error: auth.error ?? 'Authentication required. Please sign in with GitHub.' });
}
