import { useState } from 'react';
import { fetchWithTokenRetry } from '../../../api/session-token';
import { SignInAgain } from '../../../components/common/SignInAgain';
import { useAskRepo } from '../hooks/useAskRepo';
import { useIngestStatus, useIngestRepo } from '../hooks/useIngestStatus';
import { useAuthStore } from '../../../store/auth';
import SuggestedQuestions from './SuggestedQuestions';
import AnswerCard from './AnswerCard';
import SourceList from './SourceList';
import type { AskHistoryEntry } from '../hooks/useAskHistory';

interface AskRepoPanelProps {
  owner: string;
  repo: string;
}

/** Remounts per user and repo, so answers and history never carry over between them. */
export default function AskRepoPanel(props: AskRepoPanelProps) {
  const login = useAuthStore((s) => s.user?.login);
  return <AskRepoPanelContent key={`${login ?? ''}:${props.owner}/${props.repo}`} {...props} />;
}

function AskRepoPanelContent({ owner, repo }: AskRepoPanelProps) {
  const fullRepo = `${owner}/${repo}`;
  const [question, setQuestion] = useState('');

  const user = useAuthStore((s) => s.user);
  const isLoggedIn = !!user;

  const status = useIngestStatus(fullRepo, user?.login);
  const ingest = useIngestRepo(fullRepo);
  const ask = useAskRepo(fullRepo, user?.login ?? '');
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  const [isSharing, setIsSharing] = useState(false);

  const isIndexed = status.data?.indexed ?? false;
  const isIngesting = ingest.isPending;
  const isAsking = ask.isPending || ask.isStreaming;

  const handleAsk = (q?: string) => {
    const text = q ?? question;
    if (!text.trim()) return;
    setQuestion(text);
    // Clear share state from previous question
    setShareUrl(null);
    setShareError(null);
    ask.ask(text);
  };

  const handleClear = () => {
    setQuestion('');
    setShareUrl(null);
    setShareError(null);
    ask.reset();
  };

  const handleShare = async () => {
    if (!ask.streamingAnswer) return;
    setShareError(null);
    setIsSharing(true);
    try {
      const res = await fetchWithTokenRetry('/api/rag/share', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          repo: fullRepo,
          question,
          answer: ask.streamingAnswer,
          sources: ask.sources,
          requestId: ask.getRequestId(),
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? 'Failed to create share link');
      }

      const data = await res.json();
      const url = window.location.origin + data.url;
      setShareUrl(url);
      // Persist share URL to history entry
      ask.updateEntry(question, { shareUrl: url });
    } catch (err) {
      setShareError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSharing(false);
    }
  };

  const [isComposing, setIsComposing] = useState(false);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey && !isComposing) {
      e.preventDefault();
      handleAsk();
    }
  };

  const header = (
    <header>
      <h1 className="text-[28px] leading-9 font-medium text-text-primary">Ask Repo</h1>
      <p className="mt-1 text-[15px] leading-6 text-text-secondary">
        Answers about <span className="break-words text-text-primary">{fullRepo}</span> drawn from its README, code, issues, pull requests, releases and commits
      </p>
    </header>
  );

  // Loading state for initial status check
  if (isLoggedIn && status.isPending) {
    return (
      <div className="space-y-8">
        {header}
        <p className="text-sm text-text-muted" role="status">Checking the index</p>
      </div>
    );
  }

  if (status.isError) {
    return (
      <div className="space-y-8">
        {header}
        <Notice
          title="The index status could not be loaded"
          body={status.error instanceof Error ? status.error.message : 'Try again in a moment'}
        >
          <button onClick={() => status.refetch()} className="btn btn-secondary">
            Try again
          </button>
          <div><SignInAgain message={status.error?.message ?? ''} /></div>
        </Notice>
      </div>
    );
  }

  // Login gate
  if (!isLoggedIn) {
    const returnTo = encodeURIComponent(window.location.pathname + window.location.search);
    const oauthUrl = `/api/auth/start?returnTo=${returnTo}`;

    return (
      <div className="space-y-8">
        {header}
        <Notice title="Sign in to ask questions" body="Asking needs a GitHub account. The dashboard stays open to everyone.">
          <a href={oauthUrl} className="btn btn-primary">
            Sign in with GitHub
          </a>
        </Notice>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {header}

      {/* Not indexed — show index prompt */}
      {!isIndexed && (
        <Notice
          title="This repository is not indexed yet"
          body="Indexing reads the README, code, issues, pull requests, releases and recent commits, so questions can be answered from them."
        >
          <button onClick={() => ingest.mutate()} disabled={isIngesting} className="btn btn-primary">
            {isIngesting ? 'Indexing' : 'Index repository'}
          </button>
          {ingest.isError && (
            <>
              <p className="mt-3 text-sm text-danger" role="alert">{ingest.error.message}</p>
              <SignInAgain message={ingest.error.message} />
            </>
          )}
          {ingest.isSuccess && (
            <p className="mt-3 text-sm text-accent" role="status">
              Indexed {ingest.data.chunksIndexed.toLocaleString('en-US')} chunks
            </p>
          )}
        </Notice>
      )}

      {/* Indexed — show question UI */}
      {isIndexed && (
        <>
          <div>
            <div className="flex h-12 items-center gap-1 rounded-xl border border-border-strong bg-bg-surface p-1 transition-colors focus-within:border-accent">
              <input
                type="text"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={handleKeyDown}
                onCompositionStart={() => setIsComposing(true)}
                onCompositionEnd={() => setIsComposing(false)}
                placeholder="Ask a question"
                aria-label="Question"
                disabled={isAsking}
                className="h-full min-w-0 flex-1 bg-transparent px-3 text-base text-text-primary outline-none placeholder:text-text-muted disabled:text-text-muted"
              />
              {ask.streamingAnswer && !isAsking && (
                <button onClick={handleClear} className="btn-quiet h-full px-3" title="Clear and start over">
                  Clear
                </button>
              )}
              <button
                onClick={() => handleAsk()}
                disabled={isAsking || !question.trim()}
                className="btn btn-primary h-full"
              >
                {isAsking ? 'Asking' : 'Ask'}
              </button>
            </div>

            <div className="mt-2 flex h-8 items-center justify-between text-[13px] text-text-muted">
              <span className="flex items-center gap-2 pl-1 tabular-nums">
                <span className="square bg-accent" />
                {(status.data?.chunkCount ?? 0).toLocaleString('en-US')} chunks indexed
              </span>
              <button onClick={() => ingest.mutate()} disabled={isIngesting} className="btn-quiet -mr-2">
                {isIngesting ? 'Re-indexing' : 'Re-index'}
              </button>
            </div>
          </div>

          {/* Suggested questions */}
          {!ask.streamingAnswer && !ask.isPending && !ask.isStreaming && (
            <section>
              <h2 className="mb-1 text-base font-medium text-text-primary">Questions to start with</h2>
              <SuggestedQuestions onSelect={(q) => handleAsk(q)} disabled={isAsking} />
            </section>
          )}

          {/* Error */}
          {ask.isError && (ask.streamError || ask.error?.message) && (
            <ErrorNote message={ask.streamError ?? ask.error?.message ?? ''} />
          )}

          {shareUrl && (
            <div className="panel p-5">
              <p className="text-sm text-text-primary">Anyone with this link can read the answer</p>
              <div className="mt-3 flex items-center gap-2">
                <input
                  readOnly
                  value={shareUrl}
                  aria-label="Share link"
                  className="h-9 min-w-0 flex-1 rounded-lg border border-border-default bg-bg-primary px-3 font-mono text-[13px] text-text-secondary"
                />
                <button onClick={() => navigator.clipboard.writeText(shareUrl)} className="btn btn-secondary">
                  Copy
                </button>
              </div>
            </div>
          )}
          {isSharing && <p className="text-sm text-text-muted" role="status">Creating a share link</p>}
          {shareError && <ErrorNote message={shareError} />}

          {/* Answer + sources */}
          {(ask.isPending || ask.isStreaming || ask.streamingAnswer) && (
            <div className="space-y-4">
              <AnswerCard
                answer={ask.streamingAnswer}
                previousAnswer={ask.previousAnswer}
                isLoading={ask.isPending && !ask.streamingAnswer}
                streamStatus={ask.streamStatus}
                onCancel={ask.cancel}
                onRetry={ask.retry}
                onShare={!isSharing ? handleShare : undefined}
                onEdit={ask.setAnswer}
                onThumbsUp={ask.sendThumbsUp}
                onThumbsDown={ask.sendThumbsDown}
              />
              {ask.sources.length > 0 && <SourceList sources={ask.sources} />}
              {ask.streamStatus === 'cancelled' && ask.streamError && <ErrorNote message={ask.streamError} />}
            </div>
          )}

          {/* History */}
          {ask.history.length > 0 && (
            <HistorySection
              history={ask.history}
              onSelect={(entry) => {
                setQuestion(entry.question);
                setShareUrl(entry.shareUrl ?? null);
                setShareError(null);
                ask.showCached(entry);
              }}
              onClear={ask.clearHistory}
            />
          )}
        </>
      )}
    </div>
  );
}

function Notice({ title, body, children }: { title: string; body: string; children: React.ReactNode }) {
  return (
    <div className="panel p-6">
      <h2 className="text-base font-medium text-text-primary">{title}</h2>
      <p className="mt-1 mb-5 max-w-lg text-sm leading-6 text-text-secondary">{body}</p>
      {children}
    </div>
  );
}

function ErrorNote({ message }: { message: string }) {
  return (
    <div className="rounded-lg border border-danger/40 px-4 py-3 text-sm leading-5 break-words text-danger" role="alert">
      <p>{message}</p>
      <SignInAgain message={message} />
    </div>
  );
}

function HistorySection({
  history,
  onSelect,
  onClear,
}: {
  history: AskHistoryEntry[];
  onSelect: (entry: AskHistoryEntry) => void;
  onClear: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const items = expanded ? history : history.slice(0, 3);

  return (
    <section>
      <div className="mb-1 flex h-8 items-center justify-between">
        <h2 className="text-base font-medium text-text-primary">Recent questions</h2>
        <button onClick={onClear} className="btn-quiet -mr-2">
          Clear
        </button>
      </div>
      <ul className="divide-y divide-border-default">
        {items.map((entry, i) => (
          <li key={`${entry.timestamp}-${i}`}>
            <button onClick={() => onSelect(entry)} className="group w-full py-3 text-left">
              <span className="flex items-baseline gap-3 text-sm leading-5">
                <span className="min-w-0 flex-1 truncate text-text-primary group-hover:underline">{entry.question}</span>
                {entry.shareUrl && <span className="shrink-0 text-xs text-text-muted">Shared</span>}
              </span>
              <span className="mt-1 line-clamp-2 text-[13px] leading-5 text-text-muted">
                {entry.answer.length > 160 ? `${entry.answer.slice(0, 160)}…` : entry.answer}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {history.length > 3 && (
        <button onClick={() => setExpanded((v) => !v)} className="btn-quiet mt-1 -ml-2">
          {expanded ? 'Show fewer' : `Show all ${history.length}`}
        </button>
      )}
    </section>
  );
}
