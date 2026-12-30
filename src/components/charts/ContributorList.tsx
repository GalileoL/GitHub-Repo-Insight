import { ChartContainer } from '../common/ChartContainer';
import type { ContributorChartData } from '../../utils/transformers';

interface ContributorListProps {
  data: ContributorChartData[] | undefined;
  loading: boolean;
  error: Error | null;
}

const MAX_SHOWN = 10;

export default function ContributorList({ data, loading, error }: ContributorListProps) {
  const top = data?.slice(0, MAX_SHOWN) ?? [];
  const max = Math.max(...top.map((c) => c.contributions), 1);

  return (
    <ChartContainer loading={loading} error={error} isEmpty={data?.length === 0} emptyMessage="No contributor data" height="h-auto" skeletonVariant="bar-list">
      <ol>
        {top.map((contributor, index) => (
          <li key={contributor.login} className="flex h-8 items-center gap-3 text-sm">
            <img src={contributor.avatar_url} alt="" loading="lazy" className="size-5 shrink-0 rounded-sm bg-bg-elevated" />
            <span className="w-28 shrink-0 truncate text-text-primary sm:w-36" title={contributor.login}>
              {contributor.login}
            </span>
            <span className="h-2 min-w-0 flex-1" aria-hidden="true">
              <span
                className={`block h-full rounded-r-[2px] ${index === 0 ? 'bg-accent' : 'bg-border-strong'}`}
                style={{ width: `${(contributor.contributions / max) * 100}%` }}
              />
            </span>
            <span className="w-14 shrink-0 text-right font-mono text-[13px] text-text-secondary tabular-nums">
              {contributor.contributions.toLocaleString('en-US')}
            </span>
          </li>
        ))}
      </ol>
    </ChartContainer>
  );
}
