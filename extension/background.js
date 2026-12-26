(() => {
  // src/lib/remote.ts
  var FETCH_MESSAGE = "xhs-enhanced:fetch";
  var COLLECT_NOTE_VIA_TAB_MESSAGE = "xhs-enhanced:collect-note-via-tab";
  var COLLECT_NOTE_MESSAGE = "xhs-enhanced:collect-note";

  // src/lib/zip.ts
  var MAX_ZIP_BYTES = 200 * 1024 * 1024;
  var CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) {
        c = c & 1 ? (3988292384 ^ c >>> 1) >>> 0 : c >>> 1;
      }
      table[n] = c >>> 0;
    }
    return table;
  })();

  // src/lib/listing.ts
  var LISTING_INJECT_FILES_MESSAGE = "xhs-enhanced:listing-inject-files";
  var LISTING_TRUSTED_CLICK_MESSAGE = "xhs-enhanced:listing-trusted-click";
  var LISTING_INSTALL_SKU_HOOK_MESSAGE = "xhs-enhanced:listing-install-sku-hook";
  var SKU_IMAGE_MAX_BYTES = 3 * 1024 * 1024;
  var SKU_IMAGE_RATIOS = Object.freeze([[1, 1], [3, 4]]);
  var LISTING_STEPS = Object.freeze([
    "idle",
    "folder",
    "upload",
    "create",
    "detail",
    "specs",
    "pricing",
    "service",
    "submit",
    "done"
  ]);

  // src/background/index.ts
  var MAX_BODY_BYTES = 32 * 1024 * 1024;
  var STATIC_EXACT_HOSTS = /* @__PURE__ */ new Set(["ci.xiaohongshu.com", "img.xiaohongshu.com", "qimg.xiaohongshu.com"]);
  var SAFE_METHODS = /* @__PURE__ */ new Set(["GET", "HEAD"]);
  function hostOf(url) {
    try {
      return new URL(url).hostname.toLowerCase();
    } catch (_) {
      return "";
    }
  }
  function isStaticCdn(url, method) {
    if (!SAFE_METHODS.has(method)) return false;
    if (!/^https:\/\//i.test(url)) return false;
    if (STATIC_EXACT_HOSTS.has(hostOf(url))) return true;
    return /^https:\/\/(?:[a-z0-9-]+\.)+xhscdn\.com(?::\d+)?(?:\/|$)/i.test(url) || /^https:\/\/xhscdn\.com(?::\d+)?(?:\/|$)/i.test(url) || /^https:\/\/(?:[a-z0-9-]+\.)+alicdn\.com(?::\d+)?(?:\/|$)/i.test(url) || /^https:\/\/alicdn\.com(?::\d+)?(?:\/|$)/i.test(url);
  }
  function originPattern(url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
      return parsed.origin + "/*";
    } catch (_) {
      return "";
    }
  }
  async function isAllowed(url, method) {
    if (isStaticCdn(url, method)) return true;
    const pattern = originPattern(url);
    if (!pattern) return false;
    try {
      return await chrome.permissions.contains({ origins: [pattern] });
    } catch (_) {
      return false;
    }
  }
  function base64FromBuffer(buffer) {
    const bytes = new Uint8Array(buffer);
    const chunk = 32768;
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += chunk) {
      const slice = bytes.subarray(offset, Math.min(offset + chunk, bytes.length));
      binary += String.fromCharCode.apply(null, slice);
    }
    return btoa(binary);
  }
  function contentLengthOf(response) {
    try {
      const header = response.headers && typeof response.headers.get === "function" ? response.headers.get("content-length") : null;
      const size = Number(header);
      return Number.isFinite(size) && size >= 0 ? size : -1;
    } catch (_) {
      return -1;
    }
  }
  async function handleFetch(request, sender) {
    const runtimeId = chrome.runtime && chrome.runtime.id;
    if (runtimeId && sender && sender.id && sender.id !== runtimeId) {
      return { ok: false, status: 0, error: "forbidden" };
    }
    const url = String(request.url || "");
    if (!/^https?:\/\//i.test(url)) {
      return { ok: false, status: 0, error: "network" };
    }
    const method = String(request.method || "GET").toUpperCase();
    if (!await isAllowed(url, method)) {
      return { ok: false, status: 0, error: "permission" };
    }
    const headers = request.headers && typeof request.headers === "object" ? request.headers : {};
    const timeout = Number(request.timeout) > 0 ? Math.min(Number(request.timeout), 6e4) : 2e4;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const fetchInit = {
        method,
        headers,
        credentials: "include",
        redirect: "follow",
        signal: controller.signal
      };
      if (typeof request.data === "string") fetchInit.body = request.data;
      const response = await fetch(url, fetchInit);
      const declaredLength = contentLengthOf(response);
      if (declaredLength > MAX_BODY_BYTES) {
        return { ok: false, status: response.status, error: "too-large" };
      }
      if (request.responseType === "arraybuffer") {
        const buffer = await response.arrayBuffer();
        if (buffer.byteLength > MAX_BODY_BYTES) {
          return { ok: false, status: response.status, error: "too-large" };
        }
        return {
          ok: response.ok,
          status: response.status,
          base64: base64FromBuffer(buffer),
          contentType: response.headers.get("content-type") || "",
          error: response.ok ? "" : "http"
        };
      }
      const text = await response.text();
      return {
        ok: response.ok,
        status: response.status,
        text: text.slice(0, MAX_BODY_BYTES),
        error: response.ok ? "" : "http"
      };
    } catch (error) {
      const aborted = error && (error.name === "AbortError" || error.code === 20);
      return { ok: false, status: 0, error: aborted ? "timeout" : "network" };
    } finally {
      clearTimeout(timer);
    }
  }
  function sleep(ms) {
    return new Promise((resolve) => {
      setTimeout(resolve, ms);
    });
  }
  async function handleCollectNoteViaTab(request) {
    const link = String(request && request.link || "");
    if (!/^https:\/\/(?:[a-z0-9-]+\.)+xiaohongshu\.com\//i.test(link)) {
      return { ok: false, error: "forbidden" };
    }
    const tabsApi = chrome.tabs;
    if (!tabsApi || typeof tabsApi.create !== "function" || typeof tabsApi.sendMessage !== "function") {
      return { ok: false, error: "unavailable" };
    }
    let tab;
    try {
      tab = await tabsApi.create({ url: link, active: false });
    } catch (_) {
      return { ok: false, error: "tab-create-failed" };
    }
    const tabId = tab && typeof tab.id === "number" ? tab.id : null;
    if (tabId == null) {
      try {
        if (tabsApi.remove) await tabsApi.remove(tab.id);
      } catch (_) {
      }
      return { ok: false, error: "tab-create-failed" };
    }
    try {
      const deadline = Date.now() + 25e3;
      let lastError = "timeout";
      while (Date.now() < deadline) {
        try {
          const response = await tabsApi.sendMessage(tabId, { type: COLLECT_NOTE_MESSAGE });
          if (response && response.ok && response.note && Array.isArray(response.note.imageList)) {
            return { ok: true, note: response.note, source: "tab" };
          }
          lastError = response && response.error || "no-state";
          if (response && response.error === "no-state") break;
          await sleep(700);
        } catch (_) {
          lastError = "unreachable";
          await sleep(400);
        }
      }
      return { ok: false, error: lastError };
    } finally {
      try {
        await tabsApi.remove(tabId);
      } catch (_) {
      }
    }
  }
  function openOptionsPageFromBackground() {
    try {
      const runtime = chrome.runtime;
      if (runtime && typeof runtime.openOptionsPage === "function") {
        runtime.openOptionsPage();
        return;
      }
    } catch (_) {
    }
    try {
      if (chrome.tabs && typeof chrome.tabs.create === "function" && chrome.runtime && typeof chrome.runtime.getURL === "function") {
        chrome.tabs.create({ url: chrome.runtime.getURL("options.html") });
      }
    } catch (_) {
    }
  }
  try {
    const action = chrome.action;
    if (action && action.onClicked && typeof action.onClicked.addListener === "function") {
      action.onClicked.addListener(() => openOptionsPageFromBackground());
    }
  } catch (_) {
  }
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message) return void 0;
    if (message.type === FETCH_MESSAGE) {
      handleFetch(message, sender || {}).then(sendResponse, () => sendResponse({ ok: false, status: 0, error: "network" }));
      return true;
    }
    if (message.type === LISTING_INJECT_FILES_MESSAGE) {
      const api = typeof chrome !== "undefined" ? chrome : null;
      const tabId = sender && sender.tab && sender.tab.id;
      if (!api || !api.scripting || !api.scripting.executeScript || !tabId) {
        sendResponse({ ok: false, error: "scripting unavailable" });
        return false;
      }
      api.scripting.executeScript({
        target: { tabId },
        world: "MAIN",
        func: (items) => {
          const inputs = document.querySelectorAll("input[type=file]");
          const input = inputs[inputs.length - 1];
          if (!input) return false;
          const dt = new DataTransfer();
          for (const it of items) {
            const bin = atob(it.b64);
            const arr = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
            dt.items.add(new File([arr], it.name, { type: it.type }));
          }
          input.files = dt.files;
          input.dispatchEvent(new Event("change", { bubbles: true }));
          return true;
        },
        args: [message.items || []]
      }).then((results) => {
        sendResponse({ ok: Boolean(results && results[0] && results[0].result) });
      }, () => sendResponse({ ok: false }));
      return true;
    }
    if (message.type === LISTING_INSTALL_SKU_HOOK_MESSAGE) {
      const api = typeof chrome !== "undefined" ? chrome : null;
      const tabId = sender && sender.tab && sender.tab.id;
      if (!api || !api.scripting || !api.scripting.executeScript || !tabId) {
        sendResponse({ ok: false });
        return false;
      }
      api.scripting.executeScript({
        target: { tabId },
        world: "MAIN",
        func: () => {
          if (window.__xhsSkuHookInstalled) return true;
          window.__xhsSkuHookInstalled = true;
          function send(body) {
            try {
              window.postMessage({ __xhsEnhancedSku: true, body }, "*");
            } catch (e) {
            }
            try {
              document.documentElement.setAttribute("data-xhs-variant-body", body);
            } catch (e) {
            }
            try {
              document.dispatchEvent(new CustomEvent("xhs-enhanced-sku-body", { detail: body }));
            } catch (e) {
            }
          }
          const xhrName = String.fromCharCode(88, 77, 76) + "HttpRequest";
          const XhrCtor = window[xhrName];
          const Open = XhrCtor.prototype.open;
          XhrCtor.prototype.open = function(method, url) {
            try {
              if (String(url || "").indexOf("/toc/variant") >= 0) {
                this.__xhsSkuUrl = String(url);
                this.addEventListener("load", function() {
                  try {
                    if (this.responseText) send(this.responseText);
                  } catch (e) {
                  }
                });
              }
            } catch (e) {
            }
            return Open.apply(this, arguments);
          };
          const NativeFetch = window.fetch;
          if (typeof NativeFetch === "function") {
            window.fetch = function(input, init) {
              const p = NativeFetch.apply(this, arguments);
              try {
                const u = String(input && input.url || input || "");
                if (u.indexOf("/toc/variant") >= 0) {
                  p.then((r) => r.clone().text().then(send)).catch(() => {
                  });
                }
              } catch (e) {
              }
              return p;
            };
          }
          return true;
        }
      }).then((results) => {
        sendResponse({ ok: Boolean(results && results[0] && results[0].result) });
      }, () => sendResponse({ ok: false }));
      return true;
    }
    if (message.type === LISTING_TRUSTED_CLICK_MESSAGE) {
      const api = typeof chrome !== "undefined" ? chrome : null;
      const tabId = sender && sender.tab && sender.tab.id;
      const points = Array.isArray(message.points) ? message.points : [];
      if (!api || !api.debugger || !api.debugger.attach || !tabId || !points.length) {
        sendResponse({ ok: false, error: "debugger unavailable" });
        return false;
      }
      const target = { tabId };
      const detach = (ok) => {
        try {
          api.debugger.detach(target, () => sendResponse({ ok }));
        } catch (_) {
          sendResponse({ ok });
        }
      };
      api.debugger.attach(target, "1.3", () => {
        if (api.runtime && api.runtime.lastError) {
          sendResponse({ ok: false, error: "attach failed" });
          return;
        }
        let index = 0;
        const next = () => {
          if (index >= points.length) return detach(true);
          const p = points[index++];
          const base = {
            x: p.x,
            y: p.y,
            button: "left",
            clickCount: 1,
            pointerType: "mouse",
            buttons: 1
          };
          if (p.hover) {
            api.debugger.sendCommand(
              target,
              "Input.dispatchMouseEvent",
              Object.assign({ type: "mouseMoved", buttons: 0 }, base),
              () => {
                if (api.runtime && api.runtime.lastError) return detach(false);
                setTimeout(next, 60);
              }
            );
            return;
          }
          api.debugger.sendCommand(target, "Input.dispatchMouseEvent", Object.assign({ type: "mousePressed", buttons: 1 }, base), () => {
            if (api.runtime && api.runtime.lastError) return detach(false);
            api.debugger.sendCommand(target, "Input.dispatchMouseEvent", Object.assign({ type: "mouseReleased", buttons: 0 }, base), () => {
              if (api.runtime && api.runtime.lastError) return detach(false);
              setTimeout(next, 30);
            });
          });
        };
        next();
      });
      return true;
    }
    if (message.type === COLLECT_NOTE_VIA_TAB_MESSAGE) {
      const runtimeId = chrome.runtime && chrome.runtime.id;
      if (runtimeId && sender && sender.id && sender.id !== runtimeId) {
        sendResponse({ ok: false, error: "forbidden" });
        return false;
      }
      handleCollectNoteViaTab(message).then(sendResponse, () => sendResponse({ ok: false, error: "network" }));
      return true;
    }
    return void 0;
  });
})();
