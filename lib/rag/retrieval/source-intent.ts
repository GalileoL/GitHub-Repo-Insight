import type { Chunk, ChunkType, QueryCategory, ScoredChunk } from '../types.js';

/**
 * Releases and issues are few and easily crowded out by long PRs and commit batches, and
 * neither similarity nor keywords know which is newest. A question that asks for them gets
 * its own candidates and reserved slots.
 */
export interface AskedSources {
  types: Array<Extract<ChunkType, 'release' | 'issue'>>;
  /** Wants the newest ones, whatever their similarity to the question. */
  latest: boolean;
  /** "5.0.0" from "v5.0.0": asks about that release, not the newest one. */
  version?: string;
  /** "v4" or "4.x": the release line asked about. */
  major?: string;
  /** Betas and canaries count as releases only when asked for. */
  prereleases: boolean;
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
const EXACT_VERSION = /\bv?(\d+\.\d+(?:\.\d+)?(?:-[a-z]+(?:\.\d+)?)?)/i;
const MAJOR_LINE = /\bv(\d+)\b(?!\.\d)|\b(\d+)\.x\b/i;
const PRERELEASE = /\b(?:pre-?releases?|release candidates?|previews?|alphas?|betas?|canary|canaries|nightly|nightlies|rcs?)\b|预发布|预览版|测试版|候选版|内测|公测/i;
const FULL_VERSION = /\bv?\d+\.\d+\.\d+/;
/** "15.5", "v15" or "15.x": the release line a question names. */
const ASKED_LINE = /\bv?(\d+)\.(\d+)(?!\.?\d)|\bv(\d+)\b(?!\.\d)|\b(\d+)\.x\b/i;
/** A question about PRs or commits is answered by them, whatever else it mentions. */
// 提交 also means "submitted": "最近提交的 issue" asks for issues.
const OTHER_SOURCE = /\bprs?\b|\bpull requests?\b|\bcommits?\b|提交(?!的?\s*(?:issue|问题|议题|bug))|合并请求|拉取请求/i;

export function askedSources(query: string, category: QueryCategory | undefined): AskedSources {
  const types: AskedSources['types'] = [];
  const recent = LATEST.test(query);
  // Code and documentation questions keep their sources as they are.
  if (category !== 'code' && category !== 'documentation' && !OTHER_SOURCE.test(query)) {
    // "最近发布了什么" and "What was released recently?" name no noun at all.
    const versions = !HOW_TO.test(query) &&
      ((VERSION.test(query) && (recent || RELEASED.test(query))) || (recent && RELEASED.test(query)));
    if (RELEASE.test(query) || versions) types.push('release');
    if (ISSUE.test(query) || ((category === 'community' || recent) && PROBLEM.test(query))) types.push('issue');
  }
  const line = MAJOR_LINE.exec(query);
  return {
    types,
    latest: recent,
    version: EXACT_VERSION.exec(query)?.[1],
    major: line?.[1] ?? line?.[2],
    prereleases: PRERELEASE.test(query),
  };
}

/**
 * Tells the model which cited releases are previews, so "the latest version" is not
 * answered with a canary. Empty unless releases are cited for a question about versions
 * that neither asks for previews nor names one exact version. Relies only on the tag
 * every index already stores.
 */
export function releaseNote(question: string, chunks: ScoredChunk[]): string {
  const aboutVersions = [RELEASE, VERSION, RELEASED].some((pattern) => pattern.test(question));
  if (!aboutVersions || PRERELEASE.test(question) || FULL_VERSION.test(question)) return '';

  const releases = chunks.map((sc) => sc.chunk).filter((c) => c.metadata.type === 'release');
  let stable = releases.filter((c) => !c.metadata.tags?.includes('prerelease'));
  if (releases.length === stable.length) return '';

  const line = ASKED_LINE.exec(question)?.slice(1).filter(Boolean).map(Number);
  if (line) stable = stable.filter((c) => line.every((part, i) => versionOf(c)?.[i] === part));

  const newest = highestRelease(stable);
  const advice = newest
    ? `Of the releases in this context, ${newest.metadata.releaseName} is the newest stable one. Treat it as the latest version and describe pre-releases (canary, beta, release candidate) as previews.`
    : 'No stable release asked about is in this context, only pre-releases (canary, beta or release candidate). Say clearly that these are previews, not stable releases, and that a stable release may exist but not be indexed.';
  return `[Release status] ${advice}\n\n`;
}

/** A release chunk's ID ends in its tag; the name is a free-form title. */
export function releaseTag({ id }: Chunk): string {
  return id.slice(id.indexOf(':release:') + ':release:'.length);
}

/** [major, minor, patch] of tags such as "v16.5.3". */
function versionOf(chunk: Chunk): number[] | undefined {
  return /^v?(\d+)\.(\d+)\.(\d+)$/.exec(releaseTag(chunk))?.slice(1).map(Number);
}

/**
 * By version number, so a backport published later does not count as the latest. Dates
 * decide only when no tag is a plain version.
 */
function highestRelease(releases: Chunk[]): Chunk | undefined {
  const versioned = releases.filter((c) => versionOf(c));
  if (versioned.length === 0) return [...releases].sort((a, b) => byNewest(a.metadata, b.metadata))[0];
  return versioned.sort((a, b) => {
    const [x, y] = [versionOf(a)!, versionOf(b)!];
    return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
  })[0];
}

/** Newest first; undated chunks last. */
export function byNewest(a: { createdAt?: string }, b: { createdAt?: string }): number {
  return (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
}
