import { MAX_REPO_CHUNKS } from '../limits.js';
import type { Chunk, RawRepoData } from '../types.js';
import { chunkReadme } from './readme.js';
import { chunkIssues } from './issues.js';
import { chunkPulls } from './pulls.js';
import { chunkReleases } from './releases.js';
import { chunkCommits } from './commits.js';
import { chunkCodeSummaries, codeChunkId } from './code-summary.js';

/**
 * Convert raw repo data into embeddable chunks, most important first: the repo cap
 * cuts from the end. README and commit IDs are positional and must stay together in
 * the first upsert request (see MAX_README_CHUNKS).
 */
export function chunkRepoData(repo: string, data: RawRepoData): Chunk[] {
  const chunks: Chunk[] = [];

  if (data.readme) {
    chunks.push(...chunkReadme(repo, data.readme));
  }
  chunks.push(...chunkCommits(repo, data.commits));

  if (data.sourceFiles && data.sourceFiles.length > 0) {
    chunks.push(...chunkCodeSummaries(repo, data.sourceFiles, data.headSha));
  }

  chunks.push(...chunkReleases(repo, data.releases));
  chunks.push(...chunkPulls(repo, data.pulls));
  chunks.push(...chunkIssues(repo, data.issues));

  return chunks.slice(0, MAX_REPO_CHUNKS);
}

/**
 * IDs whose source could not be read this time. Existing chunks with these IDs are
 * not known to be stale, so a re-index must leave them in place.
 */
export function getUnverifiedChunkIds(repo: string, data: RawRepoData): string[] {
  return [
    ...(data.failedSourcePaths ?? []).map((path) => codeChunkId(repo, path)),
    ...data.pulls.filter((pr) => pr.changedFiles === undefined).map((pr) => `${repo}:pr-files:${pr.number}`),
  ];
}

export { chunkReadme, chunkIssues, chunkPulls, chunkReleases, chunkCommits, chunkCodeSummaries };
