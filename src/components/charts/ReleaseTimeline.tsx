import { useRef, useEffect, useCallback } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ChartContainer } from '../common/ChartContainer';
import type { ReleaseTimelineData } from '../../utils/transformers';

interface ReleaseTimelineProps {
  data: ReleaseTimelineData[] | undefined;
  loading: boolean;
  error: Error | null;
  hasNextPage?: boolean;
  isFetchingNextPage?: boolean;
  fetchNextPage?: () => void;
}

function stripMarkdown(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`]*`/g, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/_(.*?)_/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^[-*+]\s+/gm, '')
    .replace(/^>\s*/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateCodePoints(str: string, max: number): string {
  let count = 0;
  let i = 0;
  while (i < str.length && count < max) {
    i += (str.codePointAt(i)! > 0xffff) ? 2 : 1;
    count++;
  }
  return str.slice(0, i);
}

export default function ReleaseTimeline({
  data,
  loading,
  error,
  hasNextPage,
  isFetchingNextPage,
  fetchNextPage,
}: ReleaseTimelineProps) {
  const parentRef = useRef<HTMLDivElement>(null);

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual is safe here
  const virtualizer = useVirtualizer({
    count: data?.length ?? 0,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 80,
    overscan: 5,
  });

  // Lazy load: fetch next page when scrolling near bottom
  const handleScroll = useCallback(() => {
    const el = parentRef.current;
    if (!el || !hasNextPage || isFetchingNextPage) return;
    const { scrollTop, scrollHeight, clientHeight } = el;
    if (scrollHeight - scrollTop - clientHeight < 200) {
      fetchNextPage?.();
    }
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  useEffect(() => {
    const el = parentRef.current;
    if (!el) return;
    el.addEventListener('scroll', handleScroll, { passive: true });
    return () => el.removeEventListener('scroll', handleScroll);
  }, [handleScroll]);

  return (
    <ChartContainer loading={loading} error={error} isEmpty={data?.length === 0} emptyMessage="No releases found" height="h-auto" skeletonVariant="list">
      <div ref={parentRef} className="relative -mr-2 max-h-80 overflow-y-auto pr-2">
        <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
          {virtualizer.getVirtualItems().map((virtualItem) => {
            const release = data![virtualItem.index];
            const isFirst = virtualItem.index === 0;
            const isLast = virtualItem.index === data!.length - 1;
            const status = release.prerelease ? 'Pre-release' : isFirst ? 'Latest' : null;
            return (
              <div
                key={release.tag}
                ref={virtualizer.measureElement}
                data-index={virtualItem.index}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  transform: `translateY(${virtualItem.start}px)`,
                }}
              >
                <div className="relative pb-5 pl-6">
                  {/* The line runs through the centre of the squares: 8px wide, so 3.5px in. */}
                  {!isLast && <span className="absolute top-3 -bottom-1.5 left-[3.5px] w-px bg-border-default" />}
                  <span
                    className={`square absolute top-1.5 left-0 ${
                      isFirst && !release.prerelease ? 'bg-accent' : 'bg-(--chart-neutral)'
                    }`}
                  />
                  <div className="flex items-baseline gap-2">
                    <a
                      href={release.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-w-0 font-mono text-[13px] [overflow-wrap:anywhere] leading-5 font-medium text-text-primary hover:underline"
                    >
                      {release.tag}
                    </a>
                    {status && <span className="shrink-0 text-xs text-text-secondary">{status}</span>}
                    <span className="ml-auto shrink-0 text-xs text-text-muted tabular-nums">{release.date}</span>
                  </div>
                  {release.name !== release.tag && (
                    <p className="mt-1 truncate text-[13px] leading-5 text-text-secondary">{release.name}</p>
                  )}
                  {release.body && (
                    <p className="mt-1 line-clamp-2 text-xs leading-4 break-words text-text-muted">
                      {truncateCodePoints(stripMarkdown(release.body), 160)}
                    </p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        {isFetchingNextPage && (
          <p className="py-3 text-center text-xs text-text-muted" role="status">Loading older releases</p>
        )}
      </div>
    </ChartContainer>
  );
}
