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
