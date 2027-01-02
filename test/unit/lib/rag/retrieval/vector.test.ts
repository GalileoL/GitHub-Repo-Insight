import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  embedText: vi.fn(),
  queryVectors: vi.fn(),
}));

vi.mock('../../../../../lib/rag/embeddings/index.js', () => ({
  embedText: mocks.embedText,
}));

vi.mock('../../../../../lib/rag/storage/index.js', () => ({
  normalizeRepo: (repo: string) => repo.toLowerCase(),
  queryVectors: mocks.queryVectors,
}));

import { vectorSearch } from '../../../../../lib/rag/retrieval/vector.js';

describe('vectorSearch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.embedText.mockResolvedValue([0.1, 0.2, 0.3]);
    mocks.queryVectors.mockResolvedValue([]);
  });

  it('excludes code_summary vectors for non-code queries without an explicit type filter', async () => {
    await vectorSearch('how do I configure auth', 'Owner/Repo', 20, undefined, 'general');

    expect(mocks.queryVectors).toHaveBeenCalledWith(
      [0.1, 0.2, 0.3],
      20,
      "repo = 'owner/repo' AND type != 'code_summary'",
    );
  });

  it('preserves explicit type filters for code queries', async () => {
    await vectorSearch('where is retryHandler defined', 'Owner/Repo', 20, ['code_summary'], 'code');

    expect(mocks.queryVectors).toHaveBeenCalledWith(
      [0.1, 0.2, 0.3],
      20,
      "repo = 'owner/repo' AND type IN ('code_summary')",
    );
  });

  it('searches code summaries on their own so PRs cannot take every candidate', async () => {
    const hit = (id: string, score: number) => ({ chunk: { id, content: '', metadata: {} }, score });
    mocks.queryVectors.mockImplementation(async (_vector, _topK, filter: string) =>
      filter.includes('code_summary') ? [hit('code', 0.5)] : [hit('pr', 0.9)]);

    const results = await vectorSearch('q', 'owner/repo', 20, ['code_summary', 'pr'], 'code');

    expect(mocks.embedText).toHaveBeenCalledTimes(1);
    expect(mocks.queryVectors.mock.calls.map((call) => call[2])).toEqual([
      "repo = 'owner/repo' AND type IN ('pr')",
      "repo = 'owner/repo' AND type IN ('code_summary')",
    ]);
    expect(results.map((r) => r.chunk.id)).toEqual(['pr', 'code']);
  });

  it('searches asked releases on their own, within the type filter and without duplicates', async () => {
    const hit = (id: string, score: number) => ({ chunk: { id, content: '', metadata: {} }, score });
    mocks.queryVectors.mockImplementation(async (_vector, _topK, filter: string) =>
      filter.includes('commit') ? [hit('commit', 0.9), hit('release', 0.4)] : [hit('release', 0.4)]);

    const results = await vectorSearch('latest releases and issues', 'owner/repo', 20, ['commit', 'release'], 'changes');

    expect(mocks.embedText).toHaveBeenCalledTimes(1);
    expect(mocks.queryVectors.mock.calls.map((call) => call[2])).toEqual([
      "repo = 'owner/repo' AND type IN ('commit', 'release')",
      "repo = 'owner/repo' AND type IN ('release')",
    ]);
    expect(results.map((r) => r.chunk.id)).toEqual(['commit', 'release']);
  });
});
