import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

  it('leaves out the days of the current week that are still to come', () => {
    vi.useFakeTimers({ now: new Date('2026-01-06T23:30:00Z'), toFake: ['Date'] });
    try {
      const week = { ...WEEK, total: 6, days: [1, 2, 3, 0, 0, 0, 0] };
      expect(transformCommitHeatmap([week]).at(-1)).toEqual({ date: '2026-01-06', count: 3 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('labels the week by its UTC Sunday', () => {
    expect(transformCommitActivity([WEEK])).toEqual([{ week: 'Jan 04', commits: 28 }]);
  });
});
