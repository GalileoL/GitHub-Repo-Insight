import { GITHUB_API } from '../github/client.js';

export type RepoAccessResult =
  | { allowed: true; repo: string; indexKey: string }
  | { allowed: false; status: 401 | 404 | 503; error: string };

/**
 * Confirm the caller's own GitHub token can read a repository.
 *
 * The vector index is shared by all users, so every endpoint that reads from it
 * must call this first. For private repos the token must also be able to read
 * contents: a fine-grained token limited to metadata passes the repo lookup alone. Results are deliberately not
 * cached: a revoked collaborator loses access on the next request. Any
 * inconclusive answer from GitHub denies access.
 *
 * `repo` is GitHub's canonical lowercase name, for GitHub requests and display.
 * `indexKey` identifies the repo in the vector index, chunk-count cache and stream
 * sessions. It combines visibility with the immutable repo ID, so content indexed
 * while a repo was private stays unreachable if it later becomes public or if
 * another repo takes over its name. Names contain a slash and keys do not, so
 * entries from before this scheme, which used the name, are never read.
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

  const get = (path: string) =>
    fetch(`${GITHUB_API}/${path}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
      },
      signal: AbortSignal.timeout(5000),
    });

  try {
    const res = await get(`repos/${repo}`);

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

    if (body.private) {
      // Addressed by ID, so a rename between the two requests cannot swap in another repo.
      const commits = await get(`repositories/${body.id}/commits?per_page=1`);
      // Rate limits also answer 403, sometimes with nothing but the message to tell them apart.
      const rateLimited = commits.status === 403 && /rate limit/i.test(await commits.text());
      if ((commits.status === 403 && !rateLimited) || commits.status === 404) {
        return { allowed: false, status: 404, error: 'Repository not found or you do not have access to its contents.' };
      }
      // GitHub answers 409 for a repo without commits.
      if (!commits.ok && commits.status !== 409) return unavailable;
    }

    return {
      allowed: true,
      repo: body.full_name.toLowerCase(),
      indexKey: `${body.private ? 'private' : 'public'}:${body.id}`,
    };
  } catch {
    return unavailable;
  }
}
