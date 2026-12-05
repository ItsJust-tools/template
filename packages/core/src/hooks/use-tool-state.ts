'use client';

import { useCallback, useMemo, useRef, useState, useEffect } from 'react';
import type { AutoSaveOptions, ToolState } from '../types';
import { defaultAutoSaveOptions } from '../types';
import { StorageManager } from '../engines/storage-manager';

const HISTORY_KEY = (key: string) => `itsjust:history:${key}`;
const NAMESPACE_KEY = 'itsjust:storage-namespace';

/**
 * Classify a storage write error into a stable reason so callers can surface
 * a user-facing warning. QuotaExceededError (private browsing / low disk) and
 * SecurityError (storage disabled) are the two most common defensive cases.
 */
function classifyStorageError(error: unknown): 'quota' | 'unavailable' {
  if (error instanceof DOMException) {
    if (error.name === 'QuotaExceededError') return 'quota';
    if (error.name === 'SecurityError') return 'unavailable';
  }
  return 'unavailable';
}

function initStorageNamespace(): string {
  if (typeof window === 'undefined') return 'default';
  try {
    const existing = localStorage.getItem(NAMESPACE_KEY);
    if (existing) return existing;
    const created =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `ns-${Date.now()}`;
    localStorage.setItem(NAMESPACE_KEY, created);
    return created;
  } catch {
    return 'default';
  }
}

/**
 * Hook that manages tool state with undo/redo, auto-save to localStorage, and
 * dirty-state tracking. Callers must treat state as immutable — never mutate
 * objects in-place or the dirty check will break.
 *
 * @param initial - The initial state value shown on first load.
 * @param options - Auto-save key, debounce, history limits, and schema version.
 *
 * @example
 * const state = useToolState({ text: '' }, { key: 'my-tool', debounceMs: 1000 });
 * state.setData(prev => ({ ...prev, text: 'hello' }));
 * state.undo();
 */
export function useToolState<T>(initial: T, options: Partial<AutoSaveOptions> = {}): ToolState<T> {
  const opts = useMemo(() => ({ ...defaultAutoSaveOptions, ...options }), [options]);
  // Destructure into stable locals so effect/callback dependency arrays can
  // reference individual values instead of the volatile `opts` object.
  const {
    key,
    version,
    enabled,
    debounceMs,
    maxWaitMs,
    maxHistoryEntries,
    onStorageWarning,
    storageManager,
    historyNamespace,
  } = opts;
  const historyStorageOpt = opts.historyStorage;
  const [storageNamespace] = useState(initStorageNamespace);
  const storage = useMemo(
    () =>
      storageManager ??
      new StorageManager(`itsjust:${storageNamespace}:${key}`, version ?? '1.0.0'),
    [storageManager, key, version, storageNamespace]
  );
  const historyStorage = useMemo(
    () => historyStorageOpt ?? (typeof window !== 'undefined' ? localStorage : undefined),
    [historyStorageOpt]
  );
  const historyPrefix = historyNamespace ?? storageNamespace;
  const [data, setDataInternal] = useState<T>(initial);
  const historyRef = useRef<T[]>([initial]);
  const futureRef = useRef<T[]>([]);
  const [savedData, setSavedData] = useState<T>(initial);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [lastSaved, setLastSaved] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const firstDirtyAtRef = useRef<number | null>(null);
  const initializedRef = useRef(false);

  // Reference comparison is correct here because setData always produces a new
  // object (via functional update or direct assignment). Immutability is enforced
  // by the API contract — callers must never mutate state in-place.
  const isDirty = data !== savedData;
  const maxHistory = Math.max(1, maxHistoryEntries ?? 50);

  useEffect(() => {
    if (!enabled) return;
    try {
      if (!historyStorage) return;
      const raw = historyStorage.getItem(HISTORY_KEY(`${historyPrefix}:${key}`));
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.history) && parsed.history.length > 0) {
          historyRef.current = parsed.history;
          futureRef.current = parsed.future ?? [];
          const current = historyRef.current[historyRef.current.length - 1]!;
          setDataInternal(current);
          setSavedData(current);
          setCanUndo(historyRef.current.length > 1);
          setCanRedo(futureRef.current.length > 0);
          return;
        }
      }
      // Fallback: load from storage manager if no history exists
      const stored = storage.loadEntry<T>(key, version);
      if (stored.status === 'ok' && stored.data !== null) {
        setDataInternal(stored.data);
        setSavedData(stored.data);
        historyRef.current = [stored.data];
      }
      if (stored.status === 'corrupt') {
        console.warn(`[useToolState] Corrupt persisted state detected for "${key}"`);
      }
    } catch {
      // ignore corrupted history/storage
    } finally {
      initializedRef.current = true;
    }
  }, [enabled, key, version, storage, historyPrefix, historyStorage]);

  // Persist history on change
  const persistHistory = useCallback(async () => {
    try {
      if (!historyStorage) return false;
      historyStorage.setItem(
        HISTORY_KEY(`${historyPrefix}:${key}`),
        JSON.stringify({ history: historyRef.current, future: futureRef.current })
      );
      return true;
    } catch (error) {
      const reason = classifyStorageError(error);
      if (reason === 'quota') {
        console.warn(`[useToolState] Quota exceeded persisting history for "${key}"`);
      } else {
        console.warn(`[useToolState] Failed to persist history for "${key}"`, error);
      }
      onStorageWarning?.(reason);
      return false;
    }
  }, [key, historyPrefix, historyStorage, onStorageWarning]);

  useEffect(() => {
    if (!enabled) return;
    if (!initializedRef.current) return;
    const now = Date.now();
    if (firstDirtyAtRef.current === null) {
      firstDirtyAtRef.current = now;
    }
    const elapsed = now - firstDirtyAtRef.current;
    const remainingMaxWait = Math.max(0, maxWaitMs - elapsed);
    const delay = Math.min(debounceMs, remainingMaxWait);

    timerRef.current = setTimeout(async () => {
      setIsSaving(true);
      try {
        await storage.save(key, data, version);
        setSavedData(data);
        setLastSaved(new Date().toISOString());
        await persistHistory();
        firstDirtyAtRef.current = null;
      } catch (error) {
        const reason = classifyStorageError(error);
        if (reason === 'quota') {
          console.warn(`[useToolState] Quota exceeded saving state for "${key}"`);
        }
        onStorageWarning?.(reason);
      } finally {
        setIsSaving(false);
      }
    }, delay);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [
    data,
    enabled,
    debounceMs,
    maxWaitMs,
    key,
    version,
    persistHistory,
    storage,
    onStorageWarning,
  ]);

  // Clear timer when auto-save is disabled
  useEffect(() => {
    if (!enabled && timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
      firstDirtyAtRef.current = null;
      setIsSaving(false);
    }
  }, [enabled]);

  // Warn before closing if there are unsaved changes
  useEffect(() => {
    if (!isDirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [isDirty]);

  const setData = useCallback(
    (updater: T | ((prev: T) => T)) => {
      setDataInternal((prev) => {
        const next = typeof updater === 'function' ? (updater as (prev: T) => T)(prev) : updater;
        historyRef.current = [...historyRef.current, next].slice(-maxHistory);
        futureRef.current = [];
        setCanUndo(historyRef.current.length > 1);
        setCanRedo(false);
        return next;
      });
    },
    [maxHistory]
  );

  const undo = useCallback(() => {
    const history = historyRef.current;
    if (history.length <= 1) return;
    const popped = history[history.length - 1];
    if (popped === undefined) return;
    const nextHistory = history.slice(0, -1);
    const nextFuture = [...futureRef.current, popped];
    historyRef.current = nextHistory;
    futureRef.current = nextFuture;
    const prev = nextHistory[nextHistory.length - 1];
    if (prev === undefined) return;
    setDataInternal(prev);
    setCanUndo(nextHistory.length > 1);
    setCanRedo(nextFuture.length > 0);
  }, []);

  const redo = useCallback(() => {
    const future = futureRef.current;
    if (!future.length) return;
    const next = future[future.length - 1];
    if (next === undefined) return;
    const nextFuture = future.slice(0, -1);
    const nextHistory = [...historyRef.current, next];
    futureRef.current = nextFuture;
    historyRef.current = nextHistory;
    setDataInternal(next);
    setCanUndo(nextHistory.length > 1);
    setCanRedo(nextFuture.length > 0);
  }, []);

  const clearHistory = useCallback(() => {
    historyRef.current = [data];
    futureRef.current = [];
    setSavedData(data);
    setCanUndo(false);
    setCanRedo(false);
  }, [data]);

  const saveNow = useCallback(async () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setIsSaving(true);
    try {
      await storage.save(key, data, version);
      setSavedData(data);
      setLastSaved(new Date().toISOString());
      await persistHistory();
      firstDirtyAtRef.current = null;
    } catch (error) {
      // storage failure is silent by design — caller can observe isDirty
      onStorageWarning?.(classifyStorageError(error));
    } finally {
      setIsSaving(false);
    }
  }, [key, version, data, persistHistory, storage, onStorageWarning]);

  return {
    data,
    setData,
    undo,
    redo,
    canUndo,
    canRedo,
    clearHistory,
    lastSaved,
    isDirty,
    isSaving,
    saveNow,
  };
}
