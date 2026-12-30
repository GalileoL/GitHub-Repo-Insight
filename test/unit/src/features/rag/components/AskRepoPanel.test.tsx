// @vitest-environment jsdom

import React, { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// No status yet: the retry is paused in a background tab, or the query is disabled while signed out.
vi.mock('../../../../../../src/features/rag/hooks/useIngestStatus', () => ({
  useIngestStatus: () => ({ data: undefined, isPending: true, isLoading: false, isError: false }),
  useIngestRepo: () => ({ isPending: false }),
}));

import AskRepoPanel from '../../../../../../src/features/rag/components/AskRepoPanel';
import { useAuthStore } from '../../../../../../src/store/auth';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let unmount: () => void;
afterEach(() => {
  unmount();
  useAuthStore.getState().logout();
});

async function renderPanel() {
  const container = document.createElement('div');
  const root = createRoot(container);
  unmount = () => act(() => root.unmount());
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <AskRepoPanel owner="owner" repo="repo" />
      </QueryClientProvider>,
    );
  });
  return container;
}

it('does not call a repository unindexed before its status is known', async () => {
  useAuthStore.getState().setUser({ login: 'octocat', avatar_url: '' });
  const panel = await renderPanel();
  expect(panel.querySelector('[role="status"]')?.textContent).toBe('Checking the index');
});

it('shows the sign-in link when signed out', async () => {
  const panel = await renderPanel();
  expect(panel.querySelector('a[href^="/api/auth/start"]')).not.toBeNull();
});
