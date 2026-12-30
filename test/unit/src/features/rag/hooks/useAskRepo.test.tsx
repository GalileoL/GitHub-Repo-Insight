// @vitest-environment jsdom

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { mockAskRepoStream, mockSubmitEvalFeedback } = vi.hoisted(() => ({
  mockAskRepoStream: vi.fn(),
  mockSubmitEvalFeedback: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../../../../src/features/rag/api/rag.js', () => ({
  askRepoStream: mockAskRepoStream,
  submitEvalFeedback: mockSubmitEvalFeedback,
}));

import { clearPrivateStorage } from '../../../../../../src/utils/private-storage.js';
import { useAskRepo } from '../../../../../../src/features/rag/hooks/useAskRepo.js';

type HookApi = ReturnType<typeof useAskRepo>;

async function flush(): Promise<void> {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('useAskRepo requestId lifecycle', () => {
  let container: HTMLDivElement;
  let root: Root;
  let queryClient: QueryClient;
  let api: HookApi | null;

  beforeEach(async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    api = null;
    localStorage.clear();
    vi.clearAllMocks();

    function Harness() {
      api = useAskRepo('owner/repo', 'alice');
      return null;
    }

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <Harness />
        </QueryClientProvider>,
      );
      await flush();
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
      await flush();
    });
    queryClient.clear();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('clears the live requestId when showing a cached history answer', async () => {
    mockAskRepoStream.mockImplementation(async (_repo, _question, _token, options) => {
      options.onMetrics?.({ requestId: 'req_live', startTime: Date.now() });
      options.onDelta?.('live answer', 1);
      options.onSources?.([]);
      options.onStatus?.('streaming');
      options.onStatus?.('done');
    });

    await act(async () => {
      api!.ask('Where is the code?');
      await flush();
    });

    expect(api!.getRequestId()).toBe('req_live');

    await act(async () => {
      api!.showCached({ answer: 'cached answer', sources: [] });
      await flush();
    });

    expect(api!.getRequestId()).toBeNull();

    await act(async () => {
      api!.sendThumbsUp();
      await flush();
    });

    expect(mockSubmitEvalFeedback).not.toHaveBeenCalled();
  });

  it('clears the previous requestId when a local cached answer short-circuits a repeat ask', async () => {
    mockAskRepoStream.mockImplementation(async (_repo, _question, _token, options) => {
      options.onMetrics?.({ requestId: 'req_live', startTime: Date.now() });
      options.onDelta?.('live answer', 1);
      options.onSources?.([]);
      options.onStatus?.('streaming');
      options.onStatus?.('done');
    });

    await act(async () => {
      api!.ask('Repeatable question');
      await flush();
    });

    expect(api!.getRequestId()).toBe('req_live');

    await act(async () => {
      api!.ask('Repeatable question');
      await flush();
    });

    expect(api!.getRequestId()).toBeNull();

    await act(async () => {
      api!.sendThumbsDown();
      await flush();
    });

    expect(mockAskRepoStream).toHaveBeenCalledTimes(1);
    expect(mockSubmitEvalFeedback).not.toHaveBeenCalled();
  });

  it('stores answers and history under the login and removes them on sign-out', async () => {
    mockAskRepoStream.mockImplementation(async (_repo, _question, _token, options) => {
      options.onDelta?.('private answer', 1);
      options.onSources?.([]);
      options.onStatus?.('done');
    });

    await act(async () => {
      api!.ask('Secret?');
      await flush();
    });

    const keys = Object.keys(localStorage);
    expect(keys).toContain('ask-history:alice:owner/repo');
    expect(keys).toContain('ask-cache:alice:owner/repo:Secret?');

    localStorage.setItem('theme-mode', 'dark');
    localStorage.setItem('rag-history:owner/repo', '[]');
    clearPrivateStorage();
    expect(Object.keys(localStorage)).toEqual(['theme-mode']);
  });

  it('does not store a history entry as the answer to the question it interrupted', async () => {
    let finish: () => void = () => {};
    mockAskRepoStream.mockImplementation(
      (_repo, _question, _token, options) =>
        new Promise<void>((resolve) => {
          options.onDelta?.('partial', 1);
          finish = resolve;
        }),
    );

    await act(async () => {
      api!.ask('New question');
      await flush();
    });
    await act(async () => {
      api!.showCached({ answer: 'old answer', sources: [] });
      finish();
      await flush();
    });

    expect(api!.streamingAnswer).toBe('old answer');
    expect(Object.keys(localStorage).filter((key) => key.startsWith('ask-'))).toEqual([]);
  });

  it('ignores late callbacks of a resumed stream after a history entry is opened', async () => {
    type Options = { onStatus?: (s: string) => void; onMetrics?: (m: object) => void; onDelta?: (d: string, seq: number) => void };
    let resumed: Options = {};
    mockAskRepoStream
      .mockImplementationOnce(async (_repo, _question, _token, options: Options) => {
        options.onMetrics?.({ requestId: 'req_old', startTime: 0 });
        options.onStatus?.('cancelled');
      })
      .mockImplementationOnce((_repo, _question, _token, options: Options) => {
        resumed = options;
        return new Promise(() => {});
      });

    await act(async () => {
      api!.ask('Interrupted');
      await flush();
    });
    await act(async () => {
      void api!.retry();
      await flush();
    });
    await act(async () => {
      api!.showCached({ answer: 'old answer', sources: [] });
      resumed.onDelta?.(' late', 9);
      resumed.onStatus?.('cancelled');
      resumed.onMetrics?.({ requestId: 'req_old', startTime: 0 });
      await flush();
    });

    expect(api!.streamStatus).toBe('done');
    expect(api!.streamingAnswer).toBe('old answer');
    expect(api!.getRequestId()).toBeNull();
  });

  it('drops a pending automatic retry when a cached question is asked', async () => {
    const answer = async (_repo: string, _question: string, _token: unknown, options: { onDelta?: (d: string, n: number) => void; onStatus?: (s: string) => void; onMetrics?: (m: object) => void }) => {
      options.onMetrics?.({ requestId: 'req_1', startTime: 0 });
      options.onDelta?.('cached answer', 1);
      options.onStatus?.('done');
    };
    mockAskRepoStream.mockImplementation(answer);
    await act(async () => {
      api!.ask('Cached');
      await flush();
    });
    await act(async () => {
      api!.ask('Other');
      await flush();
    });

    mockAskRepoStream.mockRejectedValue(new Error('network'));
    await act(async () => {
      await api!.retry();
    });
    expect(api!.streamStatus).toBe('reconnecting');
    const calls = mockAskRepoStream.mock.calls.length;

    await act(async () => {
      api!.ask('Cached');
      await new Promise((resolve) => setTimeout(resolve, 1100));
    });

    expect(mockAskRepoStream).toHaveBeenCalledTimes(calls);
    expect(api!.streamStatus).toBe('done');
    expect(api!.streamingAnswer).toBe('cached answer');
  });

  it('drops text still buffered from the previous answer when a new question is asked', async () => {
    mockAskRepoStream.mockImplementation((_repo, question, _token, options) => {
      if (question === 'First') options.onDelta?.('leftover', 1);
      return new Promise(() => {});
    });

    await act(async () => {
      api!.ask('First');
      await flush();
      api!.ask('Second');
      await new Promise((resolve) => setTimeout(resolve, 80));
    });

    expect(api!.streamingAnswer).toBe('');
  });

  it('aborts a running stream on unmount', async () => {
    let signal: AbortSignal | undefined;
    mockAskRepoStream.mockImplementation((_repo, _question, _token, options) => {
      signal = options.signal;
      return new Promise(() => {});
    });

    await act(async () => {
      api!.ask('Secret?');
      await flush();
    });
    expect(signal?.aborted).toBe(false);

    await act(async () => {
      root.render(null);
      await flush();
    });
    expect(signal?.aborted).toBe(true);
  });

  it('does not reuse an answer for a question that only shares a hash', async () => {
    mockAskRepoStream.mockImplementation(async (_repo, question, _token, options) => {
      options.onDelta?.(`answer to ${question}`, 1);
      options.onStatus?.('done');
    });

    for (const question of ['Where is Aa?', 'Where is BB?']) {
      await act(async () => {
        api!.ask(question);
        await flush();
      });
    }

    expect(api!.streamingAnswer).toBe('answer to Where is BB?');
  });
});
