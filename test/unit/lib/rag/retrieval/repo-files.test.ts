/** Offline: GitHub's tree and contents APIs are stubbed. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../../lib/admin/alert-manager.js', () => ({
  incrementAlertStreak: vi.fn(),
  resetAlertStreak: vi.fn(),
  checkAndFireStreakAlert: vi.fn(),
}));

const stored = vi.hoisted(() => ({ fetchChunksByIds: vi.fn() }));
vi.mock('../../../../../lib/rag/storage/index.js', () => ({ fetchChunksByIds: stored.fetchChunksByIds }));

import { codeFetchStage } from '../../../../../lib/rag/code-fetch.js';
import { addUnindexedFiles, clearTreeCache } from '../../../../../lib/rag/retrieval/repo-files.js';
import type { ScoredChunk } from '../../../../../lib/rag/types.js';

const REPO = 'vercel/next.js';
const TARGET = 'packages/next/src/server/image-optimizer.ts';

const filler = Array.from({ length: 400 }, (_, i) => `packages/next/src/server/other/file${i}.ts`);
const TREE = [
  ...filler,
  TARGET,
  'packages/next/src/server/image-optimizer/transform.ts',
  'packages/next/src/server/image-optimizer/sharp.ts',
  'packages/next/src/shared/lib/image-optimizer-constants.ts',
  'packages/next/src/shared/lib/image-config.ts',
  'test/unit/image-optimizer/image-optimizer.test.ts',
  'packages/next/src/server/huge-image-optimizer.ts',
  'README.md',
  'app/blog/[slug]/page.tsx',
  'app/(shop)/cart/page.tsx',
  'app/page.tsx',
  'app/a/page.tsx',
  'app/b/page.tsx',
  'app/a/route.ts',
  'app/b/route.ts',
  'app/c/route.ts',
  'app/d/route.ts',
  'pkg/__init__.py',
];
const SOURCE = `${"import x from 'y';\n".repeat(300)}export async function imageOptimizer() { return 'optimized'; }\n`;

const requests: Array<{ url: string; auth: string }> = [];

function stubGitHub(options: { tree?: boolean; files?: string[]; size?: number } = {}) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { headers?: Record<string, string> }) => {
    requests.push({ url, auth: init?.headers?.Authorization ?? '' });
    if (url.includes('/git/trees/')) {
      if (options.tree === false) return new Response('', { status: 403 });
      return Response.json({
        truncated: false,
        tree: (options.files ?? TREE).map((path) => ({ path, type: 'blob', size: path.includes('huge') ? 900_000 : path.endsWith('__init__.py') ? 0 : options.size ?? 40_000 })),
      });
    }
    return new Response(SOURCE);
  }));
}

function summary(path: string, symbolNames: string[] = []): ScoredChunk {
  return {
    score: 0.5,
    chunk: {
      id: path,
      content: `File: ${path}`,
      metadata: { repo: 'public:1', type: 'code_summary', title: `Code: ${path}`, githubUrl: '', filePath: path, symbolNames },
    },
  };
}

const INDEXED = [summary('packages/next/src/shared/lib/image-config.ts'), summary('packages/next/src/server/base-server.ts', ['Server'])];

const resolve = (question: string, chunks = INDEXED) =>
  addUnindexedFiles({ question, chunks, repo: REPO, indexKey: 'public:1', token: 'user-token' });
const paths = (chunks: ScoredChunk[]) => chunks.map((c) => c.chunk.metadata.filePath);

describe('files outside the index', () => {
  beforeEach(() => {
    requests.length = 0;
    clearTreeCache();
    stored.fetchChunksByIds.mockResolvedValue([]);
    stubGitHub();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    'Which file implements the image optimizer?',
    `Show me the code in ${TARGET}`,
    'Show me the code in image-optimizer.ts',
    `${TARGET} 里的源码是什么？`,
  ])('reads the file for "%s"', async (question) => {
    const { chunks, coverageNote } = await resolve(question);

    expect(paths(chunks).slice(0, 2)).toContain(TARGET);
    expect(coverageNote).toContain('Only part of this repository');

    const fetched = await codeFetchStage(chunks, REPO, 'user-token');
    expect(fetched.fetchedFiles).toContain(TARGET);
    expect(fetched.codeContext).toContain('function imageOptimizer');
    expect(requests.every((r) => r.auth === 'Bearer user-token')).toBe(true);
    expect(requests.every((r) => /^https:\/\/api\.github\.com\/(?:repositories\/1|repos\/vercel\/next\.js)\//.test(r.url))).toBe(true);
  });

  it.each([
    'Show me the code in ../../other/repo/secret.ts',
    'Show me the code in packages/next/src/server/nothing-here.ts',
  ])('never fetches a path the tree does not offer: "%s"', async (question) => {
    const { chunks, coverageNote } = await resolve(question);

    expect(paths(chunks)).toEqual(paths(INDEXED));
    expect(coverageNote).toContain('No file on the default branch');
    expect(requests.map((r) => r.url)).toEqual([expect.stringContaining('/git/trees/HEAD')]);
  });

  it('keeps every named file when one name matches many', async () => {
    const { chunks } = await resolve('How do route.ts and image-optimizer.ts work together?');

    expect(paths(chunks).slice(0, 2)).toEqual(['app/a/route.ts', TARGET]);
  });

  it.each(['app/blog/[slug]/page.tsx', 'app/(shop)/cart/page.tsx'])('resolves %s exactly', async (path) => {
    const { chunks } = await resolve(`Show me the code in ${path} (the page)`);

    expect(paths(chunks)[0]).toBe(path);
    expect(paths(chunks)).toHaveLength(INDEXED.length + 1);
  });

  it('says a file is empty rather than missing', async () => {
    const { coverageNote } = await resolve('Show me the code in pkg/__init__.py');

    expect(coverageNote).toContain('are empty: pkg/__init__.py');
    expect(coverageNote).not.toContain('No file');
  });

  it('adds only one file for a description, leaving retrieved files their place', async () => {
    const { chunks } = await resolve('Which file implements the image optimizer?');

    expect(chunks).toHaveLength(INDEXED.length + 1);
    expect(paths(chunks)[2]).toBe(INDEXED[1].chunk.metadata.filePath);
  });

  it('says a file is too large rather than missing', async () => {
    const { chunks, coverageNote } = await resolve('Show me the code in huge-image-optimizer.ts');

    expect(paths(chunks)).toEqual(paths(INDEXED));
    expect(coverageNote).toContain('too large to read: huge-image-optimizer.ts');
  });

  it.each(['Where is imageOptimizer implemented?', 'imageOptimizer 函数在哪里实现？'])(
    'finds the file named after a symbol: "%s"',
    async (question) => {
      const { chunks } = await resolve(question);

      expect(paths(chunks)).toContain(TARGET);
    },
  );

  it('uses the stored summary of a file the index already has', async () => {
    const indexed = summary(TARGET, ['getHash']);
    indexed.chunk.id = `public:1:code:${TARGET}`;
    stored.fetchChunksByIds.mockResolvedValue([indexed]);

    const { chunks } = await resolve('Which file implements the image optimizer?');
    const found = chunks.find((c) => c.chunk.metadata.filePath === TARGET)!;

    expect(found.chunk.content).toBe(`File: ${TARGET}`);
    expect(found.chunk.metadata.symbolNames).toContain('getHash');
  });

  it('keeps the best retrieved summary first and drops nothing', async () => {
    const { chunks } = await resolve('Which file implements the image optimizer?');

    expect(paths(chunks)[0]).toBe(INDEXED[0].chunk.metadata.filePath);
    expect(paths(chunks)).toEqual(expect.arrayContaining(paths(INDEXED)));
  });

  it('does not search by description when the whole repository fits the index', async () => {
    stubGitHub({ files: TREE.filter((p) => !p.includes('/other/')) });

    const { chunks, coverageNote } = await resolve('Which file implements the image optimizer?');

    expect(paths(chunks)).toEqual(paths(INDEXED));
    expect(coverageNote).toBe('');
  });

  it('treats a repository over the byte cap as partly indexed', async () => {
    // Under 300 files, but more source than one ingest holds.
    stubGitHub({ files: TREE.filter((p) => !p.includes('/other/')), size: 240_000 });
    const small = await resolve('Which file implements the image optimizer?');
    expect(small.coverageNote).toBe('');

    clearTreeCache();
    const many = Array.from({ length: 60 }, (_, i) => `src/big${i}.ts`);
    stubGitHub({ files: [TARGET, ...many], size: 240_000 });
    const { chunks, coverageNote } = await resolve('Which file implements the image optimizer?');

    expect(paths(chunks)).toContain(TARGET);
    expect(coverageNote).toContain('Only part of this repository');
  });

  it('does not list the tree when retrieval already has the named file or symbol', async () => {
    await resolve('Show me the code in base-server.ts');
    await resolve('Where is `Server` implemented?');

    expect(requests).toEqual([]);
  });

  it('adds nothing when no path fits the description better than the index', async () => {
    const { chunks } = await resolve('Which file handles telemetry uploads?');

    expect(paths(chunks)).toEqual(paths(INDEXED));
  });

  it('lists the tree once for repeated questions', async () => {
    await resolve('Which file implements the image optimizer?');
    await resolve('Which file implements the image optimizer?');

    expect(requests).toHaveLength(1);
  });

  it('says the index may be partial when the tree cannot be read', async () => {
    stubGitHub({ tree: false });

    const { chunks, coverageNote } = await resolve('Which file implements the image optimizer?');

    expect(paths(chunks)).toEqual(paths(INDEXED));
    expect(coverageNote).toContain('only part of its source may be indexed');
  });
});
