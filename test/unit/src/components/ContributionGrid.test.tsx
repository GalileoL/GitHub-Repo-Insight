import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ContributionGrid } from '../../../../src/components/charts/ContributionGrid';
import { REACT_ACTIVITY, REACT_ACTIVITY_TOTAL } from '../../../../src/constants/react-activity';

function monthsUntil(last: string) {
  const data = Array.from({ length: 84 }, (_, i) => {
    const date = new Date(Date.parse(`${last}T00:00:00Z`) - i * 86_400_000);
    return { date: date.toISOString().slice(0, 10), count: i };
  });
  const html = renderToStaticMarkup(<ContributionGrid data={data} label="Commits" />);
  return [...html.matchAll(/grid-column:\d+">(\w{3})</g)].map((m) => m[1]);
}

describe('ContributionGrid', () => {
  it('leaves out a month label that has only the last column', () => {
    // The week of Sunday 2026-03-01 is the first one of March.
    expect(monthsUntil('2026-03-07').at(-1)).toBe('Feb');
    expect(monthsUntil('2026-03-14').at(-1)).toBe('Mar');
  });

  it('keeps a last Sunday where clocks change at midnight', () => {
    const original = process.env.TZ;
    process.env.TZ = 'America/Santiago';
    try {
      // Sunday 2026-08-02 to Sunday 2026-09-27; on Sunday 2026-09-06 there is no local midnight.
      const data = Array.from({ length: 57 }, (_, i) => ({
        date: new Date(Date.UTC(2026, 7, 2 + i)).toISOString().slice(0, 10),
        count: 1,
      }));
      const html = renderToStaticMarkup(<ContributionGrid data={data} label="Commits" />);
      expect(html).toContain('1 commit on September 27, 2026');
      expect(html.match(/title="/g)).toHaveLength(57);
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });

  it('leaves days outside the data blank', () => {
    // Thursday to Wednesday: a partial first and last week.
    const data = [1, 2, 3, 4, 5, 6, 7].map((day) => ({ date: `2026-01-0${day}`, count: day }));
    const html = renderToStaticMarkup(<ContributionGrid data={data} label="Commits" />);
    expect(html.match(/title="/g)).toHaveLength(7);
    expect(html).not.toContain('2025');
    expect(html).not.toContain('January 8');
  });
});

it('covers the dates that the home page names', () => {
  expect(REACT_ACTIVITY[0].date).toBe('2026-01-01');
  expect(REACT_ACTIVITY.at(-1)?.date).toBe('2026-12-30');
  expect(REACT_ACTIVITY_TOTAL).toBe(754);
});
