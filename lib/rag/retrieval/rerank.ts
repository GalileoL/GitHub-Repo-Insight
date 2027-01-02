import type { QueryCategory, ScoredChunk } from '../types.js';
import { createCodeMatcher, type CodeTargets } from './code-match.js';
import { askedSources, byNewest, type AskedSources } from './source-intent.js';

const MAX_CODE_SLOTS = 5;
/** Summaries kept on similarity alone when the question names none by path, symbol or word. */
const UNNAMED_CODE_SLOTS = 2;
/** Slots for asked releases and issues; when the newest are wanted, some stay for the best matches. */
const ASKED_SLOTS = 4;
const NEWEST_SLOTS = 3;
const MATCHING_SLOTS = 2;

/**
 * Lightweight reranker that boosts scores based on:
 * - Recency (newer chunks get a boost)
 * - Content length (prefer substantial chunks over tiny ones)
 * - Query term overlap in title
 *
 * Code summaries are only retrieved for code questions. They are short and undated, so
 * these boosts would bury them; they get reserved slots at the front instead. So do the
 * releases and issues a question asks for, newest first when it asks for the latest.
 */
export function rerank(
  results: ScoredChunk[],
  query: string,
  topK: number,
  category?: QueryCategory,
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

  const code = selectCode(results, query).slice(0, topK);
  const asked = selectAsked(scored, results, askedSources(query, category));
  const others = scored
    .filter((sc) => sc.chunk.metadata.type !== 'code_summary' && !asked.includes(sc))
    .slice(0, Math.max(0, topK - code.length - asked.length));

  return [...code, ...asked, ...others].slice(0, topK);
}

/**
 * The releases and issues the question asks for. For the latest ones: the newest by date,
 * then the best matches, so a topic in the question ("recent issues about proxies") is
 * not lost to recency. `results` still carries the retrieval order, without boosts.
 */
function selectAsked(scored: ScoredChunk[], results: ScoredChunk[], asked: AskedSources): ScoredChunk[] {
  const { types } = asked;
  return types.flatMap((type) => {
    const ofType = scored.filter((sc) => sc.chunk.metadata.type === type);
    const isRelease = type === 'release';
    const { version } = asked;
    if (isRelease && version) {
      // The named release first; recency boosts would otherwise favour a newer one.
      const named = (sc: ScoredChunk) =>
        (sc.chunk.metadata.releaseName ?? '').replace(/^v/i, '').startsWith(version);
      ofType.sort((a, b) => Number(named(b)) - Number(named(a)));
    }
    if (!asked.latest || (isRelease && version)) return ofType.slice(0, Math.floor(ASKED_SLOTS / types.length));

    const newest = (isRelease ? inAskedLine(ofType, asked) : [...ofType])
      .sort((a, b) => byNewest(a.chunk.metadata, b.chunk.metadata))
      .slice(0, Math.ceil(NEWEST_SLOTS / types.length));
    const matching = [...results]
      .sort((a, b) => b.score - a.score)
      .map((sc) => ofType.find((o) => o.chunk.id === sc.chunk.id))
      .filter((sc): sc is ScoredChunk => sc !== undefined && !newest.includes(sc))
      .slice(0, Math.floor(MATCHING_SLOTS / types.length));
    return [...newest, ...matching];
  });
}

/** The releases "latest" can mean: the asked line, and stable ones unless asked otherwise. */
function inAskedLine(releases: ScoredChunk[], { major, prereleases }: AskedSources): ScoredChunk[] {
  const keepAny = (list: ScoredChunk[], keep: (sc: ScoredChunk) => boolean) => {
    const kept = list.filter(keep);
    return kept.length > 0 ? kept : [...list];
  };
  const line = major
    ? keepAny(releases, (sc) => new RegExp(`^v?${major}\\.`, 'i').test(sc.chunk.metadata.releaseName ?? ''))
    : releases;
  return keepAny(line, (sc) => prereleases || !sc.chunk.metadata.tags?.includes('prerelease'));
}

/**
 * Summaries to keep, in the order the code fetch stage should read them: those named by
 * path or symbol, then the most similar one, then those sharing only words.
 */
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
  const ordered = named.length > 0
    ? [...named.filter((m) => m.exact), bySimilarity[0], ...named.filter((m) => !m.exact)]
    : bySimilarity.slice(0, UNNAMED_CODE_SLOTS);

  return [...new Set(ordered.map(({ sc }) => sc))].map((sc) => withAskedSymbolsFirst(sc, matcher(sc.chunk).targets));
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
