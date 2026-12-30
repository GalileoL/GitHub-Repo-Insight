import { useLayoutEffect, useMemo, useRef } from 'react';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import type { HeatmapData } from '../../utils/transformers';

dayjs.extend(utc);

const DAYS = ['', 'Mon', '', 'Wed', '', 'Fri', ''];
const LEVELS = ['--heatmap-empty', '--heatmap-l1', '--heatmap-l2', '--heatmap-l3', '--heatmap-l4'];

function levelOf(count: number, max: number): number {
  if (count === 0) return 0;
  const intensity = count / max;
  if (intensity < 0.25) return 1;
  if (intensity < 0.5) return 2;
  if (intensity < 0.75) return 3;
  return 4;
}

interface ContributionGridProps {
  data: HeatmapData[];
  label: string;
}

/** A calendar of daily commits, one column per week. Scrolls sideways when the cells would get too small. */
export function ContributionGrid({ data, label }: ContributionGridProps) {
  const { weeks, months } = useMemo(() => {
    const counts = new Map(data.map((d) => [d.date, d.count]));
    const dates = data.map((d) => d.date).sort();
    const max = Math.max(...data.map((d) => d.count), 1);
    // Dates only, so count in UTC: in local time a clock change at midnight can lose a week.
    const last = dayjs.utc(dates[dates.length - 1]);

    // null is a day outside the data, which stays blank.
    const weeks: Array<Array<{ date: string; title: string; level: number } | null>> = [];
    const months: Array<{ label: string; column: number }> = [];

    for (let start = dayjs.utc(dates[0]).startOf('week'); !start.isAfter(last); start = start.add(1, 'week')) {
      const previous = weeks.length > 0 ? start.subtract(1, 'week').month() : -1;
      if (start.month() !== previous) {
        months.push({ label: start.format('MMM'), column: weeks.length + 1 });
      }
      weeks.push(
        DAYS.map((_, day) => {
          const date = start.add(day, 'day');
          const key = date.format('YYYY-MM-DD');
          if (key < dates[0] || key > dates[dates.length - 1]) return null;
          const count = counts.get(key) ?? 0;
          return {
            date: key,
            title: `${count} ${count === 1 ? 'commit' : 'commits'} on ${date.format('MMMM D, YYYY')}`,
            level: levelOf(count, max),
          };
        }),
      );
    }

    // A first column that is the tail of a month leaves no room for its own label.
    if (months.length > 1 && months[1].column - months[0].column < 3) months.shift();
    // A label in the last column would stick out and make the calendar scroll.
    if (months.length > 1 && months[months.length - 1].column === weeks.length) months.pop();

    return { weeks, months };
  }, [data]);

  // Where the calendar has to scroll, start at the latest weeks.
  const scrollRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [weeks]);

  const columns = { gridTemplateColumns: `repeat(${weeks.length}, minmax(11px, 1fr))` };

  return (
    <div>
      <div className="flex gap-2" role="img" aria-label={label}>
        <div className="grid shrink-0 grid-rows-7 gap-[3px] pt-6 text-xs text-text-muted" aria-hidden="true">
          {DAYS.map((day, i) => (
            <span key={i} className="self-center leading-[0]">{day}</span>
          ))}
        </div>
        <div ref={scrollRef} className="min-w-0 flex-1 overflow-x-auto">
          <div className="min-w-max">
            <div className="grid h-6 gap-[3px] text-xs text-text-muted" style={columns} aria-hidden="true">
              {months.map((month) => (
                <span key={month.column} className="w-0 whitespace-nowrap" style={{ gridColumn: month.column }}>
                  {month.label}
                </span>
              ))}
            </div>
            <div className="grid gap-[3px]" style={columns}>
              {weeks.map((week, column) => (
                <div key={column} className="grid gap-[3px]">
                  {week.map((cell, day) => cell ? (
                    <div
                      key={cell.date}
                      title={cell.title}
                      className="aspect-square rounded-[2px] hover:outline hover:outline-text-muted"
                      style={{ backgroundColor: `var(${LEVELS[cell.level]})` }}
                    />
                  ) : (
                    <div key={day} className="aspect-square" />
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
      <div className="mt-3 flex items-center justify-end gap-1 text-xs text-text-muted" aria-hidden="true">
        <span className="mr-1">Less</span>
        {LEVELS.map((level) => (
          <span key={level} className="size-3 rounded-[2px]" style={{ backgroundColor: `var(${level})` }} />
        ))}
        <span className="ml-1">More</span>
      </div>
    </div>
  );
}
