import type { ScoredChunk, ChunkType, QueryCategory } from '../types.js';
import { vectorSearch } from './vector.js';
import { keywordSearch } from './keyword.js';
import { rerank } from './rerank.js';
import { askedSources } from './source-intent.js';

/**
 * Hybrid retrieval: combine vector + keyword results using
 * Reciprocal Rank Fusion (RRF), then rerank.
 */
export async function hybridSearch(
  query: string,
  repo: string,
  topK: number = 8,
  typeFilter?: ChunkType[],
  queryCategory?: QueryCategory,
): Promise<ScoredChunk[]> {
  const backendTopK = Math.max(20, topK * 2);

  // Run both searches in parallel
  const [vectorResults, keywordResults] = await Promise.all([
    vectorSearch(query, repo, backendTopK, typeFilter, queryCategory),
    keywordSearch(query, repo, backendTopK, typeFilter, queryCategory),
  ]);

  // Reciprocal Rank Fusion
  const K = 60; // RRF constant
  const fusedScores = new Map<string, { chunk: ScoredChunk['chunk']; score: number }>();

  const addResults = (results: ScoredChunk[], weight: number) => {
    results.forEach((sc, rank) => {
      const rrfScore = weight / (K + rank + 1);
      const existing = fusedScores.get(sc.chunk.id);
      if (existing) {
        existing.score += rrfScore;
      } else {
        fusedScores.set(sc.chunk.id, { chunk: sc.chunk, score: rrfScore });
      }
    });
  };

  addResults(vectorResults, 1.0);
  addResults(keywordResults, 1.0);

  // Sort by fused score
  const merged: ScoredChunk[] = Array.from(fusedScores.values())
    .sort((a, b) => b.score - a.score)
    .map(({ chunk, score }) => ({ chunk, score }));

  // Take more than needed for reranking; rerank picks code summaries and asked sources
  // on its own terms, so none of them is cut here.
  const reserved: ChunkType[] = ['code_summary', ...askedSources(query, queryCategory).types];
  const candidates = merged.filter(
    (sc, i) => i < topK * 2 || reserved.includes(sc.chunk.metadata.type),
  );

  // Rerank
  return rerank(candidates, query, topK, queryCategory);
}
