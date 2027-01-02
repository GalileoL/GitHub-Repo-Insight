import { describe, expect, it } from 'vitest';
import { rerank } from '../../../../../lib/rag/retrieval/rerank.js';
import type { ChunkType, ScoredChunk } from '../../../../../lib/rag/types.js';

function chunk(
  id: string,
  type: ChunkType,
  score: number,
  extra: Partial<ScoredChunk['chunk']['metadata']> = {},
  content = 'x'.repeat(600),
): ScoredChunk {
  return {
    chunk: { id, content, metadata: { repo: 'owner/repo', type, title: id, githubUrl: '', ...extra } },
    score,
  };
}

const prs = Array.from({ length: 12 }, (_, i) => chunk(`pr-${i}`, 'pr', 0.032 - i * 0.001, {
  createdAt: new Date().toISOString(),
}));
const code = (path: string, score: number, symbolNames: string[] = []) =>
  chunk(path, 'code_summary', score, { filePath: path, symbolNames }, `File: ${path}`);
const ids = (results: ScoredChunk[]) => results.map((r) => r.chunk.id);

describe('rerank with code summaries', () => {
  it('keeps matching code ahead of long, recent PRs', () => {
    const results = rerank(
      [...prs, code('lib/other.js', 0.016), code('lib/utils.js', 0.008, ['compileETag'])],
      'Where is compileETag implemented?',
      8,
    );

    expect(ids(results)[0]).toBe('lib/utils.js');
    expect(results.filter((r) => r.chunk.metadata.type === 'pr').length).toBeGreaterThanOrEqual(3);
  });

  it('ranks an exact file path above a symbol or word match', () => {
    const results = rerank(
      [...prs, code('lib/application.js', 0.016, ['createApplication']), code('lib/express.js', 0.008)],
      'Show createApplication in lib/express.js',
      8,
    );

    expect(ids(results).slice(0, 2)).toEqual(['lib/express.js', 'lib/application.js']);
  });

  it('adds only the two nearest summaries when none match the question by name', () => {
    const results = rerank(
      [...prs, code('a/one.js', 0.016), code('a/two.js', 0.015), code('a/three.js', 0.014)],
      'Which file handles retries?',
      8,
    );

    expect(ids(results).filter((id) => id.startsWith('a/'))).toEqual(['a/one.js', 'a/two.js']);
    expect(results).toHaveLength(8);
  });

  it('reads the most similar summary among the first three when only words match', () => {
    const results = rerank(
      [...prs, code('src/net/dispatch.ts', 0.03),
        ...['a', 'b', 'c', 'd'].map((n, i) => code(`src/server/${n}.ts`, 0.02 - i * 0.001))],
      'Which file decides how requests are routed on the server?',
      8,
    );

    expect(ids(results).indexOf('src/net/dispatch.ts')).toBeLessThan(3);
  });

  it('finds a capitalised file name', () => {
    const [top] = rerank(
      [code('src/Header.js', 0.02), code('src/App.js', 0.008)],
      'Show me the code in App.js',
      8,
    );

    expect(top.chunk.metadata.filePath).toBe('src/App.js');
  });

  it('matches a root file that shares a product name', () => {
    const [top] = rerank(
      [code('index.js', 0.02), code('express.js', 0.008)],
      'Where is express.js implemented?',
      8,
    );

    expect(top.chunk.metadata.filePath).toBe('express.js');
  });

  it('ignores the repository name although chunks carry the index key', () => {
    const inRepo = (path: string, score: number) => chunk(path, 'code_summary', score, {
      repo: 'public:1',
      filePath: path,
      githubUrl: `https://github.com/expressjs/express/blob/HEAD/${path}`,
    });

    const results = rerank(
      [inRepo('lib/view.js', 0.03), inRepo('lib/express.js', 0.016), inRepo('lib/query.js', 0.008)],
      'Which file in express parses the query?',
      8,
    );

    expect(ids(results)).toEqual(['lib/view.js', 'lib/query.js']);
  });

  it('puts the asked symbol first so the code window is cut around it', () => {
    const [top] = rerank(
      [code('lib/utils.js', 0.016, ['methods', 'compileETag'])],
      'Where is compileETag implemented?',
      8,
    );

    expect(top.chunk.metadata.symbolNames).toEqual(['compileETag', 'methods']);
  });
});
