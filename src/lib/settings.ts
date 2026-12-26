// Settings storage.
// All preferences live in chrome.storage.local (extension-private storage);
// when chrome.storage is unavailable (unit tests, plain browser) they fall
// back to the page's localStorage exactly like the userscript did without GM
// storage. Legacy userscript localStorage keys are migrated once.
import { getChrome, getLocalStorage } from './env';
import {
  DEFAULT_THRESHOLD,
  parseThreshold,
  normalizeBatchScope,
  normalizeBatchLayout
} from './pure';

export const THRESHOLD_KEY = 'xhs-enhanced:popular-threshold';
export const FOCUS_KEY = 'xhs-enhanced:focus-popular';
export const BATCH_SCOPE_KEY = 'xhs-enhanced:batch-scope';
export const BATCH_LAYOUT_KEY = 'xhs-enhanced:batch-layout';
// Keys the options page and the content scripts share; read once at startup
// and kept fresh via storage.onChanged.
export const PREF_KEYS = Object.freeze([THRESHOLD_KEY, FOCUS_KEY, BATCH_SCOPE_KEY, BATCH_LAYOUT_KEY]);
export const STORAGE_KEYS = PREF_KEYS;

// Storage keys of the removed content-library ("保存入库") feature. Nothing
// reads them anymore; wipe any leftovers (including old stored credentials)
// once at startup.
const LEGACY_LIBRARY_KEYS = Object.freeze([
  'xhs-enhanced:library-base-url',
  'xhs-enhanced:library-username',
  'xhs-enhanced:library-account-id',
  'xhs-enhanced:library-password',
  'xhs-enhanced:library-refresh-token'
]);

function chromeStorage(): chrome.storage.StorageArea | null {
  const chrome = getChrome();
  try {
    if (chrome && chrome.storage && chrome.storage.local) return chrome.storage.local;
  } catch (_) {}
  return null;
}

// Preferences shared with the options page (threshold, focus mode).
let thresholdCache: number = DEFAULT_THRESHOLD;
let focusCache: boolean = false;
let batchScopeCache: 'cover' | 'inner' | 'all' = 'all';
let batchLayoutCache: 'notes' | 'flat' = 'flat';

function parseThresholdSafe(value: unknown): number {
  if (value == null) return DEFAULT_THRESHOLD;
  const parsed = parseThreshold(String(value));
  return parsed.ok ? parsed.value : DEFAULT_THRESHOLD;
}

function readLocal(key: string): string {
  const storage = getLocalStorage();
  if (!storage) return '';
  try {
    return String(storage.getItem(key) || '');
  } catch (_) {
    return '';
  }
}

function writeLocal(key: string, value: unknown): boolean {
  const storage = getLocalStorage();
  if (!storage) return false;
  try {
    storage.setItem(key, String(value == null ? '' : value));
    return true;
  } catch (_) {
    return false;
  }
}

function removeLocal(key: string): void {
  const storage = getLocalStorage();
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch (_) {}
}

// One-time migration: the userscript kept the preference keys in the page's
// localStorage. Move them into chrome.storage.local so all extension settings
// live in one place, then drop the legacy copies.
function migrateLegacyLocalStorage(): [string, string][] {
  const moved: [string, string][] = [];
  for (const key of PREF_KEYS) {
    const legacy = readLocal(key);
    if (legacy) {
      moved.push([key, legacy]);
    }
  }
  return moved;
}

// Remove leftovers of the removed content-library feature from every store.
function purgeLegacyLibraryKeys(store: chrome.storage.StorageArea | null) {
  if (store) {
    try {
      const result = store.remove(LEGACY_LIBRARY_KEYS.slice());
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch (_) {}
  }
  for (const key of LEGACY_LIBRARY_KEYS) removeLocal(key);
}

// Keep the cache live across contexts: the options page writes new settings
// while content scripts hold an old snapshot. Merge changed keys as they land.
function subscribeToChanges() {
  const chrome = getChrome();
  try {
    const onChanged = chrome && chrome.storage && chrome.storage.onChanged;
    if (!onChanged || typeof onChanged.addListener !== 'function') return;
    onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local' || !changes) return;
      for (const key of STORAGE_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(changes, key)) continue;
        const value = changes[key] ? changes[key].newValue : undefined;
        if (key === THRESHOLD_KEY) thresholdCache = parseThresholdSafe(value);
        else if (key === FOCUS_KEY) focusCache = value === true || value === '1';
        else if (key === BATCH_SCOPE_KEY) batchScopeCache = normalizeBatchScope(value);
        else if (key === BATCH_LAYOUT_KEY) batchLayoutCache = normalizeBatchLayout(value);
      }
    });
  } catch (_) {}
}
subscribeToChanges();

async function hydrate() {
  const store = chromeStorage();
  if (!store) {
    // Plain-browser/test fallback: read everything from localStorage.
    thresholdCache = parseThresholdSafe(readLocal(THRESHOLD_KEY));
    focusCache = readLocal(FOCUS_KEY) === '1';
    batchScopeCache = normalizeBatchScope(readLocal(BATCH_SCOPE_KEY));
    batchLayoutCache = normalizeBatchLayout(readLocal(BATCH_LAYOUT_KEY));
    purgeLegacyLibraryKeys(null);
    return;
  }
  let items: Record<string, unknown> = {};
  try {
    items = (await store.get(STORAGE_KEYS.slice())) || {};
  } catch (_) {
    items = {};
  }
  thresholdCache = parseThresholdSafe(items[THRESHOLD_KEY]);
  focusCache = items[FOCUS_KEY] === true || items[FOCUS_KEY] === '1';
  batchScopeCache = normalizeBatchScope(items[BATCH_SCOPE_KEY]);
  batchLayoutCache = normalizeBatchLayout(items[BATCH_LAYOUT_KEY]);
  const legacy = migrateLegacyLocalStorage();
  if (legacy.length) {
    const patch: Record<string, unknown> = {};
    for (const [key, value] of legacy) {
      if (items[key]) continue;
      patch[key] = value;
      if (key === THRESHOLD_KEY) thresholdCache = parseThresholdSafe(value);
      else if (key === FOCUS_KEY) focusCache = value === '1';
      else if (key === BATCH_SCOPE_KEY) batchScopeCache = normalizeBatchScope(value);
      else if (key === BATCH_LAYOUT_KEY) batchLayoutCache = normalizeBatchLayout(value);
    }
    if (Object.keys(patch).length) {
      let persisted = false;
      try {
        await store.set(patch);
        persisted = true;
      } catch (_) {}
      // Only drop the legacy copies once the extension store actually holds
      // them; otherwise keep localStorage as the fallback.
      if (persisted) {
        for (const [key] of legacy) removeLocal(key);
      }
    } else {
      for (const [key] of legacy) removeLocal(key);
    }
  }
  purgeLegacyLibraryKeys(store);
}

// Resolved once at startup; the content script waits for this before init().
export const ready = hydrate().catch(() => {});

function persist(patch: Record<string, unknown>): boolean {
  const store = chromeStorage();
  const entries = Object.entries(patch);
  if (store) {
    try {
      const result = store.set(patch);
      if (result && typeof result.catch === 'function') result.catch(() => {});
      return true;
    } catch (_) {
      return false;
    }
  }
  let ok = true;
  for (const [key, value] of entries) {
    if (!writeLocal(key, value == null ? '' : String(value))) ok = false;
  }
  return ok;
}

// --- Threshold / focus mode -------------------------------------------------
// Stored in chrome.storage.local so the options page (different origin) can
// read and write them; hydrated at startup, kept fresh via storage.onChanged,
// and simply falling back to localStorage when chrome.storage is unavailable
// (plain-browser / unit-test contexts).

export function readStoredThreshold(storage?: Storage | null): number {
  if (storage !== undefined) {
    // Explicit localStorage-like injection (unit tests / plain-browser fallback).
    if (!storage) return DEFAULT_THRESHOLD;
    try {
      const parsed = parseThreshold(storage.getItem(THRESHOLD_KEY));
      return parsed.ok ? parsed.value : DEFAULT_THRESHOLD;
    } catch (_) {
      return DEFAULT_THRESHOLD;
    }
  }
  return thresholdCache;
}

export function readStoredFocusPopular(storage?: Storage | null): boolean {
  if (storage !== undefined) {
    if (!storage) return false;
    try {
      return storage.getItem(FOCUS_KEY) === '1';
    } catch (_) {
      return false;
    }
  }
  return focusCache;
}

// Persist a threshold. Returns { ok, value, persisted }. The caller keeps
// rendering from readStoredThreshold().
export function writeStoredThreshold(value: unknown) {
  const parsed = parseThreshold(value);
  if (!parsed.ok) return { ok: false, value: thresholdCache, persisted: false };
  thresholdCache = parsed.value;
  return { ok: true, value: thresholdCache, persisted: persist({ [THRESHOLD_KEY]: String(thresholdCache) }) };
}

export function writeStoredFocusPopular(value: unknown) {
  focusCache = Boolean(value);
  return { ok: true, value: focusCache, persisted: persist({ [FOCUS_KEY]: focusCache ? '1' : '0' }) };
}

// --- Batch download scope ----------------------------------------------------
// Kept beside the threshold/focus prefs: same hydration/migration path. The
// options page does not surface it (scope is chosen in the batch bar itself),
// so it is hydrated the same way but has no dedicated writer UI elsewhere.
export function readStoredBatchScope(storage?: Storage | null): 'cover' | 'inner' | 'all' {
  if (storage !== undefined) {
    if (!storage) return 'all';
    try {
      return normalizeBatchScope(storage.getItem(BATCH_SCOPE_KEY));
    } catch (_) {
      return 'all';
    }
  }
  return batchScopeCache;
}

// Persist a scope. Returns { ok, value, persisted }.
export function writeStoredBatchScope(value: unknown) {
  batchScopeCache = normalizeBatchScope(value);
  return { ok: true, value: batchScopeCache, persisted: persist({ [BATCH_SCOPE_KEY]: batchScopeCache }) };
}

// --- Batch download layout ---------------------------------------------------
// Same hydration path as the batch scope. Read by the batch downloader at
// packaging time; written on the options page (批量下载组织方式).
export function readStoredBatchLayout(storage?: Storage | null): 'notes' | 'flat' {
  if (storage !== undefined) {
    if (!storage) return 'flat';
    try {
      return normalizeBatchLayout(storage.getItem(BATCH_LAYOUT_KEY));
    } catch (_) {
      return 'flat';
    }
  }
  return batchLayoutCache;
}

// Persist a layout. Returns { ok, value, persisted }.
export function writeStoredBatchLayout(value: unknown) {
  batchLayoutCache = normalizeBatchLayout(value);
  return { ok: true, value: batchLayoutCache, persisted: persist({ [BATCH_LAYOUT_KEY]: batchLayoutCache }) };
}
