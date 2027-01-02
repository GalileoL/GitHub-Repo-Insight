/**
 * Offline evaluation of Ask Repo retrieval. Storage is in memory and "vector search" is a
 * bag-of-words cosine, so this checks routing, candidate selection and ranking — not how
 * real embeddings order these chunks.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ScoredChunk } from '../../../../../lib/rag/types.js';
import { CORPUS, EXPRESS, HISTORY, NEXT } from './fixtures/eval-corpus.js';

const words = (text: string) => text.toLowerCase().match(/[a-z0-9]+/g) ?? [];

function cosine(a: string, b: string): number {
  const count = (list: string[]) => list.reduce((m, w) => m.set(w, (m.get(w) ?? 0) + 1), new Map<string, number>());
  const x = count(words(a));
  const y = count(words(b));
  const norm = (m: Map<string, number>) => Math.sqrt([...m.values()].reduce((s, v) => s + v * v, 0));
  const dot = [...x].reduce((s, [w, v]) => s + v * (y.get(w) ?? 0), 0);
  return dot / (norm(x) * norm(y) || 1);
}

vi.mock('../../../../../lib/rag/embeddings/index.js', () => ({
  embedText: async (text: string) => text as unknown as number[],
}));

vi.mock('../../../../../lib/rag/storage/index.js', () => {
  const all = (repo: string): ScoredChunk[] => (CORPUS[repo] ?? []).map((chunk) => ({ chunk, score: 1 }));
  return {
    normalizeRepo: (repo: string) => repo.toLowerCase(),
    queryVectors: async (query: unknown, topK: number, filter: string) => {
      const repo = /repo = '([^']+)'/.exec(filter)![1];
      const only = /type IN \(([^)]*)\)/.exec(filter)?.[1];
      const not = /type != '(\w+)'/.exec(filter)?.[1];
      return all(repo)
        .filter(({ chunk }) => (!only || only.includes(`'${chunk.metadata.type}'`)) && chunk.metadata.type !== not)
        .map(({ chunk }) => ({ chunk, score: cosine(query as string, `${chunk.metadata.title} ${chunk.content}`) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);
    },
    fetchCoreRepoChunks: async (repo: string, types?: string[]) =>
      all(repo).filter(({ chunk }) => chunk.metadata.type !== 'code_summary' && (!types || types.includes(chunk.metadata.type))),
    fetchCodeSummaryChunks: async (repo: string) => all(repo).filter(({ chunk }) => chunk.metadata.type === 'code_summary'),
    fetchAllRepoChunks: async (repo: string) => all(repo),
  };
});

import { classifyQuery } from '../../../../../lib/rag/retrieval/router.js';
import { hybridSearch } from '../../../../../lib/rag/retrieval/hybrid.js';
import { analyzeAndRewrite } from '../../../../../lib/rag/retrieval/rewrite.js';
import { mergeResults, toScoredChunks } from '../../../../../lib/rag/retrieval/merge.js';
import { rerank } from '../../../../../lib/rag/retrieval/rerank.js';
import { askedSources } from '../../../../../lib/rag/retrieval/source-intent.js';

/** The retrieval steps of api/rag/ask.ts. */
async function retrieve(repo: string, question: string): Promise<ScoredChunk[]> {
  const { typeFilter, category } = classifyQuery(question, repo);
  const first = await hybridSearch(question, repo, 8, typeFilter, category);
  const { decision, candidates } = await analyzeAndRewrite(question, category, first, 'rerank_boosted');
  if (decision.mode === 'none') return first;
  const passes = await Promise.all(candidates.map((c) => hybridSearch(c.query, repo, 8, typeFilter, category)));
  return rerank(toScoredChunks(mergeResults(first, passes, candidates)), question, 8, category);
}

const CODE_QUESTIONS: Array<[string, string, string]> = [
  [EXPRESS, 'How does res.send decide the Content-Type and ETag? Which file and function implement it?', 'lib/response.js'],
  [EXPRESS, 'Where is the function compileETag implemented?', 'lib/utils.js'],
  [EXPRESS, 'Show me the code of createApplication in lib/express.js', 'lib/express.js'],
  [NEXT, 'Which file implements the image optimizer?', 'packages/next/src/server/image-optimizer.ts'],
  [EXPRESS, 'compileETag 函数在哪里实现？', 'lib/utils.js'],
  [EXPRESS, 'res.send 是怎么实现的？在哪个文件？', 'lib/response.js'],
  [EXPRESS, '给我看 lib/express.js 里 createApplication 的源码', 'lib/express.js'],
];

/** [repo, question, type that must be in the sources] */
const OTHER_QUESTIONS: Array<[string, string, string]> = [
  [EXPRESS, 'What pull requests changed ETag handling?', 'pr'],
  [EXPRESS, 'How do I install express? Is there documentation?', 'readme'],
  [EXPRESS, '哪些 PR 修改了 ETag 处理？', 'pr'],
];

/** Long, recent PRs used to push the one matching issue or release out of the sources. */
const CROWDED_BY_PRS: Array<[string, string, string]> = [
  [EXPRESS, 'Are there open issues about ETag behind a proxy?', 'issue'],
  [EXPRESS, 'What changed in the latest release?', 'release'],
  [NEXT, 'What are the most common issues with the image optimizer?', 'issue'],
];

describe('code question evaluation set', () => {
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-02T00:00:00Z'));
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  it.each(CODE_QUESTIONS)('%s: "%s" cites %s', async (repo, question, file) => {
    const chunks = await retrieve(repo, question);
    const codeFiles = chunks.filter((c) => c.chunk.metadata.type === 'code_summary').map((c) => c.chunk.metadata.filePath);
    // The right file must be among the three the code fetch stage reads.
    expect(codeFiles.slice(0, 3)).toContain(file);
    // Useful PRs stay alongside the code.
    expect(chunks.some((c) => c.chunk.metadata.type === 'pr')).toBe(true);
  });

  it.each(OTHER_QUESTIONS)('%s: "%s" still returns %s sources without code', async (repo, question, type) => {
    const chunks = await retrieve(repo, question);
    expect(chunks.map((c) => c.chunk.metadata.type)).toContain(type);
    expect(chunks.map((c) => c.chunk.metadata.type)).not.toContain('code_summary');
  });

  it.each(CROWDED_BY_PRS)('%s: "%s" returns a %s source', async (repo, question, type) => {
    const chunks = await retrieve(repo, question);
    expect(chunks.map((c) => c.chunk.metadata.type)).toContain(type);
  });

  it.each(CROWDED_BY_PRS)('%s: "%s" searches %s chunks and no code', async (repo, question, type) => {
    expect(classifyQuery(question, repo).typeFilter).toContain(type);
    expect(classifyQuery(question, repo).typeFilter).not.toContain('code_summary');
  });
});

/** Questions about releases and issues, over an index where commits and PRs far outweigh them. */
describe('release and issue questions', () => {
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-02T00:00:00Z'));
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  const releases = (chunks: ScoredChunk[]) =>
    chunks.filter((c) => c.chunk.metadata.type === 'release').map((c) => c.chunk.metadata.releaseName);
  const issues = (chunks: ScoredChunk[]) =>
    chunks.filter((c) => c.chunk.metadata.type === 'issue').map((c) => c.chunk.metadata.issueNumber);

  it.each([
    '最近发布了哪些版本？',
    '最新的版本是什么？',
    'What are the latest releases?',
    'Which versions were released recently?',
    'What is the latest version?',
    '上一个版本是什么时候发布的？',
    "What's new in the newest release?",
    '最近发布了什么？',
    'What was released recently?',
  ])('cites the newest releases first: "%s"', async (question) => {
    const chunks = await retrieve(HISTORY, question);

    expect(releases(chunks).slice(0, 3)).toEqual(['v5.3.0', 'v4.22.3', 'v4.22.2']);
    expect(chunks[0].chunk.metadata.releaseName).toBe('v5.3.0');
    expect(chunks.length).toBeGreaterThan(releases(chunks).length);
  });

  it('finds the named version rather than the newest', async () => {
    expect(releases(await retrieve(HISTORY, 'What is in release v5.0.0?'))[0]).toBe('v5.0.0');
  });

  it.each(['What is the latest v4 release?', '最新的 v4 版本是什么？', 'What is the latest 4.x release?'])(
    'cites the newest of the asked release line: "%s"',
    async (question) => {
      const chunks = await retrieve(HISTORY, question);

      expect(releases(chunks).slice(0, 2)).toEqual(['v4.22.3', 'v4.22.2']);
    },
  );

  it('cites a pre-release first only when asked for one', async () => {
    expect(releases(await retrieve(HISTORY, 'What is the latest beta release?'))[0]).toBe('v6.0.0-beta.1');
  });

  it('cites newly submitted issues', async () => {
    expect(issues(await retrieve(HISTORY, '最近提交的 issue 有哪些？')).slice(0, 3)).toEqual([17, 16, 15]);
  });

  it('keeps two of each when both are asked for', async () => {
    const chunks = await retrieve(HISTORY, 'What are the latest releases and issues?');

    expect(releases(chunks).slice(0, 2)).toEqual(['v5.3.0', 'v4.22.3']);
    expect(issues(chunks).slice(0, 2)).toEqual([17, 16]);
  });

  it.each([
    '最近有哪些 PR 发布了？',
    'Which PR fixed the ETag issue?',
    'Which recent PRs fixed issues?',
    'Show recent commits that bump the version',
    '最新的 PR 有什么问题？',
    'Which Node versions are supported?',
    'Does this leak memory after connections are released?',
  ])('does not force releases or issues into "%s"', async (question) => {
    const { category } = classifyQuery(question, HISTORY);

    expect(askedSources(question, category).types).toEqual([]);
  });

  it.each(['最近有哪些 issue？', '最新的问题有哪些？', 'What are the latest issues?', 'Show me recent issues'])(
    'cites the newest issues first: "%s"',
    async (question) => {
      const chunks = await retrieve(HISTORY, question);

      expect(issues(chunks).slice(0, 3)).toEqual([17, 16, 15]);
      expect(chunks.length).toBeGreaterThan(issues(chunks).length);
    },
  );

  it.each([
    'Are there issues about ETag behind a proxy?',
    '有关于 ETag proxy 的 issue 吗？',
    'Are there recent issues about ETag behind a proxy?',
    '最近有关于 ETag proxy 的 issue 吗？',
  ])(
    'cites the matching issue: "%s"',
    async (question) => {
      expect(issues(await retrieve(HISTORY, question))).toContain(12);
    },
  );
});
