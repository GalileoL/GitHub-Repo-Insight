import { SESSION_TOKEN_MESSAGE, signInAgainUrl } from '../../api/session-token';

/** Shown under an error message when signing in again is the way out of it. */
export function SignInAgain({ message }: { message: string }) {
  if (message !== SESSION_TOKEN_MESSAGE) return null;
  return (
    <a href={signInAgainUrl()} className="btn btn-secondary mt-2">
      Sign in again
    </a>
  );
}
