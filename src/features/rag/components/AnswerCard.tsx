import React, { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import type { StreamStatus } from '../hooks/useAskRepo';
import { diffWords } from 'diff';
import Prism from 'prismjs';
import { Check, Copy } from 'lucide-react';
import 'prismjs/components/prism-javascript';
import 'prismjs/components/prism-typescript';
import 'prismjs/components/prism-jsx';
import 'prismjs/components/prism-tsx';
import 'prismjs/components/prism-json';
import 'prismjs/components/prism-markdown';
import 'prismjs/components/prism-bash';
import { parseMarkdown, renderMarkdownInline } from '../../../utils/markdown-parser';
import type { MarkdownBlock } from '../../../utils/markdown-parser';

interface AnswerCardProps {
  answer: string;
  previousAnswer?: string | null;
  isLoading: boolean;
  streamStatus?: StreamStatus;
  onCancel?: () => void;
  onRetry?: () => void;
  onShare?: () => void;
  onEdit?: (answer: string) => void;
  onThumbsUp?: () => void;
  onThumbsDown?: () => void;
}

function renderDiffNodes(parts: Array<{ added?: boolean; removed?: boolean; value: string }>) {
  return parts.map((part, idx) => {
    const className = part.added
      ? 'text-accent'
      : part.removed
      ? 'text-danger line-through'
      : '';

    return (
      <span key={idx} className={className}>
        {part.value}
      </span>
    );
  });
}

export default function AnswerCard({
  answer,
  previousAnswer,
  isLoading,
  streamStatus = 'idle',
  onCancel,
  onRetry,
  onShare,
  onEdit,
  onThumbsUp,
  onThumbsDown,
}: AnswerCardProps) {
  const isStreaming = streamStatus === 'streaming' || streamStatus === 'connecting' || streamStatus === 'reconnecting';
  const [editing, setEditing] = useState(false);
  const [editedText, setEditedText] = useState('');

  // Keyboard shortcut: Escape cancels active streaming.
  useEffect(() => {
    if (!onCancel || !isStreaming) return;

    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onCancel();
      }
    };

    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [isStreaming, onCancel]);

  const blocks = useMemo(() => parseMarkdown(answer), [answer]);

  const shouldComputeDiff =
    !!previousAnswer &&
    previousAnswer !== answer &&
    previousAnswer.length < 12000 &&
    answer.length < 12000;

  const diffKey = shouldComputeDiff ? `${previousAnswer}\u0000${answer}` : null;
  const shouldComputeDiffOnMainThread = shouldComputeDiff && answer.length + (previousAnswer?.length ?? 0) < 6000;
  const [workerDiffResult, setWorkerDiffResult] = useState<{ key: string; nodes: React.ReactNode[] } | null>(null);
  const diffWorkerRef = useRef<Worker | null>(null);

  const diffNodes = useMemo(() => {
    if (!shouldComputeDiff || !previousAnswer || !diffKey) {
      return null;
    }

    if (shouldComputeDiffOnMainThread) {
      return renderDiffNodes(diffWords(previousAnswer, answer));
    }

    return workerDiffResult?.key === diffKey ? workerDiffResult.nodes : null;
  }, [answer, diffKey, previousAnswer, shouldComputeDiff, shouldComputeDiffOnMainThread, workerDiffResult]);

  useEffect(() => {
    if (!shouldComputeDiff || !previousAnswer || !diffKey || shouldComputeDiffOnMainThread) {
      return;
    }

    // For larger texts, offload diff computation to a Web Worker to avoid UI jank.
    if (!diffWorkerRef.current) {
      diffWorkerRef.current = new Worker(new URL('../../../workers/diffWorker.ts', import.meta.url), {
        type: 'module',
      });
    }

    const worker = diffWorkerRef.current;
    const onMessage = (event: MessageEvent) => {
      const diff = event.data as Array<{ added?: boolean; removed?: boolean; value: string }>;
      setWorkerDiffResult({ key: diffKey, nodes: renderDiffNodes(diff) });
    };

    worker.addEventListener('message', onMessage);
    worker.postMessage({ previous: previousAnswer, current: answer });

    return () => {
      worker.removeEventListener('message', onMessage);
    };
  }, [answer, diffKey, previousAnswer, shouldComputeDiff, shouldComputeDiffOnMainThread]);

  const downloadMarkdown = () => {
    const blob = new Blob([answer], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'answer.md';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const startEditing = () => {
    setEditedText(answer);
    setEditing(true);
  };
  const cancelEditing = () => {
    setEditing(false);
  };
  const saveEditing = () => {
    setEditing(false);
    onEdit?.(editedText);
  };

  if (isLoading && !answer) {
    return (
      <div className="panel p-5">
        <p className="mb-4 text-sm text-text-muted" role="status">
          {streamStatus === 'connecting'
            ? 'Connecting'
            : streamStatus === 'reconnecting'
            ? 'Reconnecting'
            : 'Reading the sources'}
        </p>
        <div className="animate-pulse space-y-3">
          <div className="h-3 w-full rounded-sm bg-bg-elevated" />
          <div className="h-3 w-5/6 rounded-sm bg-bg-elevated" />
          <div className="h-3 w-4/6 rounded-sm bg-bg-elevated" />
        </div>
      </div>
    );
  }

  if (streamStatus === 'cancelled') {
    return (
      <div className="panel p-5">
        <div className="mb-3 flex items-center gap-2">
          <span className="square bg-warning" />
          <h3 className="text-base font-medium text-text-primary">Answer stopped</h3>
          <span className="ml-auto text-[13px] text-text-muted tabular-nums">
            {answer.length.toLocaleString('en-US')} characters received
          </span>
        </div>
        <div className="max-h-64 overflow-y-auto text-sm leading-6 break-words text-text-secondary">
          {answer ? renderBlocks(blocks) : 'Nothing had arrived yet'}
        </div>
        {onRetry && (
          <button onClick={onRetry} className="btn btn-secondary mt-4">
            Try again
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="panel p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h3 className="flex h-8 items-center gap-2 text-base font-medium text-text-primary">
          Answer
          {isStreaming && (
            <span className="flex items-center gap-2 text-[13px] font-normal text-text-muted" role="status">
              <span className="square animate-pulse bg-accent" />
              Writing
            </span>
          )}
        </h3>
        <div className="-mx-2 flex flex-wrap items-center">
          {answer && (
            <>
              <button onClick={downloadMarkdown} className="btn-quiet">Download</button>
              {onShare && <button onClick={onShare} className="btn-quiet">Share</button>}
              {onEdit && !isStreaming && <button onClick={startEditing} className="btn-quiet">Edit</button>}
              {!isStreaming && onThumbsUp && <button onClick={onThumbsUp} className="btn-quiet">Helpful</button>}
              {!isStreaming && onThumbsDown && <button onClick={onThumbsDown} className="btn-quiet">Not helpful</button>}
            </>
          )}
          {onCancel && isStreaming && <button onClick={onCancel} className="btn-quiet">Stop</button>}
        </div>
      </div>

      {editing && (
        <div className="mb-4 space-y-2">
          <textarea
            value={editedText}
            onChange={(e) => setEditedText(e.target.value)}
            aria-label="Answer text"
            className="min-h-40 w-full resize-y rounded-lg border border-border-strong bg-bg-primary p-3 text-sm leading-6 text-text-primary outline-none focus:border-accent"
          />
          <div className="flex gap-2">
            <button
              onClick={saveEditing}
              className="btn btn-primary"
            >
              Save
            </button>
            <button
              onClick={cancelEditing}
              className="btn btn-secondary"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {diffNodes && (
        <div className="mb-4 rounded-lg border border-border-default p-4 text-[13px] leading-5">
          <div className="text-text-muted mb-2">Changes since the last attempt</div>
          <div className="whitespace-pre-wrap break-words">{diffNodes}</div>
        </div>
      )}
      {!diffNodes && previousAnswer && previousAnswer !== answer && (
        <div className="mb-4 rounded-lg border border-border-default p-4 text-[13px] leading-5">
          <div className="text-text-muted">This answer is too long to compare with the last one</div>
        </div>
      )}

      <div className="text-[15px] leading-6 break-words text-text-primary">
        {renderBlocks(blocks)}
        {isStreaming && (
          <span className="square ml-1 animate-pulse bg-accent" />
        )}
      </div>
    </div>
  );
}

function renderBlocks(blocks: MarkdownBlock[]): React.ReactNode[] {
  return blocks.map((block, idx) => {
    switch (block.type) {
      case 'heading': {
        const headingTags = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;
        const tag = headingTags[Math.max(0, Math.min(5, block.level - 1))];
        return React.createElement(
          tag,
          { key: idx, className: 'mt-6 mb-2 text-base font-medium text-text-primary first:mt-0' },
          renderMarkdownInline(block.content),
        );
      }
      case 'paragraph':
        return (
          <p key={idx} className="mb-3 last:mb-0">
            {renderMarkdownInline(block.content)}
          </p>
        );
      case 'code':
        return <CodeBlock key={idx} code={block.content} lang={block.lang} />;
      case 'blockquote':
        return (
          <div
            key={idx}
            className="my-4 border-l-2 border-border-strong pl-4 text-text-secondary"
          >
            {renderMarkdownInline(block.content)}
          </div>
        );
      case 'list': {
        const indentClasses = ['ml-0', 'ml-4', 'ml-8', 'ml-12', 'ml-16'];
        const indentLevel = Math.min(indentClasses.length - 1, Math.floor(block.level / 2));
        return (
          <div key={idx} className={`my-3 ${indentClasses[indentLevel]}`}>
            {renderList(block)}
          </div>
        );
      }
      case 'table':
        return (
          <div key={idx} className="overflow-x-auto my-4">
            <table className="min-w-full border-collapse text-sm">
              <thead>
                <tr>
                  {block.headers.map((header, hIdx) => (
                    <th
                      key={hIdx}
                      className="border-b border-border-strong py-2 pr-6 text-left font-medium text-text-secondary"
                    >
                      {renderMarkdownInline(header)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rIdx) => (
                  <tr key={rIdx}>
                    {row.map((cell, cIdx) => (
                      <td key={cIdx} className="border-b border-border-default py-2 pr-6 align-top">
                        {renderBlocks(parseMarkdown(cell))}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      default:
        return null;
    }
  });
}

function renderList(list: Extract<MarkdownBlock, { type: 'list' }>): React.ReactNode {
  const Component = list.ordered ? 'ol' : 'ul';

  const renderItem = (item: { content: string; blocks?: MarkdownBlock[] }, idx: number) => (
    <li key={idx} className="mb-1">
      {renderMarkdownInline(item.content)}
      {item.blocks && <div className="mt-1">{renderBlocks(item.blocks)}</div>}
    </li>
  );

  return (
    <Component className={`pl-5 marker:text-text-muted ${list.ordered ? 'list-decimal' : 'list-disc'}`}>
      {list.items.map(renderItem)}
    </Component>
  );
}

function CodeBlock({ code, lang }: { code: string; lang?: string }) {
  const [copied, setCopied] = useState(false);

  const prismLang = (lang || 'javascript').toLowerCase().trim();
  const highlighted = useMemo(() => {
    const grammar = Prism.languages[prismLang] || Prism.languages.javascript;
    try {
      return Prism.highlight(code, grammar, prismLang);
    } catch {
      return code;
    }
  }, [code, prismLang]);

  const handleCopy = useCallback(() => {
    navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }, [code]);

  return (
    <div className="my-4 overflow-hidden rounded-lg border border-border-default bg-bg-primary">
      <div className="flex items-center justify-between border-b border-border-default py-1 pr-2 pl-4">
        <span className="font-mono text-xs text-text-muted">{lang || 'code'}</span>
        <button
          onClick={handleCopy}
          className="btn-quiet"
        >
          {copied ? (
            <Check className="size-4" strokeWidth={1.5} aria-hidden="true" />
          ) : (
            <Copy className="size-4" strokeWidth={1.5} aria-hidden="true" />
          )}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto px-4 py-3 font-mono text-[13px] leading-5">
        <code
          className={`language-${prismLang}`}
          dangerouslySetInnerHTML={{ __html: highlighted }}
        />
      </pre>
    </div>
  );
}
