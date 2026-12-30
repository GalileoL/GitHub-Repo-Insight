import { useState, useCallback, useEffect, useRef } from 'react';
import { useMutation } from '@tanstack/react-query';
import { askRepoStream, submitEvalFeedback } from '../api/rag';
import { ASK_CACHE_PREFIX, removeStoredByPrefix } from '../../../utils/private-storage';
import { useAskHistory } from './useAskHistory';
import type { Source } from '../types';

export type StreamStatus = 'idle' | 'connecting' | 'streaming' | 'reconnecting' | 'done' | 'cancelled' | 'error';

/** `login` keeps one user's private answers away from the next user of the same browser. */
export function useAskRepo(repo: string, login: string) {
  const [streamingAnswer, setStreamingAnswer] = useState('');
  const [previousAnswer, setPreviousAnswer] = useState<string | null>(null);
  const [sources, setSources] = useState<Source[]>([]);
  const [streamStatus, setStreamStatus] = useState<StreamStatus>('idle');
  const [streamError, setStreamError] = useState<string | null>(null);

  const cachePrefix = `${ASK_CACHE_PREFIX}${login}:${repo}:`;
  const makeCacheKey = (question: string) => `${cachePrefix}${question}`;

  const clearRepoAnswerCache = useCallback(() => removeStoredByPrefix([cachePrefix]), [cachePrefix]);

  const getCachedAnswer = (question: string) => {
    try {
      const key = makeCacheKey(question);
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { answer: string; sources: Source[]; ts: number };
      const age = Date.now() - parsed.ts;
      const maxAge = 1000 * 60 * 60 * 12; // 12h
      if (age > maxAge) {
        localStorage.removeItem(key);
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  };

  const setCachedAnswer = (question: string, answer: string, sources: Source[]) => {
    try {
      const key = makeCacheKey(question);
      localStorage.setItem(key, JSON.stringify({ answer, sources, ts: Date.now() }));
    } catch {
      // ignore
    }
  };
  const answerRef = useRef('');
  const sourcesRef = useRef<Source[]>([]);
  const deltaBufferRef = useRef('');
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef<string | null>(null);
  const lastSeqRef = useRef<number>(0);
  const isResumingRef = useRef(false);
  const streamCompletedRef = useRef(false);
  const retryCountRef = useRef(0);
  // Bumped when the panel moves on to another answer; callbacks of older streams are then ignored.
  const viewRef = useRef(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { history, addEntry, updateEntry, clearHistory } = useAskHistory(repo, login);

  // Signing out unmounts this hook; a stream left running would store its answer afterwards.
  useEffect(() => () => {
    abortControllerRef.current?.abort();
    if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
  }, []);

  const clearAllHistory = useCallback(() => {
    clearHistory();
    clearRepoAnswerCache();
  }, [clearHistory, clearRepoAnswerCache]);

  const flushBufferedDeltas = useCallback(() => {
    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }

    if (!deltaBufferRef.current) return;

    const buffered = deltaBufferRef.current;
    deltaBufferRef.current = '';
    answerRef.current += buffered;
    setStreamingAnswer((prev) => prev + buffered);
  }, []);

  const mutation = useMutation<void, Error, string>({
    // Fail at once when offline. A paused ask would run later and replace whatever is shown by then.
    networkMode: 'always',
    mutationFn: async (question: string) => {
      const view = ++viewRef.current;
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
      deltaBufferRef.current = '';

      // If we've recently asked the same question, return cached answer.
      const cached = getCachedAnswer(question);
      if (cached) {
        setPreviousAnswer(null);
        setStreamingAnswer(cached.answer);
        setSources(cached.sources);
        setStreamStatus('done');
        setStreamError(null);
        streamCompletedRef.current = true;
        answerRef.current = cached.answer;
        sourcesRef.current = cached.sources;
        requestIdRef.current = null;
        lastSeqRef.current = 0;
        isResumingRef.current = false;
        retryCountRef.current = 0;
        return;
      }

      // Reset state
      setPreviousAnswer(null);
      setStreamingAnswer('');
      setSources([]);
      setStreamStatus('idle');
      setStreamError(null);
      streamCompletedRef.current = false;
      answerRef.current = '';
      sourcesRef.current = [];
      
      const controller = new AbortController();
      abortControllerRef.current = controller;

      try {
        await askRepoStream(
          repo,
          question,
          undefined,
          {
            signal: controller.signal,
            onDelta: (delta, seq) => {
              if (view !== viewRef.current) return;
              if (typeof seq === 'number') {
                lastSeqRef.current = seq;
              }

              // Buffer delta updates to reduce render churn on fast streams.
              deltaBufferRef.current += delta;
              if (!flushTimerRef.current) {
                flushTimerRef.current = setTimeout(() => {
                  flushBufferedDeltas();
                }, 50);
              }
            },
            onSources: (newSources) => {
              if (view !== viewRef.current) return;
              sourcesRef.current = newSources;
              setSources(newSources);
            },
            onError: (error) => {
              if (view !== viewRef.current) return;
              setStreamError(error);
              setStreamStatus('error');
            },
            onStatus: (status) => {
              if (view !== viewRef.current) return;
              // Whoever aborted this stream has already set the status to show.
              if (controller.signal.aborted) return;
              // When resuming, keep the UI in "reconnecting" until the connection stabilizes
              if (status === 'connecting' && isResumingRef.current) {
                setStreamStatus('reconnecting');
                return;
              }
              if (status === 'done') {
                streamCompletedRef.current = true;
              }
              setStreamStatus(status);
            },
            onMetrics: (metrics) => {
              if (view !== viewRef.current) return;
              requestIdRef.current = metrics.requestId;
              if (typeof metrics.chunkCount === 'number' && metrics.chunkCount > lastSeqRef.current) {
                lastSeqRef.current = metrics.chunkCount;
              }
            },
          },
        );
        flushBufferedDeltas();
        // Cache the fully streamed answer for quick re-use
        if (answerRef.current && streamCompletedRef.current && !controller.signal.aborted && view === viewRef.current) {
          addEntry({
            question,
            answer: answerRef.current,
            sources: sourcesRef.current,
            timestamp: Date.now(),
          });
          setCachedAnswer(question, answerRef.current, sourcesRef.current);
        }
      } finally {
        flushBufferedDeltas();
        if (abortControllerRef.current === controller) abortControllerRef.current = null;
      }
    },
  });

  /** Abort the ongoing stream and preserve the partial answer */
  const cancel = useCallback(() => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }

    flushBufferedDeltas();

    isResumingRef.current = false;
    setStreamStatus('cancelled');
  }, [flushBufferedDeltas]);

  /** Retry streaming the same answer from where it left off (partial recovery) */
  const retry = useCallback(async () => {
    if (!mutation.variables) return;

    flushBufferedDeltas();

    // Store the current answer so we can show a diff when retry completes.
    setPreviousAnswer(answerRef.current);

    // Clear any pending retry timer
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }

    // Reset retry counter when user manually triggers retry
    retryCountRef.current = 0;

    if (requestIdRef.current) {
      void submitEvalFeedback(requestIdRef.current, { userRetried: true }).catch(() => {});
    }

    // If we have an active request ID, try resuming the previous stream
    if (requestIdRef.current) {
      // Start a new abort controller for the resumed stream
      const view = ++viewRef.current;
      abortControllerRef.current = new AbortController();
      setStreamError(null);
      setStreamStatus('reconnecting');

      const performResume = async () => {
        isResumingRef.current = true;
        try {
          await askRepoStream(repo, mutation.variables, undefined, {
            signal: abortControllerRef.current?.signal,
            requestId: requestIdRef.current!,
            lastSeq: lastSeqRef.current,
            resume: true,
            onDelta: (delta, seq) => {
              if (view !== viewRef.current) return;
              if (typeof seq === 'number') {
                lastSeqRef.current = seq;
              }

              deltaBufferRef.current += delta;
              if (!flushTimerRef.current) {
                flushTimerRef.current = setTimeout(() => {
                  flushBufferedDeltas();
                }, 50);
              }
            },
            onSources: (newSources) => {
              if (view !== viewRef.current) return;
              sourcesRef.current = newSources;
              setSources(newSources);
            },
            onError: (error) => {
              if (view !== viewRef.current) return;
              setStreamError(error);
              setStreamStatus('error');
            },
            onStatus: (status) => {
              if (view !== viewRef.current) return;
              if (status === 'done') {
                streamCompletedRef.current = true;
              }
              setStreamStatus(status);
            },
            onMetrics: (metrics) => {
              if (view !== viewRef.current) return;
              requestIdRef.current = metrics.requestId;
              if (typeof metrics.chunkCount === 'number' && metrics.chunkCount > lastSeqRef.current) {
                lastSeqRef.current = metrics.chunkCount;
              }
            },
          });
        } catch (err) {
          if (view !== viewRef.current) return;
          const message = err instanceof Error ? err.message : String(err);
          const retryable = /failed to fetch|network|timeout|connection|abort/i.test(message);
          const sessionGone = /session not found|not found or expired|checkpoint is stale/i.test(message);
          if (sessionGone) {
            // Session expired or was never stored — fall back to a fresh ask
            requestIdRef.current = null;
            setStreamError(null);
            mutation.mutate(mutation.variables!);
          } else if (retryable && retryCountRef.current < 3) {
            retryCountRef.current += 1;
            const delay = 1000 * Math.pow(2, retryCountRef.current - 1);
            setStreamStatus('reconnecting');
            retryTimerRef.current = setTimeout(performResume, delay);
          } else {
            setStreamError(message);
            setStreamStatus('error');
          }
        } finally {
          if (view === viewRef.current) isResumingRef.current = false;
        }
      };

      await performResume();
      return;
    }

    mutation.mutate(mutation.variables);
  }, [flushBufferedDeltas, mutation, repo]);

  /** Show a cached history entry directly without making an API call */
  const showCached = useCallback(
    (entry: { answer: string; sources: Source[] }) => {
      viewRef.current += 1;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
      deltaBufferRef.current = '';
      mutation.reset();
      setPreviousAnswer(null);
      setStreamingAnswer(entry.answer);
      setSources(entry.sources);
      setStreamStatus('done');
      setStreamError(null);
      streamCompletedRef.current = true;
      answerRef.current = entry.answer;
      sourcesRef.current = entry.sources;
      requestIdRef.current = null;
      lastSeqRef.current = 0;
      isResumingRef.current = false;
      retryCountRef.current = 0;
    },
    [mutation],
  );

  const reset = useCallback(() => {
    viewRef.current += 1;
    deltaBufferRef.current = '';
    setStreamingAnswer('');
    setSources([]);
    setStreamStatus('idle');
    setStreamError(null);
    streamCompletedRef.current = false;
    answerRef.current = '';
    sourcesRef.current = [];
    requestIdRef.current = null;
    lastSeqRef.current = 0;
    isResumingRef.current = false;
    retryCountRef.current = 0;
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    mutation.reset();
  }, [mutation]);

  const setAnswer = useCallback((text: string) => {
    answerRef.current = text;
    setStreamingAnswer(text);
  }, []);

  const sendFeedback = useCallback((kind: 'thumbsUp' | 'thumbsDown') => {
    if (!requestIdRef.current) return;
    void submitEvalFeedback(requestIdRef.current, {
      thumbsUp: kind === 'thumbsUp',
      thumbsDown: kind === 'thumbsDown',
    }).catch(() => {});
  }, []);

  const getRequestId = useCallback(() => requestIdRef.current, []);

  return {
    ask: mutation.mutate,
    showCached,
    streamingAnswer,
    previousAnswer,
    sources,
    streamStatus,
    streamError,
    cancel,
    retry,
    setAnswer,
    isStreaming: streamStatus === 'streaming' || streamStatus === 'connecting',
    isPending: mutation.isPending,
    isError: mutation.isError || streamStatus === 'error',
    error: mutation.error,
    isSuccess: streamStatus === 'done',
    reset,
    history,
    updateEntry,
    clearHistory: clearAllHistory,
    getRequestId,
    sendThumbsUp: () => sendFeedback('thumbsUp'),
    sendThumbsDown: () => sendFeedback('thumbsDown'),
  };
}
