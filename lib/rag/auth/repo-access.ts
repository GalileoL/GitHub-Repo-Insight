import { GITHUB_API } from '../github/client.js';

export type RepoAccessResult =
  | { allowed: true; repo: string; indexKey: string }
  | { allowed: false; status: 401 | 404 | 503; error: string };

/**
 * Confirm the caller's own GitHub token can read a repository.
 *
 * The vector index is shared by all users and keyed only by repo name, so every
 * endpoint that reads from it must call this first. Results are deliberately not
 * cached: a revoked collaborator loses access on the next request. Any
 * inconclusive answer from GitHub denies access.
 *
 * `repo` is GitHub's canonical lowercase name, for GitHub requests and display.
 * `indexKey` identifies the repo in the vector index and chunk-count cache. Private
 * repos are keyed by immutable ID, apart from public names: content indexed while a
 * repo was private stays unreachable if it later becomes public, or if another repo
 * takes over its name.
 */
export async function checkRepoAccess(repo: string, token: string): Promise<RepoAccessResult> {
  const unavailable: RepoAccessResult = {
    allowed: false,
    status: 503,
    error: 'Could not verify repository access with GitHub. Please try again.',
  };

  if (repo.split('/').some((part) => part === '.' || part === '..')) {
    return { allowed: false, status: 404, error: 'Repository not found or you do not have access to it.' };
  }

  try {
    const res = await fetch(`${GITHUB_API}/repos/${repo}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
      },
      signal: AbortSignal.timeout(5000),
    });

    if (res.status === 401) {
      return { allowed: false, status: 401, error: 'GitHub session expired. Please sign in again.' };
    }
    if (res.status === 404 || res.status === 451) {
      return { allowed: false, status: 404, error: 'Repository not found or you do not have access to it.' };
    }
    if (!res.ok) return unavailable;

    const body = (await res.json()) as { id?: unknown; full_name?: unknown; private?: unknown };
    if (typeof body.full_name !== 'string' || typeof body.id !== 'number' || typeof body.private !== 'boolean') {
      return unavailable;
    }
    const name = body.full_name.toLowerCase();
    return { allowed: true, repo: name, indexKey: body.private ? `private:${body.id}` : name };
  } catch {
    return unavailable;
  }
}
