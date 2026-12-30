function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export function chartColors() {
  return {
    tooltipBg: cssVar('--chart-tooltip-bg'),
    tooltipBorder: cssVar('--chart-tooltip-border'),
    tooltipText: cssVar('--chart-tooltip-text'),
    axisLine: cssVar('--chart-axis-line'),
    axisLabel: cssVar('--chart-axis-label'),
    splitLine: cssVar('--chart-split-line'),
    accent: cssVar('--chart-accent'),
    accentFade: cssVar('--chart-accent-fade'),
    neutral: cssVar('--chart-neutral'),
    surface: cssVar('--theme-bg-surface'),
    fontFamily: cssVar('--font-sans'),
  };
}
