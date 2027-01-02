import type { ScoredChunk } from '../types.js';
import { createCodeMatcher, type CodeTargets } from './code-match.js';

const MAX_CODE_SLOTS = 5;
/** Summaries kept on similarity alone when the question names none by path, symbol or word. */
const UNNAMED_CODE_SLOTS = 2;

/**
 * Lightweight reranker that boosts scores based on:
 * - Recency (newer chunks get a boost)
 * - Content length (prefer substantial chunks over tiny ones)
 * - Query term overlap in title
 *
 * Code summaries are only retrieved for code questions. They are short and undated, so
 * these boosts would bury them; they get reserved slots at the front instead.
 */
export function rerank(
  results: ScoredChunk[],
  query: string,
  topK: number,
): ScoredChunk[] {
  const now = Date.now();
  const queryTerms = query.toLowerCase().split(/\s+/).filter((t) => t.length > 2);

  const scored = results.map((sc) => {
    let boost = 0;

    // Recency boost: chunks from last 30 days get up to +0.15
    if (sc.chunk.metadata.createdAt) {
      const age = now - new Date(sc.chunk.metadata.createdAt).getTime();
      const daysOld = age / (1000 * 60 * 60 * 24);
      if (daysOld < 30) boost += 0.15 * (1 - daysOld / 30);
    }

    // Content length boost: prefer chunks with substantial content
    const len = sc.chunk.content.length;
    if (len > 200) boost += 0.05;
    if (len > 500) boost += 0.05;

    // Title match boost
    const titleLower = sc.chunk.metadata.title.toLowerCase();
    const titleMatches = queryTerms.filter((t) => titleLower.includes(t)).length;
    boost += titleMatches * 0.05;

    return { ...sc, score: sc.score + boost };
  });

  scored.sort((a, b) => b.score - a.score);

  const selected = selectCode(results, query).slice(0, topK);
  const others = scored
    .filter((sc) => sc.chunk.metadata.type !== 'code_summary')
    .slice(0, topK - selected.length);

  // Later stages read the first score as the best one, so reserved slots carry it.
  const topScore = others[0]?.score ?? 0;
  const code = selected.map((sc) => ({ ...sc, score: Math.max(sc.score, topScore) }));

  return [...code, ...others];
}

/** Summaries the question names, best first, plus the most similar of the rest. */
function selectCode(results: ScoredChunk[], query: string): ScoredChunk[] {
  const matcher = createCodeMatcher(query);
  const bySimilarity = results
    .filter((sc) => sc.chunk.metadata.type === 'code_summary')
    .sort((a, b) => b.score - a.score)
    .map((sc) => ({ sc, ...matcher(sc.chunk) }));

  const best = Math.max(0, ...bySimilarity.map(({ score }) => score));
  const named = bySimilarity
    .filter(({ score }) => score > 0 && score >= best * 0.4)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_CODE_SLOTS - 1);
  const nearest = bySimilarity.slice(0, named.length > 0 ? 1 : UNNAMED_CODE_SLOTS);

  return [...new Set([...named, ...nearest])].map(({ sc, targets }) => withAskedSymbolsFirst(sc, targets));
}

/** The code fetch stage cuts its window around the first symbol found in the file. */
function withAskedSymbolsFirst(sc: ScoredChunk, { members, symbols }: CodeTargets): ScoredChunk {
  const known = sc.chunk.metadata.symbolNames ?? [];
  const isKnown = (name: string) => known.some((k) => k.toLowerCase() === name.toLowerCase());
  const asked = [
    ...members.filter((member) => member.split('.').some(isKnown)),
    ...known.filter((name) => symbols.some((s) => s.toLowerCase() === name.toLowerCase())),
  ];
  if (asked.length === 0) return sc;

  const symbolNames = [...new Set([...asked, ...known])];
  return { ...sc, chunk: { ...sc.chunk, metadata: { ...sc.chunk.metadata, symbolNames } } };
}
