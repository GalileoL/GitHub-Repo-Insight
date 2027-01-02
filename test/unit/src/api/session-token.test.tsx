// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { githubApi } from '../../../../src/api/github';
import { retryQuery, SESSION_TOKEN_MESSAGE, SessionTokenError } from '../../../../src/api/session-token';
import { ErrorState } from '../../../../src/components/common/ErrorState';
import { askRepoStream, fetchIngestStatus } from '../../../../src/features/rag/api/rag';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const unavailable = (retryable = true) =>
  Response.json(
    { error: 'x', message: 'x', code: 'session_token_unavailable', retryable },
    { status: retryable ? 503 : 401 },
  );

const PRIVATE = { 'ask-history:alice:org/secret': '[]', 'private-data-owner': 'alice', 'repo-history': '[]' };

describe('a session whose token cannot be renewed', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    localStorage.clear();
    Object.entries(PRIVATE).forEach(([key, value]) => localStorage.setItem(key, value));
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** Runs a request to its end, including the waits between tries. */
  async function settle<T>(promise: Promise<T>) {
    const result = promise.then(
      (value) => ({ value, error: undefined }),
      (error: unknown) => ({ value: undefined, error }),
    );
    await vi.runAllTimersAsync();
    return result;
  }

  it('is retried with backoff and then succeeds', async () => {
    fetchMock
      .mockResolvedValueOnce(unavailable())
      .mockResolvedValueOnce(unavailable())
      .mockResolvedValueOnce(Response.json({ id: 1 }));
    const pending = githubApi.getRepo('org', 'secret');
    await vi.advanceTimersByTimeAsync(999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2000);

    expect(await pending).toEqual({ id: 1 });
  });

  it.each([
    ['a repository', () => githubApi.getRepo('org', 'secret')],
    ['a repository snapshot', () => githubApi.getRepoSnapshot('org', 'secret')],
    ['commit activity', () => githubApi.getCommitActivity('org', 'secret')],
    ['issue trends', () => githubApi.getMonthlyIssuePrCounts('org', 'secret')],
    ['the index status', () => fetchIngestStatus('org/secret')],
  ])('gives up on %s after four tries, storing and clearing nothing', async (_name, load) => {
    fetchMock.mockImplementation(async () => unavailable());

    const { error } = await settle<unknown>(load());

    expect(error).toBeInstanceOf(SessionTokenError);
    expect((error as Error).message).toBe(SESSION_TOKEN_MESSAGE);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect({ ...localStorage }).toEqual(PRIVATE);
  });

  it('stops retrying when the requests themselves are slow', async () => {
    fetchMock.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(unavailable()), 10_000)));

    const { error } = await settle(githubApi.getRepo('org', 'secret'));

    expect(error).toBeInstanceOf(SessionTokenError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('is not retried when GitHub will not renew the session', async () => {
    fetchMock.mockImplementation(async () => unavailable(false));

    const { error } = await settle(githubApi.getMonthlyIssuePrCounts('org', 'secret'));

    expect(error).toBeInstanceOf(SessionTokenError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('is not retried again by the query layer', () => {
    expect(retryQuery(0, new SessionTokenError())).toBe(false);
    expect(retryQuery(0, new Error('other'))).toBe(true);
    expect(retryQuery(1, new Error('other'))).toBe(false);
  });

  it.each([false, true])('is reported by the answer stream (resume: %s)', async (resume) => {
    fetchMock.mockImplementation(async () => unavailable());
    const onError = vi.fn();

    await settle(askRepoStream('org/secret', 'q', undefined, { resume, requestId: 'r', lastSeq: 2, onError }));

    expect(onError).toHaveBeenCalledWith(SESSION_TOKEN_MESSAGE);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls[0][0]).toBe(resume ? '/api/rag/resume' : '/api/rag/ask');
  });

  it('stops retrying an answer that is cancelled', async () => {
    fetchMock.mockImplementation(async () => unavailable());
    const controller = new AbortController();
    const onStatus = vi.fn();
    const stream = askRepoStream('org/secret', 'q', undefined, { signal: controller.signal, onStatus });
    await vi.advanceTimersByTimeAsync(500);

    controller.abort();
    await settle(stream);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onStatus).toHaveBeenLastCalledWith('cancelled');
  });

  it('offers a way to sign in again', async () => {
    const container = document.createElement('div');
    const root = createRoot(container);

    await act(async () => root.render(<ErrorState message={SESSION_TOKEN_MESSAGE} />));

    expect(container.textContent).toContain(SESSION_TOKEN_MESSAGE);
    expect(container.querySelector('a[href^="/api/auth/start?returnTo="]')?.textContent).toBe('Sign in again');
    act(() => root.unmount());
  });
});
