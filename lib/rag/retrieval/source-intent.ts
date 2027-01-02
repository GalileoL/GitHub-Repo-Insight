import type { ChunkType, QueryCategory } from '../types.js';

/**
 * Releases and issues are few and easily crowded out by long PRs and commit batches, and
 * neither similarity nor keywords know which is newest. A question that asks for them gets
 * its own candidates and reserved slots.
 */
export interface AskedSources {
  types: Array<Extract<ChunkType, 'release' | 'issue'>>;
  /** Wants the newest ones, whatever their similarity to the question. */
  latest: boolean;
}

const RELEASE = /\b(?:releases?|changelog)\b|更新日志|发版/i;
// "version" and 发布 also turn up in passing ("supported Node versions"), so they count
// only alongside recency or each other.
const VERSION = /\bversions?\b|版本/i;
const RELEASED = /\breleased\b|发布/i;
const HOW_TO = /\bhow (?:to|do)\b|如何|怎么|怎样/i;
const ISSUE = /\bissues?\b|议题/i;
/** Wording that means issues only in a question about the community or about recency. */
const PROBLEM = /\bbugs?\b|问题|缺陷/i;
const LATEST = /\b(?:latest|newest|recent(?:ly)?|new(?:ly)?|last|previous)\b|最新|最近|近期|新的|上一个|最后一个/i;
const VERSION_NUMBER = /\bv?\d+\.\d+|\bv\d+\b/i;
/** A question about PRs or commits is answered by them, whatever else it mentions. */
const OTHER_SOURCE = /\bprs?\b|\bpull requests?\b|\bcommits?\b|提交|合并请求|拉取请求/i;

export function askedSources(query: string, category: QueryCategory | undefined): AskedSources {
  const types: AskedSources['types'] = [];
  const recent = LATEST.test(query);
  // Code and documentation questions keep their sources as they are.
  if (category !== 'code' && category !== 'documentation' && !OTHER_SOURCE.test(query)) {
    const versions = VERSION.test(query) && (recent || RELEASED.test(query)) && !HOW_TO.test(query);
    if (RELEASE.test(query) || versions) types.push('release');
    if (ISSUE.test(query) || ((category === 'community' || recent) && PROBLEM.test(query))) types.push('issue');
  }
  // A version number asks about that version, not about the newest one.
  return { types, latest: recent && !VERSION_NUMBER.test(query) };
}

/** Newest first; undated chunks last. */
export function byNewest(a: { createdAt?: string }, b: { createdAt?: string }): number {
  return (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
}
