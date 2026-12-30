import { useState, useRef, useMemo } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ArrowUpRight,
  BookOpen,
  ChevronRight,
  CircleDot,
  File,
  FileCode,
  GitCommitHorizontal,
  GitPullRequest,
  Tag,
  type LucideIcon,
} from 'lucide-react';
import type { Source } from '../types';
import {
  compileAllowedOriginPatterns,
  getRuntimeAllowedOriginPatterns,
  isAllowedHttpUrlWithCompiledPatterns,
} from '../../../utils/url-safety';

const TYPES: Record<string, { label: string; icon: LucideIcon }> = {
  readme: { label: 'README', icon: BookOpen },
  issue: { label: 'Issue', icon: CircleDot },
  pr: { label: 'Pull request', icon: GitPullRequest },
  release: { label: 'Release', icon: Tag },
  commit: { label: 'Commits', icon: GitCommitHorizontal },
  code_summary: { label: 'Code summary', icon: FileCode },
};

interface SourceListProps {
  sources: Source[];
}

export default function SourceList({ sources }: SourceListProps) {
  const [open, setOpen] = useState(false);
  const compiledAllowedOriginPatterns = useMemo(
    () => compileAllowedOriginPatterns(getRuntimeAllowedOriginPatterns()),
    [],
  );

  const safeSources = useMemo(() => (Array.isArray(sources) ? sources : []), [sources]);

  const maxSourcesToShow = 500;
  const shouldTruncate = safeSources.length > maxSourcesToShow;

  const displaySources = useMemo(
    () => (shouldTruncate ? safeSources.slice(0, maxSourcesToShow) : safeSources),
    [safeSources, shouldTruncate],
  );

  const parentRef = useRef<HTMLDivElement | null>(null);

  // `useVirtualizer` returns functions that React Compiler cannot memoize, but this is okay for our usage.
  // eslint-disable-next-line react-hooks/incompatible-library
  const rowVirtualizer = useVirtualizer({
    count: displaySources.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 92,
    overscan: 5,
  });

  if (displaySources.length === 0) return null;

  return (
    <div className="panel">
      <button
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex h-12 w-full items-center gap-2 rounded-xl px-5 text-base font-medium text-text-primary"
      >
        Sources
        <span className="text-[13px] font-normal text-text-muted tabular-nums">{safeSources.length}</span>
        <ChevronRight
          className={`ml-auto size-4 text-text-muted transition-transform ${open ? 'rotate-90' : ''}`}
          strokeWidth={1.5}
          aria-hidden="true"
        />
      </button>

      {open && (
        <>
          {shouldTruncate && (
            <p className="px-5 pb-3 text-[13px] text-text-muted">
              Showing the first {maxSourcesToShow} of {safeSources.length.toLocaleString('en-US')}
            </p>
          )}

          <div ref={parentRef} className="max-h-96 overflow-y-auto rounded-b-xl">
            <div style={{ height: rowVirtualizer.getTotalSize(), position: 'relative' }}>
              {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                const source = displaySources[virtualRow.index];
                const isSafeUrl = isAllowedHttpUrlWithCompiledPatterns(source.url, compiledAllowedOriginPatterns);
                const rowClass = 'flex items-start gap-3 border-t border-border-default px-5 py-3';
                return (
                  <div
                    key={virtualRow.key}
                    ref={rowVirtualizer.measureElement}
                    data-index={virtualRow.index}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${virtualRow.start}px)`,
                    }}
                  >
                    {isSafeUrl ? (
                      <a
                        href={source.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={`group ${rowClass} -outline-offset-2 transition-colors hover:bg-bg-elevated`}
                      >
                        <SourceDetails source={source} number={virtualRow.index + 1} />
                        <ArrowUpRight
                          className="mt-0.5 size-4 shrink-0 text-text-muted"
                          strokeWidth={1.5}
                          aria-hidden="true"
                        />
                      </a>
                    ) : (
                      <div className={rowClass}>
                        <SourceDetails source={source} number={virtualRow.index + 1} blocked />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** The number matches the [Source N] marks in the answer. */
function SourceDetails({ source, number, blocked }: { source: Source; number: number; blocked?: boolean }) {
  const type = TYPES[source.type];
  const Icon = type?.icon ?? File;

  return (
    <>
      <span className="w-5 shrink-0 text-right font-mono text-xs leading-5 text-text-muted tabular-nums">{number}</span>
      <Icon className="mt-0.5 size-4 shrink-0 text-text-muted" strokeWidth={1.5} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm leading-5 text-text-primary group-hover:underline">{source.title}</div>
        <div className="mt-0.5 text-xs leading-4 text-text-muted">
          {type?.label ?? source.type}
          {source.issueNumber ? ` #${source.issueNumber}` : ''}
          {source.prNumber ? ` #${source.prNumber}` : ''}
          {source.releaseName ? ` ${source.releaseName}` : ''}
        </div>
        {source.snippet && (
          <p className="mt-1 line-clamp-2 text-[13px] leading-5 break-words text-text-secondary">{source.snippet}</p>
        )}
        {blocked && <p className="mt-1 text-xs leading-4 text-warning">Link removed because its address is not allowed</p>}
      </div>
    </>
  );
}
