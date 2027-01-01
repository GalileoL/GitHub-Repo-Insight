import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuthStore } from '../store/auth';
import { claimPrivateData } from '../utils/private-storage';

export default function AuthCallback() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const setUser = useAuthStore((s) => s.setUser);
  const [asyncError, setAsyncError] = useState<string | null>(null);
  const code = searchParams.get('code');
  const state = searchParams.get('state');
  const immediateError = !code || !state ? 'Missing authorization code or state' : null;

  useEffect(() => {
    if (!code || !state) {
      return;
    }

    async function exchangeToken(code: string, state: string) {
      try {
        const tokenRes = await fetch('/api/auth/github', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code, state }),
        });

        const tokenData = await tokenRes.json();
        if (!tokenRes.ok) throw new Error(tokenData.error);

        if (!tokenData.user?.login || !tokenData.user?.avatar_url) {
          throw new Error('Authentication response missing user profile');
        }

        // Another user's data goes before any page can show it.
        claimPrivateData(tokenData.user.login);
        setUser({
          login: tokenData.user.login,
          avatar_url: tokenData.user.avatar_url,
        });

        const returnTo = tokenData.returnTo || sessionStorage.getItem('auth-return-to') || '/';
        sessionStorage.removeItem('auth-return-to');
        navigate(returnTo, { replace: true });
      } catch (err) {
        setAsyncError(err instanceof Error ? err.message : 'Authentication failed');
      }
    }

    exchangeToken(code, state);
  }, [code, navigate, setUser, state]);

  const error = immediateError ?? asyncError;

  if (error) {
    return (
      <div className="mx-auto max-w-3xl px-4 pt-16 sm:px-6">
        <h1 className="text-[28px] leading-9 font-medium text-text-primary">Sign-in did not finish</h1>
        <p className="mt-2 text-[15px] leading-6 text-text-secondary">{error}</p>
        <button onClick={() => navigate('/')} className="btn btn-secondary mt-6">
          Go to the home page
        </button>
      </div>
    );
  }

  return (
    <p className="mx-auto max-w-3xl px-4 pt-16 text-sm text-text-muted sm:px-6" role="status">
      Signing in with GitHub
    </p>
  );
}
