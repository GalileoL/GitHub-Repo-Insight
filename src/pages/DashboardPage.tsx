import { useParams } from 'react-router-dom';
import { lazy, Suspense, useState, useCallback, useMemo } from 'react';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  rectSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical } from 'lucide-react';
import { useRepo, useLanguages, useContributors, useCommitActivity, useReleases, useIssues } from '../hooks';
import { GitHubApiError } from '../api/github';
import { RepoOverview } from '../components/repo/RepoOverview';
import { SectionCard, LoadingSkeleton, ErrorState } from '../components/common';
import type { LoadingSkeletonVariant } from '../components/common/LoadingSkeleton';

const LanguageBreakdown = lazy(() => import('../components/charts/LanguageBreakdown'));
const ContributorList = lazy(() => import('../components/charts/ContributorList'));
const CommitTrendChart = lazy(() => import('../components/charts/CommitTrendChart'));
const IssuePrTrendChart = lazy(() => import('../components/charts/IssuePrTrendChart'));
const ReleaseTimeline = lazy(() => import('../components/charts/ReleaseTimeline'));
const CommitHeatmap = lazy(() => import('../components/charts/CommitHeatmap'));

function ChartSkeleton({ variant, className = 'h-80' }: { variant: LoadingSkeletonVariant; className?: string }) {
  return <LoadingSkeleton className={className} variant={variant} />;
}

const STORAGE_KEY = 'dashboard-card-order';
const DEFAULT_ORDER = ['languages', 'contributors', 'commits', 'issues', 'releases', 'heatmap'];

function isValidStoredOrder(value: unknown): value is string[] {
  if (!Array.isArray(value) || value.length !== DEFAULT_ORDER.length) return false;
  const expected = new Set(DEFAULT_ORDER);
  const actual = new Set(value);
  if (actual.size !== expected.size) return false;
  return DEFAULT_ORDER.every((id) => actual.has(id));
}

function getStoredOrder(): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (isValidStoredOrder(stored)) return stored;
  } catch { /* ignore */ }
  return DEFAULT_ORDER;
}

/**
 * Starting widths. Cards wrap into rows and stretch to fill them, so any saved order leaves no holes,
 * and on a narrow screen every card is as wide as the page.
 */
const CARD_SIZES: Record<string, string> = {
  languages: 'basis-80 grow',
  contributors: 'basis-[640px] grow-2',
  commits: 'basis-full',
  issues: 'basis-[640px] grow-2',
  releases: 'basis-80 grow',
  heatmap: 'basis-full',
};

/** A wrapper that makes its children sortable via drag handle */
function SortableCard({ id, children }: { id: string; children: React.ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  const style = {
    transform: CSS.Translate.toString(transform),
    transition,
    zIndex: isDragging ? 10 : undefined,
    opacity: isDragging ? 0.8 : undefined,
  };

  return (
    <div ref={setNodeRef} style={style} className={`group/drag relative min-w-0 ${CARD_SIZES[id]}`}>
      {/* Drag handle */}
      <button
        {...attributes}
        {...listeners}
        className="absolute top-4 right-3 flex size-8 cursor-grab touch-none items-center justify-center rounded-lg text-text-muted opacity-0 transition-[opacity,background-color,color] group-hover/drag:opacity-100 hover:bg-bg-elevated hover:text-text-primary focus-visible:opacity-100 active:cursor-grabbing pointer-coarse:opacity-100"
        aria-label={`Move ${id} card`}
      >
        <GripVertical className="size-4" strokeWidth={1.5} aria-hidden="true" />
      </button>
      {children}
    </div>
  );
}

export default function DashboardPage() {
  const { owner = '', repo = '' } = useParams<{ owner: string; repo: string }>();
  const repoQuery = useRepo(owner, repo);
  const languagesQuery = useLanguages(owner, repo);
  const contributorsQuery = useContributors(owner, repo);
  const commitActivityQuery = useCommitActivity(owner, repo);
  const releasesQuery = useReleases(owner, repo);
  const issuesQuery = useIssues(owner, repo);

  const [cardOrder, setCardOrder] = useState<string[]>(getStoredOrder);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleDragEnd = useCallback((event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    setCardOrder((prev) => {
      const oldIndex = prev.indexOf(active.id as string);
      const newIndex = prev.indexOf(over.id as string);
      if (oldIndex === -1 || newIndex === -1) return prev;
      const next = [...prev];
      next.splice(oldIndex, 1);
      next.splice(newIndex, 0, active.id as string);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const handleReset = useCallback(() => {
    setCardOrder(DEFAULT_ORDER);
    localStorage.removeItem(STORAGE_KEY);
  }, []);

  const isCustomOrder = useMemo(
    () => JSON.stringify(cardOrder) !== JSON.stringify(DEFAULT_ORDER),
    [cardOrder],
  );

  const cardMap = useMemo(() => ({
    languages: (
      <SectionCard className="h-full" title="Languages" description="Share of code by bytes">
        <Suspense fallback={<ChartSkeleton variant="bar-list" className="h-auto" />}>
          <LanguageBreakdown
            data={languagesQuery.data}
            loading={languagesQuery.isLoading}
            error={languagesQuery.error}
          />
        </Suspense>
      </SectionCard>
    ),
    contributors: (
      <SectionCard className="h-full" title="Top contributors" description="By commits, all time">
        <Suspense fallback={<ChartSkeleton variant="bar-list" className="h-auto" />}>
          <ContributorList
            data={contributorsQuery.data}
            loading={contributorsQuery.isLoading}
            error={contributorsQuery.error}
          />
        </Suspense>
      </SectionCard>
    ),
    commits: (
      <SectionCard className="h-full" title="Commit activity" description="Commits per week over the past year">
        <Suspense fallback={<ChartSkeleton variant="line-chart" />}>
          <CommitTrendChart
            data={commitActivityQuery.data?.trend}
            loading={commitActivityQuery.isLoading}
            error={commitActivityQuery.error}
          />
        </Suspense>
      </SectionCard>
    ),
    issues: (
      <SectionCard className="h-full" title="Issues and pull requests" description="Opened per month over the past year">
        <Suspense fallback={<ChartSkeleton variant="line-chart" />}>
          <IssuePrTrendChart
            data={issuesQuery.data}
            loading={issuesQuery.isLoading}
            error={issuesQuery.error}
          />
        </Suspense>
      </SectionCard>
    ),
    releases: (
      <SectionCard className="h-full" title="Releases" description="Newest first">
        <Suspense fallback={<ChartSkeleton variant="list" className="h-auto" />}>
          <ReleaseTimeline
            data={releasesQuery.data?.pages.flat()}
            loading={releasesQuery.isLoading}
            error={releasesQuery.error}
            hasNextPage={releasesQuery.hasNextPage}
            isFetchingNextPage={releasesQuery.isFetchingNextPage}
            fetchNextPage={releasesQuery.fetchNextPage}
          />
        </Suspense>
      </SectionCard>
    ),
    heatmap: (
      <SectionCard className="h-full" title="Commit heatmap" description="Commits per day over the past year">
        <Suspense fallback={<ChartSkeleton variant="heatmap" className="h-auto" />}>
          <CommitHeatmap
            data={commitActivityQuery.data?.heatmap}
            loading={commitActivityQuery.isLoading}
            error={commitActivityQuery.error}
          />
        </Suspense>
      </SectionCard>
    ),
  }), [languagesQuery, contributorsQuery, commitActivityQuery, issuesQuery, releasesQuery]);

  if (repoQuery.isLoading) {
    return (
      <div className="mx-auto max-w-7xl space-y-4 px-4 pt-10 pb-16 sm:px-6 lg:px-8">
        <LoadingSkeleton className="h-52" />
        <div className="flex flex-wrap gap-4">
          <LoadingSkeleton className="h-96 basis-80 grow" />
          <LoadingSkeleton className="h-96 basis-[640px] grow-2" />
        </div>
      </div>
    );
  }

  if (repoQuery.error) {
    const isRateLimit = repoQuery.error instanceof GitHubApiError && repoQuery.error.isRateLimit;
    return (
      <div className="mx-auto max-w-7xl px-4 py-8">
        <ErrorState
          message={repoQuery.error.message}
          isRateLimit={isRateLimit}
          onRetry={() => repoQuery.refetch()}
        />
      </div>
    );
  }

  if (!repoQuery.data) return null;

  return (
    <div className="mx-auto max-w-7xl px-4 pt-10 pb-16 sm:px-6 lg:px-8">
      <RepoOverview repo={repoQuery.data} />

      {/* Reset order button */}
      {isCustomOrder && (
        <div className="mt-4 flex justify-end">
          <button onClick={handleReset} className="btn-quiet">
            Reset card order
          </button>
        </div>
      )}

      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={cardOrder} strategy={rectSortingStrategy}>
          <div className={`flex flex-wrap gap-4 ${isCustomOrder ? 'mt-2' : 'mt-4'}`}>
            {cardOrder.map((id) => (
              <SortableCard key={id} id={id}>
                {cardMap[id as keyof typeof cardMap]}
              </SortableCard>
            ))}
          </div>
        </SortableContext>
      </DndContext>
    </div>
  );
}
