import { ChartContainer } from '../common/ChartContainer';
import type { LanguageChartData } from '../../utils/transformers';

interface LanguageBreakdownProps {
  data: LanguageChartData[] | undefined;
  loading: boolean;
  error: Error | null;
}

export default function LanguageBreakdown({ data, loading, error }: LanguageBreakdownProps) {
  return (
    <ChartContainer loading={loading} error={error} isEmpty={data?.length === 0} emptyMessage="No language data" height="h-auto" skeletonVariant="bar-list">
      <div className="flex h-3 gap-0.5 overflow-hidden rounded-sm" aria-hidden="true">
        {data?.map((language) => (
          <div
            key={language.name}
            className="min-w-1 basis-0"
            style={{ flexGrow: language.value, backgroundColor: language.color }}
          />
        ))}
      </div>
      <ul className="mt-4">
        {data?.map((language) => (
          <li key={language.name} className="flex h-9 items-center gap-2 text-sm">
            <span className="square" style={{ backgroundColor: language.color }} />
            <span className="min-w-0 flex-1 truncate text-text-primary">{language.name}</span>
            <span className="font-mono text-[13px] text-text-secondary tabular-nums">
              {language.percentage < 0.1 ? '<0.1' : language.percentage.toFixed(1)}%
            </span>
          </li>
        ))}
      </ul>
    </ChartContainer>
  );
}
