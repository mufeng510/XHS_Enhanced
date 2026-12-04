(() => {
  // src/lib/env.js
  function getChrome() {
    try {
      const candidate = globalThis.chrome;
      if (candidate && typeof candidate === "object") return candidate;
    } catch (_) {
    }
    return null;
  }
  function getLocalStorage() {
    try {
      return globalThis.localStorage || null;
    } catch (_) {
      return null;
    }
  }

  // src/lib/text.js
  function normalizeSpace(value) {
    return String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  }

  // src/lib/pure.js
  var DEFAULT_THRESHOLD = 100;
  function parseThreshold(value) {
    const text = String(value == null ? "" : value);
    if (!/^(?:0|[1-9]\d*)$/.test(text)) return { ok: false };
    const parsed = Number(text);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? { ok: true, value: parsed } : { ok: false };
  }
  var BATCH_LAYOUT_VALUES = Object.freeze(["notes", "flat"]);
  function normalizeBatchLayout(value) {
    const text = String(value == null ? "" : value).trim().toLowerCase();
    return text === "notes" ? "notes" : "flat";
  }
  var BATCH_SCOPE_VALUES = Object.freeze(["cover", "inner", "all"]);
  function normalizeBatchScope(value) {
    const text = String(value == null ? "" : value).trim().toLowerCase();
    return text === "cover" || text === "inner" ? text : "all";
  }

  // src/lib/settings.js
  var THRESHOLD_KEY = "xhs-enhanced:popular-threshold";
  var FOCUS_KEY = "xhs-enhanced:focus-popular";
  var BATCH_SCOPE_KEY = "xhs-enhanced:batch-scope";
  var BATCH_LAYOUT_KEY = "xhs-enhanced:batch-layout";
  var PREF_KEYS = Object.freeze([THRESHOLD_KEY, FOCUS_KEY, BATCH_SCOPE_KEY, BATCH_LAYOUT_KEY]);
  var STORAGE_KEYS = PREF_KEYS;
  var LEGACY_LIBRARY_KEYS = Object.freeze([
    "xhs-enhanced:library-base-url",
    "xhs-enhanced:library-username",
    "xhs-enhanced:library-account-id",
    "xhs-enhanced:library-password",
    "xhs-enhanced:library-refresh-token"
  ]);
  function chromeStorage() {
    const chrome = getChrome();
    try {
      if (chrome && chrome.storage && chrome.storage.local) return chrome.storage.local;
    } catch (_) {
    }
    return null;
  }
  var thresholdCache = DEFAULT_THRESHOLD;
  var focusCache = false;
  var batchScopeCache = "all";
  var batchLayoutCache = "flat";
  function parseThresholdSafe(value) {
    if (value == null) return DEFAULT_THRESHOLD;
    const parsed = parseThreshold(String(value));
    return parsed.ok ? parsed.value : DEFAULT_THRESHOLD;
  }
  function readLocal(key) {
    const storage = getLocalStorage();
    if (!storage) return "";
    try {
      return String(storage.getItem(key) || "");
    } catch (_) {
      return "";
    }
  }
  function writeLocal(key, value) {
    const storage = getLocalStorage();
    if (!storage) return false;
    try {
      storage.setItem(key, String(value == null ? "" : value));
      return true;
    } catch (_) {
      return false;
    }
  }
  function removeLocal(key) {
    const storage = getLocalStorage();
    if (!storage) return;
    try {
      storage.removeItem(key);
    } catch (_) {
    }
  }
  function migrateLegacyLocalStorage() {
    const moved = [];
    for (const key of PREF_KEYS) {
      const legacy = readLocal(key);
      if (legacy) {
        moved.push([key, legacy]);
      }
    }
    return moved;
  }
  function purgeLegacyLibraryKeys(store) {
    if (store) {
      try {
        const result = store.remove(LEGACY_LIBRARY_KEYS.slice());
        if (result && typeof result.catch === "function") result.catch(() => {
        });
      } catch (_) {
      }
    }
    for (const key of LEGACY_LIBRARY_KEYS) removeLocal(key);
  }
  function subscribeToChanges() {
    const chrome = getChrome();
    try {
      const onChanged = chrome && chrome.storage && chrome.storage.onChanged;
      if (!onChanged || typeof onChanged.addListener !== "function") return;
      onChanged.addListener((changes, areaName) => {
        if (areaName !== "local" || !changes) return;
        for (const key of STORAGE_KEYS) {
          if (!Object.prototype.hasOwnProperty.call(changes, key)) continue;
          const value = changes[key] ? changes[key].newValue : void 0;
          if (key === THRESHOLD_KEY) thresholdCache = parseThresholdSafe(value);
          else if (key === FOCUS_KEY) focusCache = value === true || value === "1";
          else if (key === BATCH_SCOPE_KEY) batchScopeCache = normalizeBatchScope(value);
          else if (key === BATCH_LAYOUT_KEY) batchLayoutCache = normalizeBatchLayout(value);
        }
      });
    } catch (_) {
    }
  }
  subscribeToChanges();
  async function hydrate() {
    const store = chromeStorage();
    if (!store) {
      thresholdCache = parseThresholdSafe(readLocal(THRESHOLD_KEY));
      focusCache = readLocal(FOCUS_KEY) === "1";
      batchScopeCache = normalizeBatchScope(readLocal(BATCH_SCOPE_KEY));
      batchLayoutCache = normalizeBatchLayout(readLocal(BATCH_LAYOUT_KEY));
      purgeLegacyLibraryKeys(null);
      return;
    }
    let items = {};
    try {
      items = await store.get(STORAGE_KEYS.slice()) || {};
    } catch (_) {
      items = {};
    }
    thresholdCache = parseThresholdSafe(items[THRESHOLD_KEY]);
    focusCache = items[FOCUS_KEY] === true || items[FOCUS_KEY] === "1";
    batchScopeCache = normalizeBatchScope(items[BATCH_SCOPE_KEY]);
    batchLayoutCache = normalizeBatchLayout(items[BATCH_LAYOUT_KEY]);
    const legacy = migrateLegacyLocalStorage();
    if (legacy.length) {
      const patch = {};
      for (const [key, value] of legacy) {
        if (items[key]) continue;
        patch[key] = value;
        if (key === THRESHOLD_KEY) thresholdCache = parseThresholdSafe(value);
        else if (key === FOCUS_KEY) focusCache = value === "1";
        else if (key === BATCH_SCOPE_KEY) batchScopeCache = normalizeBatchScope(value);
        else if (key === BATCH_LAYOUT_KEY) batchLayoutCache = normalizeBatchLayout(value);
      }
      if (Object.keys(patch).length) {
        let persisted = false;
        try {
          await store.set(patch);
          persisted = true;
        } catch (_) {
        }
        if (persisted) {
          for (const [key] of legacy) removeLocal(key);
        }
      } else {
        for (const [key] of legacy) removeLocal(key);
      }
    }
    purgeLegacyLibraryKeys(store);
  }
  var ready = hydrate().catch(() => {
  });
  function persist(patch) {
    const store = chromeStorage();
    const entries = Object.entries(patch);
    if (store) {
      try {
        const result = store.set(patch);
        if (result && typeof result.catch === "function") result.catch(() => {
        });
        return true;
      } catch (_) {
        return false;
      }
    }
    let ok = true;
    for (const [key, value] of entries) {
      if (!writeLocal(key, value == null ? "" : String(value))) ok = false;
    }
    return ok;
  }
  function readStoredThreshold(storage) {
    if (storage !== void 0) {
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
  function writeStoredThreshold(value) {
    const parsed = parseThreshold(value);
    if (!parsed.ok) return { ok: false, value: thresholdCache, persisted: false };
    thresholdCache = parsed.value;
    return { ok: true, value: thresholdCache, persisted: persist({ [THRESHOLD_KEY]: String(thresholdCache) }) };
  }
  function readStoredBatchLayout(storage) {
    if (storage !== void 0) {
      if (!storage) return "flat";
      try {
        return normalizeBatchLayout(storage.getItem(BATCH_LAYOUT_KEY));
      } catch (_) {
        return "flat";
      }
    }
    return batchLayoutCache;
  }
  function writeStoredBatchLayout(value) {
    batchLayoutCache = normalizeBatchLayout(value);
    return { ok: true, value: batchLayoutCache, persisted: persist({ [BATCH_LAYOUT_KEY]: batchLayoutCache }) };
  }

  // src/options/options.js
  var els = {
    threshold: document.getElementById("popular-threshold"),
    thresholdStatus: document.getElementById("threshold-status"),
    layoutStatus: document.getElementById("layout-status"),
    layoutNotes: document.getElementById("batch-layout-notes"),
    layoutFlat: document.getElementById("batch-layout-flat")
  };
  function setPrefStatus(node, message, isError) {
    if (!node) return;
    node.textContent = message || "";
    if (isError) node.setAttribute("data-error", "true");
    else node.removeAttribute("data-error");
  }
  function onThresholdChange() {
    const raw = normalizeSpace(els.threshold ? els.threshold.value : "");
    const parsed = parseThreshold(raw);
    if (!parsed.ok) {
      setPrefStatus(els.thresholdStatus, "热门阈值需为非负整数（例如 100），未保存", true);
      return;
    }
    const persisted = writeStoredThreshold(parsed.value).persisted;
    setPrefStatus(els.thresholdStatus, persisted ? "已保存，所有页面即时生效" : "已应用，但未能持久化（存储不可用）", !persisted);
  }
  function onLayoutChange() {
    const layout = els.layoutFlat && els.layoutFlat.checked ? "flat" : "notes";
    const result = writeStoredBatchLayout(layout);
    setPrefStatus(
      els.layoutStatus,
      result.persisted ? result.value === "flat" ? "已保存：平铺到同一个文件夹，所有页面即时生效" : "已保存：按笔记建文件夹，所有页面即时生效" : "已应用，但未能持久化（存储不可用）",
      !result.persisted
    );
  }
  function fillForm() {
    if (els.threshold) els.threshold.value = String(readStoredThreshold());
    const layout = readStoredBatchLayout();
    if (els.layoutNotes && els.layoutFlat) {
      els.layoutNotes.checked = layout !== "flat";
      els.layoutFlat.checked = layout === "flat";
    }
  }
  ready.then(() => {
    fillForm();
  });
  if (els.threshold) els.threshold.addEventListener("change", onThresholdChange);
  if (els.layoutNotes) els.layoutNotes.addEventListener("change", onLayoutChange);
  if (els.layoutFlat) els.layoutFlat.addEventListener("change", onLayoutChange);
})();
