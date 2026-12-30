import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ContributionGrid } from '../../../../src/components/charts/ContributionGrid';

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
});
