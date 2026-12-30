// @vitest-environment jsdom

import React, { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';

// A request that failed in a background tab: the retry waits until the tab is visible again.
const { paused } = vi.hoisted(() => ({
  paused: () => ({ data: undefined, error: null, isPending: true, isLoading: false, fetchStatus: 'paused' }),
}));

vi.mock('../../../../src/components/repo/RepoOverview', () => ({ RepoOverview: () => null }));
vi.mock('../../../../src/hooks', () => ({
  useRepo: () => ({ data: {}, error: null, isPending: false, isLoading: false }),
  useLanguages: paused,
  useContributors: paused,
  useCommitActivity: paused,
  useIssues: paused,
  useReleases: paused,
}));

import DashboardPage from '../../../../src/pages/DashboardPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let unmount: () => void;
afterEach(() => unmount());

it('keeps the loading placeholder in every card while a retry is paused', async () => {
  // Load the lazy charts first, so no placeholder comes from a Suspense fallback.
  await Promise.all([
    import('../../../../src/components/charts/LanguageBreakdown'),
    import('../../../../src/components/charts/ContributorList'),
    import('../../../../src/components/charts/CommitTrendChart'),
    import('../../../../src/components/charts/IssuePrTrendChart'),
    import('../../../../src/components/charts/ReleaseTimeline'),
    import('../../../../src/components/charts/CommitHeatmap'),
  ]);
  const container = document.createElement('div');
  const root = createRoot(container);
  unmount = () => act(() => root.unmount());
  const router = createMemoryRouter([{ path: '/repo/:owner/:repo', element: <DashboardPage /> }], {
    initialEntries: ['/repo/owner/repo'],
  });

  await act(async () => root.render(<RouterProvider router={router} />));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
  });

  expect(container.querySelectorAll('[aria-label="Loading"]')).toHaveLength(6);
  expect(container.textContent).not.toContain('No issue data');
  expect(container.querySelector('button[aria-pressed]')).toBeNull();
});
