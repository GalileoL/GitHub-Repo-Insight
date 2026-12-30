import { useMemo, useState } from 'react';
import { useECharts } from '../../hooks/useECharts';
import { ChartContainer } from '../common/ChartContainer';
import { chartColors } from '../../utils/echarts-theme';
import { useThemeStore } from '../../store/theme';
import type { IssuePrTrendData } from '../../utils/transformers';
import type { EChartsOption, LineSeriesOption } from 'echarts';

interface IssuePrTrendChartProps {
  data: IssuePrTrendData[] | undefined;
  loading: boolean;
  error: Error | null;
}

const SERIES = [
  { key: 'pullRequests', name: 'Pull requests', color: '--chart-accent' },
  { key: 'issues', name: 'Issues', color: '--chart-neutral' },
] as const;

type SeriesKey = (typeof SERIES)[number]['key'];

export default function IssuePrTrendChart({ data, loading, error }: IssuePrTrendChartProps) {
  const themeMode = useThemeStore((s) => s.mode);
  const [hidden, setHidden] = useState<SeriesKey | null>(null);

  const option = useMemo<EChartsOption | null>(() => {
    if (!data) return null;
    const c = chartColors();
    const line = (name: string, values: number[], color: string): LineSeriesOption => ({
      name,
      type: 'line',
      data: values,
      smooth: 0.3,
      smoothMonotone: 'x',
      showSymbol: false,
      symbol: 'rect',
      symbolSize: 8,
      itemStyle: { color, borderColor: c.surface, borderWidth: 2 },
      lineStyle: { color, width: 2 },
    });
    return {
      textStyle: { fontFamily: c.fontFamily },
      tooltip: {
        trigger: 'axis',
        backgroundColor: c.tooltipBg,
        borderColor: c.tooltipBorder,
        textStyle: { color: c.tooltipText, fontSize: 13 },
        axisPointer: { lineStyle: { color: c.neutral, type: 'solid' } },
      },
      grid: { left: 36, right: 12, top: 8, bottom: 28 },
      xAxis: {
        type: 'category',
        boundaryGap: false,
        data: data.map((d) => d.date),
        axisLine: { lineStyle: { color: c.axisLine } },
        axisLabel: {
          color: c.axisLabel,
          fontSize: 12,
          hideOverlap: true,
          // "Jan 2026" → "Jan"; the tooltip keeps the year.
          formatter: (date: string) => date.slice(0, 3),
        },
        axisTick: { show: false },
      },
      yAxis: {
        type: 'value',
        minInterval: 1,
        axisLabel: { color: c.axisLabel, fontSize: 12 },
        splitLine: { lineStyle: { color: c.splitLine } },
      },
      series: [
        line('Pull requests', data.map((d) => d.pullRequests), c.accent),
        line('Issues', data.map((d) => d.issues), c.neutral),
      ].filter((_, i) => SERIES[i].key !== hidden),
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- themeMode triggers CSS var changes
  }, [data, themeMode, hidden]);

  const chartRef = useECharts(option);

  return (
    <ChartContainer loading={loading} error={error} isEmpty={data?.length === 0} emptyMessage="No issue data" skeletonVariant="line-chart">
      <div className="flex h-full flex-col">
        <div className="-ml-2 mb-2 flex gap-1">
          {SERIES.map(({ key, name, color }) => (
            <button
              key={key}
              // Hiding one line brings the other back, so the chart is never empty.
              onClick={() => setHidden(hidden === key ? null : key)}
              aria-pressed={hidden !== key}
              title={hidden === key ? `Show ${name.toLowerCase()}` : `Hide ${name.toLowerCase()}`}
              className={`btn-quiet ${hidden === key ? 'line-through opacity-60' : ''}`}
            >
              <span className="square" style={{ backgroundColor: `var(${color})` }} />
              {name}
            </button>
          ))}
        </div>
        <div ref={chartRef} className="min-h-0 w-full flex-1" />
      </div>
    </ChartContainer>
  );
}
