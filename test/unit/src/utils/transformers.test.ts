import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { transformCommitActivity, transformCommitHeatmap } from '../../../../src/utils/transformers';

// Sunday 2026-01-04 00:00 UTC, as GitHub sends it.
const WEEK = { week: 1767484800, total: 28, days: [1, 2, 3, 4, 5, 6, 7] };

describe.each(['America/New_York', 'UTC', 'Asia/Shanghai'])('commit activity in %s', (zone) => {
  const original = process.env.TZ;

  beforeEach(() => {
    process.env.TZ = zone;
  });

  afterEach(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });

  it('keeps each count on its UTC day', () => {
    const days = transformCommitHeatmap([WEEK]);
    expect(days[0]).toEqual({ date: '2026-01-04', count: 1 });
    expect(days[6]).toEqual({ date: '2026-01-10', count: 7 });
  });

  it('labels the week by its UTC Sunday', () => {
    expect(transformCommitActivity([WEEK])).toEqual([{ week: 'Jan 04', commits: 28 }]);
  });
});
