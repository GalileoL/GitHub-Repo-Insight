/**
 * Hard per-repo limits for one ingest. They are constants, not time budgets, so the
 * same repo state always selects the same files and chunks.
 */

/**
 * Files fetched per ingest, one GitHub request each. Two consecutive re-indexes stay
 * under GitHub's secondary limit of 900 REST points per minute, and the worst case
 * (every batch of 10 hitting the 2.5s file timeout) is 75s.
 */
export const MAX_SOURCE_FILES = 300;

/** Larger files are almost always data or generated code; real modules reach ~150KB. */
export const MAX_SOURCE_FILE_BYTES = 250_000;

/** Source held in memory and parsed per ingest. */
export const MAX_SOURCE_TOTAL_BYTES = 12_000_000;

/**
 * README sections. With at most 10 commit chunks, this keeps every chunk whose ID is
 * positional inside the first upsert request, so a failed upsert cannot mix old and
 * new numbering.
 */
export const MAX_README_CHUNKS = 80;

/** Backstop for the whole repo; the fetchers' own page limits add up to about 1,140. */
export const MAX_REPO_CHUNKS = 1_200;
