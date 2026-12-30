// @vitest-environment jsdom

import React, { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, matchRoutes, RouterProvider } from 'react-router-dom';

const { broken } = vi.hoisted(() => ({ broken: { navbar: false, home: false } }));

vi.mock('../../../../src/components/common/Navbar', () => ({
  Navbar: () => {
    if (broken.navbar) throw new Error('navbar failed');
    return <nav>Navbar</nav>;
  },
}));

vi.mock('../../../../src/pages/HomePage', () => ({
  default: () => {
    if (broken.home) throw new Error('secret detail');
    return <h1>Home</h1>;
  },
}));

import { routes } from '../../../../src/router';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let unmount: (() => void) | undefined;

async function renderAt(path: string) {
  const container = document.createElement('div');
  const root = createRoot(container);
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  await act(async () => {
    root.render(<RouterProvider router={router} />);
  });
  // The first import of a lazy page can outlast the default timeout; act() between polls lets React commit it.
  await vi.waitFor(
    async () => {
      await act(async () => {});
      expect(container.querySelector('h1')).not.toBeNull();
    },
    { timeout: 4000 },
  );
  unmount = () => act(() => root.unmount());
  return container;
}

describe('router', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
    // React and the router log every caught render error.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    unmount?.();
    unmount = undefined;
    broken.navbar = false;
    broken.home = false;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('shows the 404 page inside the layout for an unknown route', async () => {
    const page = await renderAt('/ask/foo/bar');

    expect(page.querySelector('nav')).not.toBeNull();
    expect(page.querySelectorAll('h1')).toHaveLength(1);
    expect(page.querySelector('h1')?.textContent).toBe('This page does not exist');
    expect(page.querySelector('code')?.textContent).toBe('/ask/foo/bar');
    expect(page.querySelector('a[href="/"]')).not.toBeNull();
    expect(page.querySelector('[role="search"]')).not.toBeNull();
  });

  it.each([
    ['/', '/'],
    ['/repo/facebook/react', '/repo/:owner/:repo'],
    ['/repo/facebook/react/analyze', '/repo/:owner/:repo/analyze'],
    ['/auth/callback', '/auth/callback'],
    ['/share/abc', '/share/:id'],
    ['/repo/facebook', '*'],
  ])('matches %s to %s', (path, pattern) => {
    expect(matchRoutes(routes, path)?.at(-1)?.route.path).toBe(pattern);
  });

  it.each(['home', 'navbar'] as const)('shows the error page when the %s throws', async (part) => {
    broken[part] = true;

    const page = await renderAt('/');

    expect(page.querySelector('h1')?.textContent).toBe('Something went wrong');
    expect(page.querySelector('button')?.textContent).toBe('Reload the page');
    expect(page.querySelector('a[href="/"]')).not.toBeNull();
    expect(page.textContent).not.toContain('secret detail');
    expect(page.textContent).not.toContain('navbar failed');
  });
});
