import { useState, useCallback } from 'react';
import { ASK_HISTORY_PREFIX, removeLegacyAskStorage } from '../../../utils/private-storage';
import type { Source } from '../types';

export interface AskHistoryEntry {
  question: string;
  answer: string;
  sources: Source[];
  timestamp: number;
  shareUrl?: string;
}

const MAX_ENTRIES = 20;

function loadHistory(storageKey: string): AskHistoryEntry[] {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveHistory(storageKey: string, entries: AskHistoryEntry[]): void {
  localStorage.setItem(storageKey, JSON.stringify(entries.slice(0, MAX_ENTRIES)));
}

export function useAskHistory(repo: string, login: string) {
  const storageKey = `${ASK_HISTORY_PREFIX}${login}:${repo}`;
  const [history, setHistory] = useState<AskHistoryEntry[]>(() => {
    removeLegacyAskStorage();
    return loadHistory(storageKey);
  });

  const addEntry = useCallback(
    (entry: AskHistoryEntry) => {
      setHistory((prev) => {
        // Remove older entry with the same question to avoid duplicates
        const deduped = prev.filter(
          (e) => e.question.trim().toLowerCase() !== entry.question.trim().toLowerCase(),
        );
        const next = [entry, ...deduped].slice(0, MAX_ENTRIES);
        saveHistory(storageKey, next);
        return next;
      });
    },
    [storageKey],
  );

  const updateEntry = useCallback(
    (question: string, patch: Partial<AskHistoryEntry>) => {
      setHistory((prev) => {
        const next = prev.map((e) =>
          e.question.trim().toLowerCase() === question.trim().toLowerCase()
            ? { ...e, ...patch }
            : e,
        );
        saveHistory(storageKey, next);
        return next;
      });
    },
    [storageKey],
  );

  const clearHistory = useCallback(() => {
    localStorage.removeItem(storageKey);
    setHistory([]);
  }, [storageKey]);

  return { history, addEntry, updateEntry, clearHistory };
}
