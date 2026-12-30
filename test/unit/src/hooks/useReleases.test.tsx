// @vitest-environment jsdom

import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { getReleasesPage } = vi.hoisted(() => ({ getReleasesPage: vi.fn() }));

vi.mock('../../../../src/api/github', () => ({ githubApi: { getReleasesPage } }));

import { useReleases } from '../../../../src/hooks/useReleases';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeReleases(count: number, drafts: number) {
  return Array.from({ length: count }, (_, i) => ({
    tag_name: `v${i}`,
    name: `v${i}`,
    published_at: i < drafts ? null : '2026-01-01T00:00:00Z',
    html_url: '',
    prerelease: false,
    body: '',
  }));
}

async function renderReleases() {
  let result!: ReturnType<typeof useReleases>;
  function Probe() {
    result = useReleases('owner', 'repo');
    return null;
  }
  const root = createRoot(document.createElement('div'));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    );
  });
  await act(() => vi.waitFor(() => expect(result.isSuccess).toBe(true)));
  return { get: () => result, unmount: () => act(async () => root.unmount()) };
}

describe('useReleases pagination', () => {
  afterEach(() => {
    getReleasesPage.mockReset();
  });

  it('has a next page when a full raw page contains drafts', async () => {
    getReleasesPage.mockResolvedValue(makeReleases(20, 3));

    const hook = await renderReleases();

    expect(hook.get().data?.pages.flat()).toHaveLength(17);
    expect(hook.get().hasNextPage).toBe(true);
    await hook.unmount();
  });

  it('stops after a short raw page', async () => {
    getReleasesPage.mockResolvedValue(makeReleases(19, 0));

    const hook = await renderReleases();

    expect(hook.get().hasNextPage).toBe(false);
    await hook.unmount();
  });
});
