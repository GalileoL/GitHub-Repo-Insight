// @vitest-environment jsdom

import React, { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import MainLayout from '../../../../src/layouts/MainLayout';
import AuthCallback from '../../../../src/pages/AuthCallback';
import { useAuthStore } from '../../../../src/store/auth';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const OWNER = 'private-data-owner';
const PRIVATE_KEYS = ['issues-cache:org/secret', 'github-api-cache:url', 'repo-history'];

const session = (login: string | null) =>
  Response.json({ authenticated: !!login, user: login ? { login, avatar_url: 'a.png' } : null });

describe('MainLayout private data', () => {
  let container: HTMLDivElement;
  let root: Root;
  let seenByPage: Array<string | null>;
  const fetchMock = vi.fn<typeof fetch>();

  /** Reads storage when it mounts, like the real pages do. */
  function Page() {
    const [history] = useState(() => localStorage.getItem('repo-history'));
    seenByPage.push(history);
    return <p>page</p>;
  }

  async function open(path = '/') {
    const router = createMemoryRouter(
      [{ element: <MainLayout />, children: [{ path: '/', element: <Page /> }, { path: '/auth/callback', element: <AuthCallback /> }] }],
      { initialEntries: [path] },
    );
    await act(async () => root.render(<RouterProvider router={router} />));
  }

  const store = (keys = PRIVATE_KEYS) => keys.forEach((key) => localStorage.setItem(key, 'x'));
  const stored = () => PRIVATE_KEYS.filter((key) => localStorage.getItem(key) !== null);

  beforeEach(() => {
    localStorage.clear();
    useAuthStore.getState().logout();
    seenByPage = [];
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    // jsdom does not implement navigation and logs an error instead.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('clears data of an expired session before any page reads it, and tells other tabs', async () => {
    localStorage.setItem(OWNER, 'alice');
    store();
    fetchMock.mockResolvedValue(session(null));

    await open();

    expect(stored()).toEqual([]);
    expect(seenByPage).toEqual([null]);
    expect(localStorage.getItem(OWNER)).toBeNull();
    expect(localStorage.getItem('signed-out-at')).not.toBeNull();
  });

  it('clears the previous user data when a different user has the session', async () => {
    localStorage.setItem(OWNER, 'alice');
    store();
    fetchMock.mockResolvedValue(session('bob'));

    await open();

    expect(stored()).toEqual([]);
    expect(seenByPage).not.toContain('x');
    expect(localStorage.getItem(OWNER)).toBe('bob');
  });

  it('clears the previous user data when a different user signs in', async () => {
    localStorage.setItem(OWNER, 'alice');
    store();
    fetchMock.mockImplementation(async (input) =>
      input === '/api/auth/session'
        ? new Response(null, { status: 500 })
        : Response.json({ user: { login: 'bob', avatar_url: 'b.png' }, returnTo: '/' }),
    );

    await open('/auth/callback?code=c&state=s');

    expect(stored()).toEqual([]);
    expect(seenByPage).not.toContain('x');
    expect(localStorage.getItem(OWNER)).toBe('bob');
  });

  it('keeps everything for a visitor who never signed in, without making the page wait', async () => {
    store();
    let answer!: (res: Response) => void;
    fetchMock.mockReturnValue(new Promise((resolve) => (answer = resolve)));

    await open();
    expect(seenByPage).toEqual(['x']);
    await act(async () => answer(session(null)));

    expect(stored()).toEqual(PRIVATE_KEYS);
    expect(localStorage.getItem('signed-out-at')).toBeNull();
  });

  it('keeps data when the same user returns', async () => {
    localStorage.setItem(OWNER, 'alice');
    store();
    fetchMock.mockResolvedValue(session('alice'));

    await open();

    expect(stored()).toEqual(PRIVATE_KEYS);
    expect(seenByPage).toContain('x');
    expect(useAuthStore.getState().user?.login).toBe('alice');
  });

  it.each([
    ['a network error', () => Promise.reject(new TypeError('offline'))],
    ['a server error', async () => new Response(null, { status: 503 })],
    ['an unreadable answer', async () => new Response('<html>')],
  ])('keeps data and the signed-in user after %s', async (_name, answer) => {
    localStorage.setItem(OWNER, 'alice');
    store();
    useAuthStore.getState().setUser({ login: 'alice', avatar_url: 'a.png' });
    fetchMock.mockImplementation(answer);

    await open();

    expect(stored()).toEqual(PRIVATE_KEYS);
    expect(localStorage.getItem(OWNER)).toBe('alice');
    expect(useAuthStore.getState().user?.login).toBe('alice');
    expect(seenByPage).toContain('x');
  });

  it.each(['ask-history:alice:org/secret', 'ask-cache:alice:org/secret:q', 'rag-cache:org/secret:q'])(
    'treats %s saved before this change as proof of a sign-in',
    async (key) => {
      store([...PRIVATE_KEYS, key]);
      fetchMock.mockResolvedValue(session(null));

      await open();

      expect(stored()).toEqual([]);
      expect(localStorage.getItem(key)).toBeNull();
      expect(seenByPage).toEqual([null]);
    },
  );

  it.each(['rag-history:org/secret', 'rag-cache:org/secret:q'])(
    'clears %s, which names no user, when someone is signed in',
    async (key) => {
      store([...PRIVATE_KEYS, key]);
      fetchMock.mockResolvedValue(session('bob'));

      await open();

      expect(stored()).toEqual([]);
      expect(localStorage.getItem(key)).toBeNull();
      expect(localStorage.getItem(OWNER)).toBe('bob');
    },
  );

  it('keeps data saved before this change for the user it names', async () => {
    store([...PRIVATE_KEYS, 'ask-history:alice:org/secret']);
    fetchMock.mockResolvedValue(session('alice'));

    await open();

    expect(stored()).toEqual(PRIVATE_KEYS);
    expect(localStorage.getItem(OWNER)).toBe('alice');
  });

  it('follows another tab that ended the session', async () => {
    fetchMock.mockResolvedValue(session('alice'));
    await open();
    store();

    window.dispatchEvent(new StorageEvent('storage', { key: 'signed-out-at', newValue: '2' }));

    expect(stored()).toEqual([]);
  });

  const returnToTab = () =>
    act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
  const pageHidden = () => container.querySelector('main')!.classList.contains('opacity-0');

  it('hides a returning tab until the check finishes, then shows it again', async () => {
    fetchMock.mockResolvedValueOnce(session('alice'));
    await open();
    let fail!: (error: Error) => void;
    fetchMock.mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)));

    await returnToTab();
    expect(pageHidden()).toBe(true);
    await act(async () => fail(new TypeError('offline')));

    expect(pageHidden()).toBe(false);
    expect(localStorage.getItem(OWNER)).toBe('alice');
  });

  it.each([
    ['ended', null],
    ['changed user', 'bob'],
  ])('leaves the page when the session %s while the tab was in the background', async (_name, next) => {
    fetchMock.mockResolvedValueOnce(session('alice')).mockResolvedValueOnce(session(next));
    await open();
    store();
    const listen = vi.spyOn(window, 'addEventListener');

    await returnToTab();

    expect(stored()).toEqual([]);
    expect(pageHidden()).toBe(true);
    // Registered only when the tab is about to navigate away.
    expect(listen).toHaveBeenCalledWith('pagehide', expect.any(Function));
    expect(localStorage.getItem('signed-out-at')).not.toBeNull();
  });

  it('asks again when another tab signs in before the answer arrives', async () => {
    store();
    localStorage.setItem(OWNER, 'alice');
    let answer!: (res: Response) => void;
    fetchMock
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      .mockResolvedValueOnce(session('bob'));
    await open();

    localStorage.setItem(OWNER, 'bob');
    await act(async () => answer(session(null)));

    expect(stored()).toEqual(PRIVATE_KEYS);
    expect(localStorage.getItem(OWNER)).toBe('bob');
  });

  it('ignores an older check that fails while a newer one is pending', async () => {
    fetchMock.mockResolvedValueOnce(session('alice'));
    await open();
    let fail!: (error: Error) => void;
    fetchMock
      .mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)))
      .mockReturnValueOnce(new Promise(() => {}));
    await returnToTab();
    await returnToTab();

    await act(async () => fail(new TypeError('offline')));

    expect(pageHidden()).toBe(true);
  });

  it('leaves pages that a failed tab-return check mounted during the first load', async () => {
    localStorage.setItem(OWNER, 'alice');
    store();
    let answer!: (res: Response) => void;
    fetchMock
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(session(null));
    await open();
    await returnToTab();
    expect(seenByPage).toContain('x');
    // The first answer is out of date now, so it changes nothing.
    await act(async () => answer(session(null)));
    expect(stored()).toEqual(PRIVATE_KEYS);
    const listen = vi.spyOn(window, 'addEventListener');

    await returnToTab();

    expect(stored()).toEqual([]);
    expect(listen).toHaveBeenCalledWith('pagehide', expect.any(Function));
  });

  it('gives up on a check that hangs, also without AbortSignal.timeout', async () => {
    vi.useFakeTimers();
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      throw new TypeError('AbortSignal.timeout is not a function');
    });
    localStorage.setItem(OWNER, 'alice');
    store();
    fetchMock.mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('aborted')))),
    );

    await open();
    await act(() => vi.advanceTimersByTimeAsync(9_999));
    expect(seenByPage).toEqual([]);
    await act(() => vi.advanceTimersByTimeAsync(1));

    expect(seenByPage).toContain('x');
    expect(stored()).toEqual(PRIVATE_KEYS);
    vi.useRealTimers();
  });
});
