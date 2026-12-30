export const ASK_HISTORY_PREFIX = 'ask-history:';
export const ASK_CACHE_PREFIX = 'ask-cache:';

/** Written by earlier versions without the user's login. No longer read. */
const LEGACY_PREFIXES = ['rag-history:', 'rag-cache:'];

/** localStorage entries that can contain data from repos only the signed-in user can read. */
const PRIVATE_PREFIXES = [
  ...LEGACY_PREFIXES,
  ASK_HISTORY_PREFIX,
  ASK_CACHE_PREFIX,
  'github-api-cache:',
  'issues-cache:',
  'repo-history',
];

export function removeStoredByPrefix(prefixes: string[]): void {
  try {
    Object.keys(localStorage)
      .filter((key) => prefixes.some((prefix) => key.startsWith(prefix)))
      .forEach((key) => localStorage.removeItem(key));
  } catch {
    // localStorage may be unavailable
  }
}

export const removeLegacyAskStorage = () => removeStoredByPrefix(LEGACY_PREFIXES);

export const clearPrivateStorage = () => removeStoredByPrefix(PRIVATE_PREFIXES);

const SIGNED_OUT_KEY = 'signed-out-at';

/**
 * Leave the signed-in session in this tab. A full page load drops in-memory answers,
 * query data and running requests. Those requests can still write to localStorage
 * until the page is gone, so it is cleared again at that point.
 */
function leaveSession(): void {
  clearPrivateStorage();
  window.addEventListener('pagehide', clearPrivateStorage);
  window.location.replace('/');
}

/** Clear private browser data in every open tab after the session cookie is gone. */
export function endSession(): void {
  try {
    localStorage.setItem(SIGNED_OUT_KEY, String(Date.now()));
  } catch {
    // localStorage may be unavailable
  }
  leaveSession();
}

/** Follow a sign-out that happens in another tab, or while this page was in the back/forward cache. */
export function listenForSignOut(): () => void {
  const readSignOut = () => {
    try {
      return localStorage.getItem(SIGNED_OUT_KEY);
    } catch {
      return null;
    }
  };
  const signOutAtLoad = readSignOut();

  const onStorage = (event: StorageEvent) => {
    if (event.key === SIGNED_OUT_KEY && event.newValue) leaveSession();
  };
  // The back button can restore a page, with its old state, that was asleep during a sign-out.
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted && readSignOut() !== signOutAtLoad) leaveSession();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener('pageshow', onPageShow);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('pageshow', onPageShow);
  };
}
