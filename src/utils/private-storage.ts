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
/** The login whose session the private data in this browser belongs to. */
const OWNER_KEY = 'private-data-owner';
/** The sign-out this page already knows about. */
let seenSignOut: string | null = null;

function readItem(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Tell every other tab, and pages in the back/forward cache, that a session is gone. */
function announceSignOut(): void {
  seenSignOut = String(Date.now());
  try {
    localStorage.setItem(SIGNED_OUT_KEY, seenSignOut);
  } catch {
    // localStorage may be unavailable
  }
}

/**
 * For data saved before the owner was recorded. Only signed-in users can ask questions,
 * so stored answers prove a sign-in. The current keys name the user; the legacy ones
 * could be anyone's, so they never count as the current user's.
 */
function hasUnownedSignedInData(login: string | null): boolean {
  try {
    return Object.keys(localStorage).some((key) => {
      const prefix = [ASK_HISTORY_PREFIX, ASK_CACHE_PREFIX].find((p) => key.startsWith(p));
      if (prefix) return key.slice(prefix.length).split(':')[0] !== login;
      return LEGACY_PREFIXES.some((p) => key.startsWith(p));
    });
  } catch {
    return false;
  }
}

/** Changes whenever any tab records a sign-in or a sign-out. */
export const sessionMark = () => `${readItem(OWNER_KEY)}|${readItem(SIGNED_OUT_KEY)}`;

/** True when stored data may belong to a session that has to be verified before it is shown. */
export const mayHoldPrivateData = () => readItem(OWNER_KEY) !== null || hasUnownedSignedInData(null);

/**
 * Record who the session belongs to now (`null`: nobody). Private data left by anyone else
 * is removed. Returns true when that happened, so the caller can drop what it holds in memory.
 */
export function claimPrivateData(login: string | null): boolean {
  const owner = readItem(OWNER_KEY);
  const stale = owner === null ? hasUnownedSignedInData(login) : owner !== login;
  if (stale) {
    clearPrivateStorage();
    announceSignOut();
  }
  try {
    if (login === null) localStorage.removeItem(OWNER_KEY);
    else localStorage.setItem(OWNER_KEY, login);
  } catch {
    // localStorage may be unavailable
  }
  return stale;
}

/**
 * Leave the signed-in session in this tab. A full page load drops in-memory answers,
 * query data and running requests. Those requests can still write to localStorage
 * until the page is gone, so it is cleared again at that point.
 */
export function leaveSession(): void {
  clearPrivateStorage();
  window.addEventListener('pagehide', clearPrivateStorage);
  window.location.replace('/');
}

/** Clear private browser data in every open tab after the session cookie is gone. */
export function endSession(): void {
  try {
    localStorage.removeItem(OWNER_KEY);
  } catch {
    // localStorage may be unavailable
  }
  announceSignOut();
  leaveSession();
}

/** Follow a sign-out that happens in another tab, or while this page was in the back/forward cache. */
export function listenForSignOut(): () => void {
  seenSignOut = readItem(SIGNED_OUT_KEY);

  const onStorage = (event: StorageEvent) => {
    if (event.key === SIGNED_OUT_KEY && event.newValue) leaveSession();
  };
  // The back button can restore a page, with its old state, that was asleep during a sign-out.
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted && readItem(SIGNED_OUT_KEY) !== seenSignOut) leaveSession();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener('pageshow', onPageShow);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('pageshow', onPageShow);
  };
}
