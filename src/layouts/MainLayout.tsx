import { Outlet, useLocation } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { Navbar } from '../components/common/Navbar';
import { useAuthStore } from '../store/auth';
import { claimPrivateData, leaveSession, listenForSignOut, mayHoldPrivateData, sessionMark } from '../utils/private-storage';

const SESSION_TIMEOUT_MS = 10_000;

type User = { login: string; avatar_url: string };

/** The signed-in user, `null` when there is no session, `undefined` when the server did not say. */
async function fetchSessionUser(): Promise<User | null | undefined> {
  try {
    const res = await fetch('/api/auth/session', { signal: AbortSignal.timeout(SESSION_TIMEOUT_MS) });
    if (!res.ok) return undefined;
    const data = (await res.json()) as { authenticated?: unknown; user?: User | null };
    if (data.authenticated === false) return null;
    return data.authenticated === true && data.user?.login ? data.user : undefined;
  } catch {
    return undefined;
  }
}

export default function MainLayout() {
  const setUser = useAuthStore((s) => s.setUser);
  const { pathname } = useLocation();
  // Pages read stored data as soon as they mount, so they wait when it may be someone's private data.
  // The sign-in callback also waits, so that a late "no session" answer cannot undo the sign-in.
  const [checking, setChecking] = useState(() => pathname === '/auth/callback' || mayHoldPrivateData());

  // Mounted pages are only hidden while a returning tab is checked, so running answers survive.
  const [rechecking, setRechecking] = useState(false);

  useEffect(() => listenForSignOut(), []);

  useEffect(() => {
    let mounted = true;

    // An unknown answer (offline, server error) changes nothing: it does not prove the session ended.
    const syncSession = async (pagesMounted: boolean) => {
      let mark: string;
      let user: User | null | undefined;
      do {
        mark = sessionMark();
        user = await fetchSessionUser();
        if (!mounted) return;
        // Another tab signed in or out meanwhile, so the answer may describe the old session.
      } while (mark !== sessionMark());
      if (user !== undefined) {
        const removed = claimPrivateData(user?.login ?? null);
        // Mounted pages still show the old data, so they are dropped like at sign-out.
        if (removed && pagesMounted) {
          leaveSession();
          return;
        }
        setUser(user);
      }
      setChecking(false);
      setRechecking(false);
    };

    // A session can end while the tab sits in the background.
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || !mayHoldPrivateData()) return;
      setRechecking(true);
      void syncSession(true);
    };

    void syncSession(false);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      mounted = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [setUser]);

  return (
    <div className="min-h-screen bg-bg-primary">
      <Navbar />
      <main className={rechecking ? 'invisible' : undefined}>
        {checking ? <div className="min-h-[60vh]" role="status" aria-label="Loading" /> : <Outlet />}
      </main>
    </div>
  );
}
