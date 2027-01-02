import type { ScoredChunk, ChunkType, QueryCategory } from '../types.js';
import { embedText } from '../embeddings/index.js';
import { normalizeRepo, queryVectors } from '../storage/index.js';

/** Perform vector similarity search */
export async function vectorSearch(
  query: string,
  repo: string,
  topK: number = 20,
  typeFilter?: ChunkType[],
  queryCategory?: QueryCategory,
): Promise<ScoredChunk[]> {
  const embedding = await embedText(query);
  const normalizedRepo = normalizeRepo(repo);

  const search = (types?: ChunkType[]) => {
    let filter = `repo = '${normalizedRepo}'`;
    if (types && types.length > 0) {
      filter += ` AND type IN (${types.map((t) => `'${t}'`).join(', ')})`;
    } else if (queryCategory && queryCategory !== 'code') {
      filter += ` AND type != 'code_summary'`;
    }
    return queryVectors(embedding, topK, filter);
  };

  // Code summaries are short and lose to long PR text, so they get their own candidates.
  const others = typeFilter?.filter((t) => t !== 'code_summary') ?? [];
  if (others.length > 0 && typeFilter?.includes('code_summary')) {
    const results = await Promise.all([search(others), search(['code_summary'])]);
    return results.flat().sort((a, b) => b.score - a.score);
  }

  return search(typeFilter);
}
