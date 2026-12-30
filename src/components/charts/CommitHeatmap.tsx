import { ChartContainer } from '../common/ChartContainer';
import { ContributionGrid } from './ContributionGrid';
import type { HeatmapData } from '../../utils/transformers';

interface CommitHeatmapProps {
  data: HeatmapData[] | undefined;
  loading: boolean;
  error: Error | null;
}

export default function CommitHeatmap({ data, loading, error }: CommitHeatmapProps) {
  const total = data?.reduce((sum, day) => sum + day.count, 0) ?? 0;

  return (
    <ChartContainer loading={loading} error={error} isEmpty={!data || data.length === 0} emptyMessage="No commit data" height="h-auto" skeletonVariant="heatmap">
      <ContributionGrid data={data ?? []} label={`Calendar of ${total.toLocaleString('en-US')} commits over the past year`} />
    </ChartContainer>
  );
}
