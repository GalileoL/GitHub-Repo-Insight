// @vitest-environment jsdom

import React, { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { Navbar } from '../../../../src/components/common/Navbar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('Navbar', () => {
  let container: HTMLDivElement;
  let root: Root;
  let router: ReturnType<typeof createMemoryRouter>;

  beforeEach(async () => {
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    router = createMemoryRouter([{ path: '*', element: <Navbar /> }], { initialEntries: ['/'] });
    await act(async () => root.render(<RouterProvider router={router} />));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('returns to the current page after sign-in, also after in-app navigation', async () => {
    const link = () => container.querySelector('a[href^="/api/auth/start"]')?.getAttribute('href');
    expect(link()).toBe('/api/auth/start?returnTo=%2F');

    await act(async () => router.navigate('/repo/facebook/react?tab=a'));

    expect(link()).toBe('/api/auth/start?returnTo=%2Frepo%2Ffacebook%2Freact%3Ftab%3Da');
  });

  it('closes the theme menu on Escape without passing the key to window', () => {
    const onWindowKey = vi.fn();
    window.addEventListener('keydown', onWindowKey);
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Theme"]')!;
    const pressEscape = () =>
      act(() => {
        trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });

    act(() => trigger.click());
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    pressEscape();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(onWindowKey).not.toHaveBeenCalled();

    pressEscape();
    expect(onWindowKey).toHaveBeenCalledOnce();
    window.removeEventListener('keydown', onWindowKey);
  });
});
