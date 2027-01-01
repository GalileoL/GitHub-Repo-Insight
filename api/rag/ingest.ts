import { randomUUID } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { fetchRepoData, fetchRepoSourceFiles } from '../../lib/rag/github/fetchers.js';
import { chunkRepoData, getUnverifiedChunkIds } from '../../lib/rag/chunking/index.js';
import { embedTexts } from '../../lib/rag/embeddings/index.js';
import { prewarmEmbeddings } from '../../lib/rag/llm/index.js';
import {
  upsertChunks,
  deleteStaleRepoChunks,
  countRepoChunks,
  setRepoChunkCount,
  acquireIngestLock,
  renewIngestLock,
  releaseIngestLock,
} from '../../lib/rag/storage/index.js';
import { authenticateRequest, checkIngestRateLimit } from '../../lib/rag/auth/index.js';
import { checkRepoAccess } from '../../lib/rag/auth/repo-access.js';
import {
  incrementAlertStreak,
  resetAlertStreak,
  checkAndFireStreakAlert,
} from '../../lib/admin/alert-manager.js';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // --- Auth (require login) ---
  const auth = await authenticateRequest(req, res);
  if (!auth.authenticated) {
    return res.status(401).json({ error: auth.error });
  }

  if (!auth.token) {
    return res.status(401).json({ error: 'Missing GitHub access token in authenticated session.' });
  }

  const { repo: rawRepo } = req.body ?? {};
  // Use the authenticated user's token for GitHub data fetching
  const githubToken = auth.token;

  if (!rawRepo || typeof rawRepo !== 'string') {
    return res.status(400).json({ error: 'Missing repo in request body' });
  }

  if (!/^[\w.-]+\/[\w.-]+$/.test(rawRepo)) {
    return res.status(400).json({ error: 'Invalid repo format. Use owner/name.' });
  }

  const access = await checkRepoAccess(rawRepo, githubToken);
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.error });
  }
  const { repo, indexKey } = access;

  // --- One ingest per repo at a time, checked before spending the caller's quota ---
  const lockToken = randomUUID();
  if (!(await acquireIngestLock(indexKey, lockToken))) {
    return res.status(409).json({ error: 'This repository is already being indexed. Please try again in a few minutes.' });
  }

  let result: IngestResult;
  try {
    result = await ingestRepo(res, { repo, indexKey, login: auth.login!, githubToken, lockToken });
  } finally {
    try {
      await releaseIngestLock(indexKey, lockToken);
    } catch { /* the lock expires by itself */ }
  }

  // Sent last: the platform may suspend the function once the response has ended.
  return res.status(result.status).json(result.body);
}

interface IngestResult {
  status: number;
  body: Record<string, unknown>;
}

async function ingestRepo(
  res: VercelResponse,
  { repo, indexKey, login, githubToken, lockToken }: {
    repo: string;
    indexKey: string;
    login: string;
    githubToken: string;
    lockToken: string;
  },
): Promise<IngestResult> {
  // --- Rate limit for indexing ---
  const rateLimit = await checkIngestRateLimit(login);
  if (Number.isFinite(rateLimit.limit)) {
    res.setHeader('X-RateLimit-Limit', String(rateLimit.limit));
  }
  if (Number.isFinite(rateLimit.remaining)) {
    res.setHeader('X-RateLimit-Remaining', String(rateLimit.remaining));
  }
  if (!rateLimit.allowed) {
    return { status: 429, body: { error: rateLimit.error } };
  }

  try {
    // 1. Fetch raw data from GitHub (community data + source files in parallel)
    const rawData = await fetchRepoData(repo, githubToken);
    let sourceResult: Awaited<ReturnType<typeof fetchRepoSourceFiles>> | null = null;
    let codeSummaryFailed = false;
    let codeSummaryFailureReason: string | undefined;
    try {
      sourceResult = await fetchRepoSourceFiles(repo, githubToken, rawData);
    } catch (sourceErr) {
      codeSummaryFailed = true;
      codeSummaryFailureReason = sourceErr instanceof Error ? sourceErr.message : 'unknown';
      console.warn(JSON.stringify({
        type: 'ingest_code_summary_fetch_failed',
        repo,
        reason: codeSummaryFailureReason,
      }));
    }

    if (codeSummaryFailed) {
      try {
        await incrementAlertStreak('ingest_failure_streak', repo);
        await checkAndFireStreakAlert('ingest_failure_streak', repo, 3, { repo });
      } catch { /* best-effort */ }

      return {
        status: 503,
        body: {
          status: 'error',
          chunksIndexed: 0,
          codeSummaryCount: 0,
          codeSummaryFailed: true,
          codeSummaryFailureReason,
          error: 'Failed to fetch source files for code summary indexing',
          message: 'Failed to fetch source files for code summary indexing',
        },
      };
    }

    // Merge source files into raw data for unified chunking
    if (sourceResult) {
      rawData.sourceFiles = sourceResult.files;
      rawData.headSha = sourceResult.headSha;
      rawData.failedSourcePaths = sourceResult.failedPaths;
    }

    // 2. Chunk the data
    // Chunkers prefix IDs with the repo name; storage looks chunks up by index key.
    const toIndexId = (id: string) => `${indexKey}${id.slice(repo.length)}`;
    const chunks = chunkRepoData(repo, rawData).map((chunk) => ({
      ...chunk,
      id: toIndexId(chunk.id),
      metadata: { ...chunk.metadata, repo: indexKey },
    }));

    // 3. Generate embeddings
    const embeddings = await embedTexts(chunks.map((c) => c.content));

    // Record the current count first: if a first-time index fails halfway, counting the
    // stored chunks later would report the partial result as a finished index.
    await countRepoChunks(indexKey);
    if (!(await renewIngestLock(indexKey, lockToken))) {
      return { status: 409, body: { error: 'Another indexing run took over this repository. Please try again in a few minutes.' } };
    }

    // The fetches above address the repo by name. If it was renamed, replaced or
    // changed visibility meanwhile, this content must not be stored under the old key.
    const current = await checkRepoAccess(repo, githubToken);
    if (!current.allowed) {
      return { status: current.status, body: { error: current.error } };
    }
    if (current.indexKey !== indexKey || current.repo !== repo) {
      return { status: 409, body: { error: 'The repository changed while it was being indexed. Please try again.' } };
    }

    const unverifiedIds = getUnverifiedChunkIds(repo, rawData).map(toIndexId);

    if (chunks.length === 0) {
      const kept = await deleteStaleRepoChunks(indexKey, new Set(unverifiedIds));
      await setRepoChunkCount(indexKey, kept.length);
      return {
        status: 200,
        body: {
          status: 'ok',
          chunksIndexed: 0,
          codeSummaryCount: 0,
          codeSummaryFailed,
          codeSummaryFailureReason,
          message: 'No data to index',
        },
      };
    }

    // 4. Upsert new chunks over the old ones. Until this succeeds nothing is removed, so
    // a failure leaves every old chunk in place or replaced by its newer version.
    await upsertChunks(chunks, embeddings);
    await setRepoChunkCount(indexKey, chunks.length);

    // 5. Remove chunks this run did not produce. The new index is already complete, so a
    // failure here is not fatal: the next run lists and removes the leftovers.
    let staleCleanupFailed = false;
    try {
      if (!(await renewIngestLock(indexKey, lockToken))) throw new Error('ingest lock lost');
      const ids = new Set(chunks.map((chunk) => chunk.id));
      const kept = await deleteStaleRepoChunks(indexKey, new Set([...ids, ...unverifiedIds]));
      await setRepoChunkCount(indexKey, new Set([...ids, ...kept]).size);
    } catch (cleanupErr) {
      staleCleanupFailed = true;
      console.warn(JSON.stringify({
        type: 'ingest_stale_cleanup_failed',
        repo,
        reason: cleanupErr instanceof Error ? cleanupErr.message : 'unknown',
      }));
    }

    // Kick off a best-effort embedding pre-warm to reduce first-query latency
    void prewarmEmbeddings();

    try {
      await resetAlertStreak('ingest_failure_streak', repo);
    } catch { /* best-effort */ }

    return {
      status: 200,
      body: {
        status: 'ok',
        chunksIndexed: chunks.length,
        codeSummaryCount: chunks.filter((chunk) => chunk.metadata.type === 'code_summary').length,
        codeSummaryFailed,
        codeSummaryFailureReason,
        sourceFilesFailed: rawData.failedSourcePaths?.length ?? 0,
        staleCleanupFailed,
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    try {
      await incrementAlertStreak('ingest_failure_streak', repo);
      await checkAndFireStreakAlert('ingest_failure_streak', repo, 3, { repo });
    } catch { /* best-effort */ }
    return { status: 500, body: { status: 'error', error: message, chunksIndexed: 0, message } };
  }
}
