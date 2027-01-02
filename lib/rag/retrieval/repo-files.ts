/**
 * The index holds at most MAX_SOURCE_FILES files, so a code question can be about a file
 * it does not have. This finds such files in the repository's tree, which covers old
 * indexes too: nothing extra is stored, and no re-index is needed.
 *
 * Only paths GitHub lists for the asked repository are ever returned, so nothing from the
 * question is used as a path. Callers must have passed checkRepoAccess first, and the
 * source itself is read with the caller's token by the code fetch stage.
 */
import { codeChunkId, shouldIndexFile } from '../chunking/code-summary.js';
import { GITHUB_API } from '../github/client.js';
import { MAX_SOURCE_FILE_BYTES, MAX_SOURCE_FILES, MAX_SOURCE_TOTAL_BYTES } from '../limits.js';
import { fetchChunksByIds } from '../storage/index.js';
import type { ScoredChunk } from '../types.js';
import { createPathScorer, extractCodeTargets } from './code-match.js';
import { isFile } from './router.js';

const TREE_TIMEOUT_MS = 5000;
const TREE_CACHE_MS = 5 * 60 * 1000;
const TREE_FAILURE_CACHE_MS = 60 * 1000;
const TREE_CACHE_ENTRIES = 4;
const MAX_NAMED_FILES = 3;
/** A path match is weaker evidence than retrieval, so it may displace only one file. */
const MAX_DESCRIBED_FILES = 1;

interface Tree {
  /** `indexable` is whether ingest would consider the file. */
  files: Array<{ path: string; size: number; indexable: boolean }>;
  /** Whether ingest's caps could not have held every file it would consider. */
  exceedsIndex: boolean;
  truncated: boolean;
}

/**
 * Keyed by index key. Every caller has had its access to that repository checked.
 * Holding the request itself lets concurrent questions share one download.
 */
const trees = new Map<string, { expires: number; tree: Promise<Tree | null> }>();

async function requestTree(repo: string, indexKey: string, token: string): Promise<Tree | null> {
  // By ID, so a rename since the access check cannot swap in another repository.
  const id = /:(\d+)$/.exec(indexKey)?.[1];
  const base = id ? `repositories/${id}` : `repos/${repo}`;
  try {
    const res = await fetch(`${GITHUB_API}/${base}/git/trees/HEAD?recursive=1`, {
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(TREE_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`GitHub API error ${res.status}`);
    const body = (await res.json()) as {
      tree: Array<{ path: string; type: string; size?: number }>;
      truncated: boolean;
    };
    const files = body.tree
      .filter((item) => item.type === 'blob')
      .map(({ path, size = 0 }) => ({ path, size, indexable: shouldIndexFile(path, size) }));
    const indexable = files.filter((f) => f.indexable);
    const exceedsIndex = indexable.length > MAX_SOURCE_FILES ||
      indexable.reduce((bytes, f) => bytes + f.size, 0) > MAX_SOURCE_TOTAL_BYTES;
    return { files, exceedsIndex, truncated: body.truncated };
  } catch (err) {
    console.warn(JSON.stringify({
      type: 'repo_tree_failed',
      repo,
      reason: err instanceof Error ? err.message : 'unknown',
    }));
    return null;
  }
}

function loadTree(repo: string, indexKey: string, token: string): Promise<Tree | null> {
  const cached = trees.get(indexKey);
  if (cached && Date.now() < cached.expires) return cached.tree;

  const entry = { expires: Date.now() + TREE_CACHE_MS, tree: requestTree(repo, indexKey, token) };
  trees.delete(indexKey);
  trees.set(indexKey, entry);
  if (trees.size > TREE_CACHE_ENTRIES) trees.delete(trees.keys().next().value!);
  void entry.tree.then((tree) => {
    // A failure may be the caller's own (rate limit, token), so others retry soon.
    if (!tree) entry.expires = Date.now() + TREE_FAILURE_CACHE_MS;
  });
  return entry.tree;
}

export function clearTreeCache(): void {
  trees.clear();
}

const matchesName = (path: string, name: string) => path === name || path.endsWith(`/${name}`);

/** Product code before tests and examples, then the shortest path. */
function byLikelihood(a: Tree['files'][number], b: Tree['files'][number]): number {
  return Number(b.indexable) - Number(a.indexable) || a.path.length - b.path.length || (a.path < b.path ? -1 : 1);
}

export interface RepoFileResult {
  chunks: ScoredChunk[];
  /** Tells the model what the context may be missing. */
  coverageNote: string;
}

/** The stored summaries of these files, by path. A file without one is not indexed. */
async function storedSummaries(indexKey: string, paths: string[]) {
  try {
    const stored = await fetchChunksByIds(paths.map((path) => codeChunkId(indexKey, path)));
    return new Map(stored.map((sc) => [sc.chunk.metadata.filePath, sc.chunk]));
  } catch {
    return new Map<string | undefined, ScoredChunk['chunk']>();
  }
}

/**
 * Add files the question names, or describes in words their path carries, that retrieval
 * did not return. Named files go first; described ones follow the best retrieved summary,
 * so the code fetch stage reads both.
 */
export async function addUnindexedFiles(args: {
  question: string;
  chunks: ScoredChunk[];
  repo: string;
  indexKey: string;
  token: string;
}): Promise<RepoFileResult> {
  const { question, chunks, repo, indexKey, token } = args;
  const retrieved = chunks
    .map((sc) => sc.chunk.metadata)
    .filter((m) => m.type === 'code_summary')
    .map((m) => ({ path: m.filePath ?? '', symbols: m.symbolNames ?? [] }));

  const { paths, members, symbols } = extractCodeTargets(question, repo);
  const named = paths
    .filter((p) => /\.\w+$/.test(p) && isFile(p, question))
    .map((p) => p.replace(/^(?:\.{0,2}\/)+/, ''));
  const missing = named.filter((name) => !retrieved.some((f) => matchesName(f.path.toLowerCase(), name.toLowerCase())));

  // A symbol retrieval already found answers the question without looking further.
  const asked = [...symbols, ...members.map((m) => m.split('.').pop()!)].map((s) => s.toLowerCase());
  const symbolFound = retrieved.some((f) => f.symbols.some((s) => asked.includes(s.toLowerCase())));
  if (missing.length === 0 && (named.length > 0 || symbolFound)) return { chunks, coverageNote: '' };

  const tree = await loadTree(repo, indexKey, token);
  if (!tree) {
    return {
      chunks,
      coverageNote: coverage('The repository file list could not be read, and only part of its source may be indexed.'),
    };
  }
  const partial = tree.truncated || tree.exceedsIndex;
  const scorer = createPathScorer(question, repo);

  const found: string[] = [];
  const matchesPerName: string[][] = [];
  const empty: string[] = [];
  const unresolved: string[] = [];
  const tooLarge: string[] = [];
  for (const name of missing) {
    const lower = name.toLowerCase();
    const matches = tree.files.filter((f) => matchesName(f.path.toLowerCase(), lower));
    const readable = matches.filter((f) => f.size > 0 && f.size <= MAX_SOURCE_FILE_BYTES).sort(byLikelihood);
    if (matches.length === 0) unresolved.push(name);
    else if (readable.length === 0) (matches.every((f) => f.size === 0) ? empty : tooLarge).push(name);
    matchesPerName.push(readable.map((f) => f.path));
  }
  // The best match of every name before any name's second, so none is crowded out.
  for (let rank = 0; rank < MAX_NAMED_FILES; rank++) {
    found.push(...matchesPerName.flatMap((matches) => matches.slice(rank, rank + 1)));
  }

  // A repository that fits the index has nothing to look up by description.
  if (named.length === 0 && partial) {
    // Only a file that fits the description better than anything retrieved is added.
    const best = Math.max(0, ...retrieved.map((f) => scorer.score(f.path)));
    found.push(
      ...tree.files
        .filter((f) => f.indexable)
        .map((f) => ({ file: f, score: scorer.score(f.path) }))
        .filter(({ score }) => score > best)
        .sort((a, b) => b.score - a.score || byLikelihood(a.file, b.file))
        .slice(0, MAX_DESCRIBED_FILES)
        .map(({ file }) => file.path),
    );
  }

  const known = new Set(retrieved.map((f) => f.path));
  const wanted = [...new Set(found)].filter((path) => !known.has(path)).slice(0, MAX_NAMED_FILES);
  const stored = await storedSummaries(indexKey, wanted);
  const topScore = Math.max(0, ...chunks.map((sc) => sc.score));
  const added: ScoredChunk[] = wanted.map((path) => {
    const chunk = stored.get(path) ?? {
      id: `${indexKey}:code-live:${path}`,
      content: `File: ${path}\nThis file is not in the index; its source was looked up for this question.`,
      metadata: {
        repo: indexKey,
        type: 'code_summary' as const,
        title: `Code: ${path}`,
        githubUrl: `https://github.com/${repo}/blob/HEAD/${path.split('/').map(encodeURIComponent).join('/')}`,
        filePath: path,
        symbolNames: [],
      },
    };
    // Asked identifiers first: the code window is cut around the first one found.
    const symbolNames = [...new Set([
      ...members, ...symbols, ...scorer.symbolGuesses(path), ...(chunk.metadata.symbolNames ?? []),
    ])];
    return { score: topScore, chunk: { ...chunk, metadata: { ...chunk.metadata, symbolNames } } };
  });

  const notes: string[] = [];
  if (partial) {
    notes.push(
      `Only part of this repository's code is indexed (at most ${MAX_SOURCE_FILES} files and ${MAX_SOURCE_TOTAL_BYTES / 1_000_000} MB of source). If what is asked about is not in the context, say it may be outside the indexed part; do not say it does not exist.`,
    );
  }
  if (empty.length > 0) notes.push(`These files exist but are empty: ${empty.join(', ')}.`);
  if (tooLarge.length > 0) notes.push(`These files exist but are too large to read: ${tooLarge.join(', ')}.`);
  if (unresolved.length > 0 && !tree.truncated) {
    notes.push(`No file on the default branch matches: ${unresolved.join(', ')}.`);
  }

  const lead = named.length > 0 ? 0 : chunks.findIndex((sc) => sc.chunk.metadata.type === 'code_summary') + 1;
  return {
    chunks: [...chunks.slice(0, lead), ...added, ...chunks.slice(lead)],
    coverageNote: notes.length > 0 ? coverage(notes.join(' ')) : '',
  };
}

const coverage = (text: string) => `[Index coverage] ${text}\n\n`;
