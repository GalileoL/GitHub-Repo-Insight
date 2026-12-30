import { useMemo } from 'react';
import { useECharts } from '../../hooks/useECharts';
import { ChartContainer } from '../common/ChartContainer';
import { chartColors } from '../../utils/echarts-theme';
import { useThemeStore } from '../../store/theme';
import type { CommitTrendData } from '../../utils/transformers';
import type { EChartsOption } from 'echarts';

interface CommitTrendChartProps {
  data: CommitTrendData[] | undefined;
  loading: boolean;
  error: Error | null;
}

/** Week labels look like "Jan 04"; the axis only names a month at its first week. */
function startsMonth(weeks: string[], index: number): boolean {
  return index === 0 || weeks[index].slice(0, 3) !== weeks[index - 1].slice(0, 3);
}

export default function CommitTrendChart({ data, loading, error }: CommitTrendChartProps) {
  const themeMode = useThemeStore((s) => s.mode);
  const option = useMemo<EChartsOption | null>(() => {
    if (!data) return null;
    const c = chartColors();
    const weeks = data.map((d) => d.week);
    return {
      textStyle: { fontFamily: c.fontFamily },
      tooltip: {
        trigger: 'axis',
        backgroundColor: c.tooltipBg,
        borderColor: c.tooltipBorder,
        textStyle: { color: c.tooltipText, fontSize: 13 },
        axisPointer: { lineStyle: { color: c.neutral, type: 'solid' } },
      },
      grid: { left: 32, right: 8, top: 8, bottom: 28 },
      xAxis: {
        type: 'category',
        boundaryGap: false,
        data: weeks,
        axisLine: { lineStyle: { color: c.axisLine } },
        axisLabel: {
          color: c.axisLabel,
          fontSize: 12,
          align: 'left',
          hideOverlap: true,
          interval: (index: number) => startsMonth(weeks, index),
          formatter: (week: string) => week.slice(0, 3),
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
        {
          name: 'Commits',
          type: 'line',
          data: data.map((d) => d.commits),
          smooth: 0.3,
          smoothMonotone: 'x',
          showSymbol: false,
          symbol: 'rect',
          symbolSize: 8,
          itemStyle: { color: c.accent, borderColor: c.surface, borderWidth: 2 },
          lineStyle: { color: c.accent, width: 2 },
          areaStyle: { color: c.accentFade },
        },
      ],
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- themeMode triggers CSS var changes
  }, [data, themeMode]);

  const chartRef = useECharts(option);

  return (
    <ChartContainer loading={loading} error={error} isEmpty={data?.length === 0} emptyMessage="No commit data" skeletonVariant="line-chart">
      <div ref={chartRef} className="h-full w-full" />
    </ChartContainer>
  );
}
