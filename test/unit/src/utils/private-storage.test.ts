// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listenForSignOut } from '../../../../src/utils/private-storage.js';

function restoreFromCache() {
  const event = new Event('pageshow');
  Object.defineProperty(event, 'persisted', { value: true });
  window.dispatchEvent(event);
}

describe('listenForSignOut', () => {
  let stop: () => void;

  beforeEach(() => {
    localStorage.clear();
    // jsdom does not implement navigation and logs an error instead.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem('signed-out-at', '1');
    stop = listenForSignOut();
    localStorage.setItem('ask-history:alice:org/secret', '[]');
  });

  afterEach(() => {
    stop();
    vi.restoreAllMocks();
  });

  it('keeps data when a page is restored without a sign-out in between', () => {
    restoreFromCache();
    expect(localStorage.getItem('ask-history:alice:org/secret')).toBe('[]');
  });

  it('clears data when a page is restored after a sign-out', () => {
    localStorage.setItem('signed-out-at', '2');
    restoreFromCache();
    expect(localStorage.getItem('ask-history:alice:org/secret')).toBeNull();
  });

  it('clears data when another tab signs out', () => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'signed-out-at', newValue: '2' }));
    expect(localStorage.getItem('ask-history:alice:org/secret')).toBeNull();
  });
});
