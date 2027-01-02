import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  authenticateRequest: vi.fn(),
  checkRepoAccess: vi.fn(),
  checkRateLimit: vi.fn(),
  countRepoChunks: vi.fn(),
  getStreamSession: vi.fn(),
  setStreamSessionSnapshot: vi.fn(),
  setStreamSessionProgress: vi.fn(),
  deleteStreamSession: vi.fn(),
  writeEvalEventBatch: vi.fn(),
  classifyQuery: vi.fn(),
  hybridSearch: vi.fn(),
  generateAnswerStream: vi.fn(),
  generateAnswerStreamFromContext: vi.fn(),
  buildSources: vi.fn(),
  buildContextText: vi.fn(),
  codeFetchStage: vi.fn(),
  updateCodeFetchAlerts: vi.fn(),
  addUnindexedFiles: vi.fn(async ({ chunks }: { chunks: unknown[] }) => ({ chunks, coverageNote: '' })),
  ServerMetricsRecorder: class MockServerMetricsRecorder {
    requestId = 'req_resume_123';
    setChunkCount = vi.fn();
    incrementEventCount = vi.fn();
    incrementErrorCount = vi.fn();
    recordError = vi.fn();

    getRequestId() {
      return this.requestId;
    }

    end() {
      return {
        requestId: 'req_resume_123',
        startTime: Date.now(),
        endTime: Date.now(),
        duration: 10,
        chunkCount: 1,
        eventCount: 4,
        errorCount: 0,
      };
    }
  },
  categorizeError: vi.fn(),
  logStreamMetrics: vi.fn(),
}));

vi.mock('../../../../lib/rag/auth/index.js', () => ({
  authenticateRequest: mocks.authenticateRequest,
  checkRateLimit: mocks.checkRateLimit,
}));

vi.mock('../../../../lib/rag/auth/repo-access.js', () => ({
  checkRepoAccess: mocks.checkRepoAccess,
}));

vi.mock('../../../../lib/rag/storage/index.js', () => ({
  countRepoChunks: mocks.countRepoChunks,
  getStreamSession: mocks.getStreamSession,
  normalizeRepo: (repo: string) => repo.toLowerCase(),
  setStreamSessionSnapshot: mocks.setStreamSessionSnapshot,
  setStreamSessionProgress: mocks.setStreamSessionProgress,
  deleteStreamSession: mocks.deleteStreamSession,
  writeEvalEventBatch: mocks.writeEvalEventBatch,
}));

vi.mock('../../../../lib/rag/retrieval/router.js', () => ({
  classifyQuery: mocks.classifyQuery,
}));

vi.mock('../../../../lib/rag/retrieval/repo-files.js', () => ({
  addUnindexedFiles: mocks.addUnindexedFiles,
}));

vi.mock('../../../../lib/rag/retrieval/hybrid.js', () => ({
  hybridSearch: mocks.hybridSearch,
}));

vi.mock('../../../../lib/rag/llm/index.js', () => ({
  generateAnswerStream: mocks.generateAnswerStream,
  generateAnswerStreamFromContext: mocks.generateAnswerStreamFromContext,
  buildSources: mocks.buildSources,
  buildContextText: mocks.buildContextText,
}));

vi.mock('../../../../lib/rag/code-fetch.js', () => ({
  codeFetchStage: mocks.codeFetchStage,
  updateCodeFetchAlerts: mocks.updateCodeFetchAlerts,
}));

vi.mock('../../../../lib/rag/metrics/index.js', () => ({
  ServerMetricsRecorder: mocks.ServerMetricsRecorder,
  categorizeError: mocks.categorizeError,
  logStreamMetrics: mocks.logStreamMetrics,
}));

import handler from '../../../../api/rag/resume.js';

type MockReq = {
  method?: string;
  body?: Record<string, unknown>;
  headers?: Record<string, string>;
  on: (event: string, cb: (...args: unknown[]) => void) => void;
  removeListener: (event: string, cb: (...args: unknown[]) => void) => void;
};

type MockRes = {
  statusCode: number;
  body: unknown;
  headers: Record<string, string>;
  writes: string[];
  writable: boolean;
  headersSent: boolean;
  status: (code: number) => MockRes;
  json: (payload: unknown) => MockRes;
  setHeader: (name: string, value: string) => void;
  write: (chunk: string) => void;
  end: () => void;
};

function createMockReq(body: Record<string, unknown>): MockReq {
  return {
    method: 'POST',
    body,
    headers: {},
    on: vi.fn(),
    removeListener: vi.fn(),
  };
}

function createMockRes(): MockRes {
  return {
    statusCode: 200,
    body: undefined,
    headers: {},
    writes: [],
    writable: true,
    headersSent: false,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      this.headersSent = true;
      return this;
    },
    setHeader(name, value) {
      this.headers[name] = value;
    },
    write(chunk) {
      this.writes.push(chunk);
      this.headersSent = true;
    },
    end() {
      this.writable = false;
    },
  };
}

function createAsyncGenerator(chunks: string[]): AsyncGenerator<string> {
  return (async function* stream() {
    for (const chunk of chunks) {
      yield chunk;
    }
  })();
}

describe('api/rag/resume handler integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.checkRepoAccess.mockImplementation(async (repo: string) => ({ allowed: true, repo: repo.toLowerCase(), indexKey: repo.toLowerCase() }));
    mocks.authenticateRequest.mockResolvedValue({
      authenticated: true,
      login: 'alice',
      token: 'gh-token',
    });
    mocks.checkRateLimit.mockResolvedValue({
      allowed: true,
      limit: 20,
      remaining: 19,
    });
    mocks.buildSources.mockReturnValue([
      { type: 'issue', title: 'Source', url: 'https://github.com/owner/repo/issues/1' },
    ]);
    mocks.buildContextText.mockReturnValue('rebuilt context');
    mocks.generateAnswerStream.mockReturnValue(createAsyncGenerator(['continued']));
    mocks.generateAnswerStreamFromContext.mockReturnValue(createAsyncGenerator(['continued']));
    mocks.codeFetchStage.mockResolvedValue({
      codeContext: '[Live source code]\\n\\n--- src/retry.ts ---\\nexport function retryHandler() {}',
      fetchedFiles: ['src/retry.ts'],
      failedFiles: [],
      usedSummaryOnlyFallback: false,
    });
  });

  it('resumes from stored snapshot context without re-running retrieval', async () => {
    mocks.getStreamSession.mockResolvedValue({
      requestId: 'req_123',
      login: 'alice',
      repo: 'owner/repo',
      indexKey: 'owner/repo',
      question: 'Where is retryHandler defined?',
      lastSeq: 3,
      partialAnswer: 'partial ',
      contextText: 'stored context',
      contextPrefix: 'stored prefix',
      sources: [{ type: 'issue', title: 'Source', url: 'https://github.com/owner/repo/issues/1' }],
    });

    const req = createMockReq({ requestId: 'req_123', lastSeq: 3 });
    const res = createMockRes();

    await handler(req as never, res as never);

    expect(res.statusCode).toBe(200);
    expect(mocks.generateAnswerStreamFromContext).toHaveBeenCalledWith(
      'Where is retryHandler defined?',
      'owner/repo',
      'stored context',
      'stored prefix',
      'partial ',
    );
    expect(mocks.hybridSearch).not.toHaveBeenCalled();
    expect(res.writes[0]).toContain('"resume":true');
    expect(res.writes.some((chunk) => chunk.includes('"type":"delta","seq":4,"content":"continued"'))).toBe(true);
    expect(mocks.deleteStreamSession).toHaveBeenCalledWith('req_123');
    expect(mocks.writeEvalEventBatch).toHaveBeenCalledWith('req_123', {
      answer: expect.objectContaining({
        answerLength: 'partial continued'.length,
        streamCancelled: false,
      }),
    });
  });

  it('re-runs retrieval when the session has no stored snapshot', async () => {
    mocks.getStreamSession.mockResolvedValue({
      requestId: 'req_123',
      login: 'alice',
      repo: 'owner/repo',
      indexKey: 'owner/repo',
      question: 'Where is retryHandler defined?',
      lastSeq: 1,
      partialAnswer: 'partial ',
    });
    mocks.countRepoChunks.mockResolvedValue(5);
    mocks.classifyQuery.mockReturnValue({ category: 'code', typeFilter: ['code_summary'] });
    mocks.hybridSearch.mockResolvedValue([
      {
        chunk: {
          id: 'owner/repo:code:src/retry.ts',
          content: 'summary',
          metadata: {
            repo: 'owner/repo',
            type: 'code_summary',
            title: 'src/retry.ts',
            githubUrl: 'https://github.com/owner/repo/blob/main/src/retry.ts',
          },
        },
        score: 1,
      },
    ]);

    const req = createMockReq({ requestId: 'req_123', lastSeq: 1 });
    const res = createMockRes();

    await handler(req as never, res as never);

    expect(res.statusCode).toBe(200);
    expect(mocks.classifyQuery).toHaveBeenCalledWith('Where is retryHandler defined?', 'owner/repo');
    expect(mocks.hybridSearch).toHaveBeenCalledWith(
      'Where is retryHandler defined?',
      'owner/repo',
      8,
      ['code_summary'],
      'code',
    );
    expect(mocks.generateAnswerStream).toHaveBeenCalledTimes(1);
    expect(mocks.generateAnswerStreamFromContext).not.toHaveBeenCalled();
    expect(mocks.codeFetchStage).toHaveBeenCalledTimes(1);
    expect(mocks.updateCodeFetchAlerts).toHaveBeenCalledWith('owner/repo', expect.objectContaining({
      fetchedFiles: ['src/retry.ts'],
      failedFiles: [],
    }));
    expect(mocks.generateAnswerStream.mock.calls[0][3]).toContain('[Live source code]');
    expect(mocks.setStreamSessionSnapshot).toHaveBeenCalledWith(expect.objectContaining({
      requestId: 'req_123',
      contextText: 'rebuilt context',
      contextPrefix: expect.stringContaining('[Live source code]'),
    }));
    expect(mocks.writeEvalEventBatch).toHaveBeenCalledWith('req_123', expect.objectContaining({
      retrieval: expect.objectContaining({ category: 'code', queryCategory: 'code' }),
      code_fetch: expect.objectContaining({
        fetchedFiles: ['src/retry.ts'],
        summaryOnlyFallback: false,
      }),
      answer: expect.objectContaining({
        usedRetrievedCode: true,
        hasCodeContext: true,
      }),
    }));
  });

  it('does not count a coverage note as code context', async () => {
    mocks.getStreamSession.mockResolvedValue({
      requestId: 'req_123',
      login: 'alice',
      repo: 'owner/repo',
      indexKey: 'owner/repo',
      question: 'Where is retryHandler defined?',
      lastSeq: 1,
      partialAnswer: 'partial ',
    });
    mocks.countRepoChunks.mockResolvedValue(5);
    mocks.classifyQuery.mockReturnValue({ category: 'code', typeFilter: ['code_summary'] });
    mocks.hybridSearch.mockResolvedValue([
      {
        chunk: {
          id: 'owner/repo:code:src/retry.ts',
          content: 'summary',
          metadata: {
            repo: 'owner/repo',
            type: 'code_summary',
            title: 'src/retry.ts',
            githubUrl: 'https://github.com/owner/repo/blob/main/src/retry.ts',
          },
        },
        score: 1,
      },
    ]);

    const req = createMockReq({ requestId: 'req_123', lastSeq: 1 });
    const res = createMockRes();

    mocks.addUnindexedFiles.mockImplementationOnce(async ({ chunks }) => ({ chunks, coverageNote: '[Index coverage] partial\n\n' }));
    mocks.codeFetchStage.mockResolvedValueOnce({ codeContext: '', fetchedFiles: [], failedFiles: [], usedSummaryOnlyFallback: true });
    await handler(req as never, res as never);

    expect(res.statusCode).toBe(200);
    expect(mocks.classifyQuery).toHaveBeenCalledWith('Where is retryHandler defined?', 'owner/repo');
    expect(mocks.hybridSearch).toHaveBeenCalledWith(
      'Where is retryHandler defined?',
      'owner/repo',
      8,
      ['code_summary'],
      'code',
    );
    expect(mocks.generateAnswerStream).toHaveBeenCalledTimes(1);
    expect(mocks.generateAnswerStreamFromContext).not.toHaveBeenCalled();
    expect(mocks.codeFetchStage).toHaveBeenCalledTimes(1);
    expect(mocks.setStreamSessionSnapshot).toHaveBeenCalledWith(expect.objectContaining({
      requestId: 'req_123',
      contextText: 'rebuilt context',
      contextPrefix: '[Index coverage] partial\n\n',
    }));
    expect(mocks.writeEvalEventBatch).toHaveBeenCalledWith('req_123', expect.objectContaining({
      answer: expect.objectContaining({ usedRetrievedCode: false, hasCodeContext: false }),
    }));
  });

  it('adds the release status note when it rebuilds context', async () => {
    mocks.getStreamSession.mockResolvedValue({
      requestId: 'req_123',
      login: 'alice',
      repo: 'owner/repo',
      indexKey: 'owner/repo',
      question: 'What is the latest version?',
      lastSeq: 1,
      partialAnswer: 'partial ',
    });
    mocks.countRepoChunks.mockResolvedValue(5);
    mocks.classifyQuery.mockReturnValue({ category: 'changes', typeFilter: ['release'] });
    mocks.hybridSearch.mockResolvedValue([{
      chunk: {
        id: 'r',
        content: 'Release v2.0.0-canary.1',
        metadata: { repo: 'public:1', type: 'release', title: 'Release', githubUrl: '', releaseName: 'v2.0.0-canary.1', tags: ['prerelease'] },
      },
      score: 1,
    }]);

    const req = createMockReq({ requestId: 'req_123', lastSeq: 1 });
    const res = createMockRes();

    await handler(req as never, res as never);

    expect(mocks.generateAnswerStream.mock.calls[0][3]).toContain('[Release status]');
  });

  it('returns 404 when the requested stream session is missing', async () => {
    mocks.getStreamSession.mockResolvedValue(null);

    const req = createMockReq({ requestId: 'req_missing', lastSeq: 0 });
    const res = createMockRes();

    await handler(req as never, res as never);

    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error: 'Stream session not found or expired' });
  });

  it('rejects stale resume checkpoints when the client is ahead of the stored progress', async () => {
    mocks.getStreamSession.mockResolvedValue({
      requestId: 'req_123',
      login: 'alice',
      repo: 'owner/repo',
      indexKey: 'owner/repo',
      question: 'Where is retryHandler defined?',
      lastSeq: 2,
      partialAnswer: 'partial ',
      contextText: 'stored context',
      contextPrefix: 'stored prefix',
      sources: [{ type: 'issue', title: 'Source', url: 'https://github.com/owner/repo/issues/1' }],
    });

    const req = createMockReq({ requestId: 'req_123', lastSeq: 5 });
    const res = createMockRes();

    await handler(req as never, res as never);

    expect(res.statusCode).toBe(409);
    expect(res.body).toEqual({ error: 'Resume checkpoint is stale. Please retry the question.' });
    expect(mocks.generateAnswerStreamFromContext).not.toHaveBeenCalled();
  });

  it('rejects snapshot-backed resume without a token, since repo access cannot be verified', async () => {
    mocks.authenticateRequest.mockResolvedValue({
      authenticated: true,
      login: 'alice',
      token: null,
    });
    mocks.getStreamSession.mockResolvedValue({
      requestId: 'req_123',
      login: 'alice',
      repo: 'owner/repo',
      indexKey: 'owner/repo',
      question: 'Where is retryHandler defined?',
      lastSeq: 2,
      partialAnswer: 'partial ',
      contextText: 'stored context',
      contextPrefix: 'stored prefix',
      sources: [{ type: 'issue', title: 'Source', url: 'https://github.com/owner/repo/issues/1' }],
    });

    const req = createMockReq({ requestId: 'req_123', lastSeq: 2 });
    const res = createMockRes();

    await handler(req as never, res as never);

    expect(res.statusCode).toBe(401);
    expect(mocks.generateAnswerStreamFromContext).not.toHaveBeenCalled();
    expect(mocks.codeFetchStage).not.toHaveBeenCalled();
  });

  it.each(['private:42', undefined])('does not replay a snapshot stored for another repo identity (%s)', async (indexKey) => {
    mocks.getStreamSession.mockResolvedValue({
      requestId: 'req_123', login: 'alice', repo: 'org/product', indexKey, question: 'q',
      createdAt: Date.now(), lastSeq: 0, partialAnswer: '', contextText: 'private context', sources: [],
    });
    mocks.checkRepoAccess.mockResolvedValue({ allowed: true, repo: 'org/product', indexKey: 'public:99' });
    const res = createMockRes();

    await handler(createMockReq({ requestId: 'req_123', lastSeq: 0 }) as never, res as never);

    expect(res.statusCode).toBe(404);
    expect(res.writes).toEqual([]);
    expect(mocks.generateAnswerStreamFromContext).not.toHaveBeenCalled();
  });

  it('does not replay a stored snapshot after repo access is revoked', async () => {
    mocks.getStreamSession.mockResolvedValue({
      requestId: 'req_resume_123', login: 'alice', repo: 'org/secret', question: 'q',
      createdAt: Date.now(), lastSeq: 0, partialAnswer: '', contextText: 'private context', sources: [],
    });
    mocks.checkRepoAccess.mockResolvedValue({ allowed: false, status: 404, error: 'denied' });
    const res = createMockRes();

    await handler(createMockReq({ requestId: 'req_resume_123', lastSeq: 0 }) as never, res as never);

    expect(res.statusCode).toBe(404);
    expect(res.writes).toEqual([]);
    expect(mocks.generateAnswerStreamFromContext).not.toHaveBeenCalled();
  });
});
