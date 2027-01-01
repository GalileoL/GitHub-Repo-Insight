import type { VercelRequest, VercelResponse } from '@vercel/node';
import { authenticateRequest } from '../../lib/rag/auth/index.js';
import { sendUnauthenticated } from '../../lib/rag/auth/token-unavailable.js';
import { checkRepoAccess } from '../../lib/rag/auth/repo-access.js';
import { countRepoChunks } from '../../lib/rag/storage/index.js';

function parseIfNoneMatch(headerValue: string | undefined): Set<string> {
  if (!headerValue) return new Set();
  return new Set(
    headerValue
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean),
  );
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const rawRepo = req.query.repo;
  if (!rawRepo || typeof rawRepo !== 'string') {
    return res.status(400).json({ error: 'Missing repo query parameter (e.g. ?repo=owner/name)' });
  }

  // Validate repo format
  if (!/^[\w.-]+\/[\w.-]+$/.test(rawRepo)) {
    return res.status(400).json({ error: 'Invalid repo format. Use owner/name.' });
  }

  // Responses depend on who is asking, so they must never be shared by a CDN.
  res.setHeader('Cache-Control', 'private, no-store');

  const auth = await authenticateRequest(req, res);
  if (!auth.authenticated || !auth.token) {
    return sendUnauthenticated(res, auth);
  }

  const access = await checkRepoAccess(rawRepo, auth.token);
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.error });
  }
  const { indexKey } = access;

  try {
    const chunkCount = await countRepoChunks(indexKey);
    const etag = `"status-${indexKey}-${chunkCount}"`;
    const ifNoneMatchValues = parseIfNoneMatch(req.headers['if-none-match']);

    res.setHeader('ETag', etag);

    if (ifNoneMatchValues.has('*') || ifNoneMatchValues.has(etag) || ifNoneMatchValues.has(`W/${etag}`)) {
      return res.status(304).end();
    }

    return res.status(200).json({
      indexed: chunkCount > 0,
      chunkCount,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    return res.status(500).json({ error: message });
  }
}
