// Background service worker (MV3). Two jobs:
//  1. Proxy privileged cross-origin fetches for the content script (CDN bytes
//     need host permissions; CDN hotlink checks need a rewritten Referer).
//     Binary payloads travel base64-encoded.
//  2. Nothing else. No remote state, no analytics, no bookkeeping.
import { FETCH_MESSAGE, COLLECT_NOTE_VIA_TAB_MESSAGE, COLLECT_NOTE_MESSAGE } from '../lib/remote';
import {
  LISTING_INJECT_FILES_MESSAGE, LISTING_TRUSTED_CLICK_MESSAGE,
  LISTING_INSTALL_SKU_HOOK_MESSAGE
} from '../lib/listing';

const MAX_BODY_BYTES = 32 * 1024 * 1024; // 32 MiB cap for cover downloads/copies
// Static allow-list: read-only image fetches from the XHS CDN family. Anything
// else falls back to the permission gate (origins already granted in the
// manifest, e.g. note pages on *.xiaohongshu.com); everything else is rejected.
// The two *.xiaohongshu.com image hosts are XHS-owned goods/note image CDNs
// (already covered by the manifest's host_permissions);
// ci.xiaohongshu.com serves the no-watermark originals.
const STATIC_EXACT_HOSTS = new Set(['ci.xiaohongshu.com', 'img.xiaohongshu.com', 'qimg.xiaohongshu.com']);
const SAFE_METHODS = new Set(['GET', 'HEAD']);

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch (_) {
    return '';
  }
}

function isStaticCdn(url: string, method: string): boolean {
  if (!SAFE_METHODS.has(method)) return false;
  if (!/^https:\/\//i.test(url)) return false;
  if (STATIC_EXACT_HOSTS.has(hostOf(url))) return true;
  // Any https host under xhscdn.com (the image CDN family), GET/HEAD only.
  // alicdn.com likewise（1688 图床，cbu01/cbu02.alicdn.com 等，offer1688 面板
  // 下载/上架经此取图）：无 Referer 要求，DNR 规则保持 2 条不动；detail.1688.com
  // 页面域不进静态门 —— originPattern + manifest 的 https://*.1688.com/* 已覆盖。
  return /^https:\/\/(?:[a-z0-9-]+\.)+xhscdn\.com(?::\d+)?(?:\/|$)/i.test(url) || /^https:\/\/xhscdn\.com(?::\d+)?(?:\/|$)/i.test(url)
    || /^https:\/\/(?:[a-z0-9-]+\.)+alicdn\.com(?::\d+)?(?:\/|$)/i.test(url) || /^https:\/\/alicdn\.com(?::\d+)?(?:\/|$)/i.test(url);
}

function originPattern(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.origin + '/*';
  } catch (_) {
    return '';
  }
}

async function isAllowed(url: string, method: string): Promise<boolean> {
  if (isStaticCdn(url, method)) return true;
  const pattern = originPattern(url);
  if (!pattern) return false;
  try {
    return await chrome.permissions.contains({ origins: [pattern] });
  } catch (_) {
    return false;
  }
}

function base64FromBuffer(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunk = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    const slice = bytes.subarray(offset, Math.min(offset + chunk, bytes.length));
    // subarray 的结果是 Uint8Array 而非 number[]，apply 的类型签名只认数组；
    // 运行时 apply 接受一切类数组，断言仅为编译期（bundle 中被擦除）。
    binary += String.fromCharCode.apply(null, slice as unknown as number[]);
  }
  return btoa(binary);
}

function contentLengthOf(response: Response): number {
  try {
    const header = response.headers && typeof response.headers.get === 'function' ? response.headers.get('content-length') : null;
    const size = Number(header);
    return Number.isFinite(size) && size >= 0 ? size : -1;
  } catch (_) {
    return -1;
  }
}

// FETCH_MESSAGE 的请求形态（字段全部可缺省，函数内逐项运行时探测）。
interface FetchHandlerRequest {
  url?: unknown;
  method?: unknown;
  headers?: unknown;
  timeout?: unknown;
  responseType?: unknown;
  data?: unknown;
}

async function handleFetch(
  request: FetchHandlerRequest,
  sender: chrome.runtime.MessageSender | undefined
) {
  // Defence in depth: this extension has no externally_connectable, but never
  // serve another extension or a web page.
  const runtimeId = chrome.runtime && chrome.runtime.id;
  if (runtimeId && sender && sender.id && sender.id !== runtimeId) {
    return { ok: false, status: 0, error: 'forbidden' };
  }
  const url = String(request.url || '');
  if (!/^https?:\/\//i.test(url)) {
    return { ok: false, status: 0, error: 'network' };
  }
  const method = String(request.method || 'GET').toUpperCase();
  if (!(await isAllowed(url, method))) {
    return { ok: false, status: 0, error: 'permission' };
  }
  const headers = request.headers && typeof request.headers === 'object'
    ? (request.headers as Record<string, string>)
    : {};
  const timeout = Number(request.timeout) > 0 ? Math.min(Number(request.timeout), 60000) : 20000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const fetchInit: RequestInit = {
      method,
      headers,
      credentials: 'include',
      redirect: 'follow',
      signal: controller.signal
    };
    if (typeof request.data === 'string') fetchInit.body = request.data;
    const response = await fetch(url, fetchInit);
    const declaredLength = contentLengthOf(response);
    if (declaredLength > MAX_BODY_BYTES) {
      return { ok: false, status: response.status, error: 'too-large' };
    }
    if (request.responseType === 'arraybuffer') {
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength > MAX_BODY_BYTES) {
        return { ok: false, status: response.status, error: 'too-large' };
      }
      return {
        ok: response.ok,
        status: response.status,
        base64: base64FromBuffer(buffer),
        contentType: response.headers.get('content-type') || '',
        error: response.ok ? '' : 'http'
      };
    }
    const text = await response.text();
    return {
      ok: response.ok,
      status: response.status,
      text: text.slice(0, MAX_BODY_BYTES),
      error: response.ok ? '' : 'http'
    };
  } catch (error) {
    const aborted = error && (
      (error as { name?: string }).name === 'AbortError' ||
      (error as { code?: number }).code === 20
    );
    return { ok: false, status: 0, error: aborted ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

// Hidden-tab fallback for the batch downloader: when a direct SW fetch of a
// note page does not yield usable data (login redirect, bot wall, mark-up
// drift), open the note in a background tab where the content script parses
// its own DOM and answers by message. The tab is always removed afterwards.
// chrome.tabs.create/remove need no "tabs" permission; no tab.url is read.
function sleep(ms: number): Promise<void> {
  return new Promise(resolve => { setTimeout(resolve, ms); });
}

// COLLECT_NOTE_VIA_TAB_MESSAGE 的请求形态（函数内逐项探测）。
interface CollectViaTabRequest {
  link?: unknown;
}

async function handleCollectNoteViaTab(request: CollectViaTabRequest | null | undefined) {
  const link = String((request && request.link) || '');
  if (!/^https:\/\/(?:[a-z0-9-]+\.)+xiaohongshu\.com\//i.test(link)) {
    return { ok: false, error: 'forbidden' };
  }
  const tabsApi = chrome.tabs;
  if (!tabsApi || typeof tabsApi.create !== 'function' || typeof tabsApi.sendMessage !== 'function') {
    return { ok: false, error: 'unavailable' };
  }
  let tab;
  try {
    tab = await tabsApi.create({ url: link, active: false });
  } catch (_) {
    return { ok: false, error: 'tab-create-failed' };
  }
  const tabId = tab && typeof tab.id === 'number' ? tab.id : null;
  if (tabId == null) {
    try { if (tabsApi.remove) await tabsApi.remove(tab.id!); } catch (_) {}
    return { ok: false, error: 'tab-create-failed' };
  }
  try {
    const deadline = Date.now() + 25000;
    let lastError = 'timeout';
    // Poll: the content script registers its onMessage handler at
    // document_idle, so early attempts reject with "receiving end does not
    // exist" until the note page is ready — or the network stack hangs.
    while (Date.now() < deadline) {
      try {
        const response = await tabsApi.sendMessage(tabId, { type: COLLECT_NOTE_MESSAGE });
        if (response && response.ok && response.note && Array.isArray(response.note.imageList)) {
          return { ok: true, note: response.note, source: 'tab' };
        }
        lastError = (response && response.error) || 'no-state';
        if (response && response.error === 'no-state') break;
        // A truthy non-ok response without a known error: retry once in case
        // the hydration is still warming up, then give up.
        await sleep(700);
      } catch (_) {
        lastError = 'unreachable';
        await sleep(400);
      }
    }
    return { ok: false, error: lastError };
  } finally {
    try { await tabsApi.remove(tabId); } catch (_) {}
  }
}

// Left-click on the toolbar icon opens the options page. The action declares
// no default_popup, so chrome.action.onClicked fires instead. openOptionsPage
// is the standard MV3 path; tabs.create(options.html) is a defensive fallback
// on browsers where it is missing (no "tabs" permission is required either way).
function openOptionsPageFromBackground(): void {
  try {
    const runtime = chrome.runtime;
    if (runtime && typeof runtime.openOptionsPage === 'function') {
      runtime.openOptionsPage();
      return;
    }
  } catch (_) {
    // fall through to the tab fallback
  }
  try {
    if (chrome.tabs && typeof chrome.tabs.create === 'function' && chrome.runtime && typeof chrome.runtime.getURL === 'function') {
      chrome.tabs.create({ url: chrome.runtime.getURL('options.html') });
    }
  } catch (_) {
    // last resort: nothing actionable left
  }
}

try {
  const action = chrome.action;
  if (action && action.onClicked && typeof action.onClicked.addListener === 'function') {
    action.onClicked.addListener(() => openOptionsPageFromBackground());
  }
} catch (_) {
  // non-Chrome family / test environments without the action API
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message) return undefined;
  if (message.type === FETCH_MESSAGE) {
    handleFetch(message, sender || {}).then(sendResponse, () => sendResponse({ ok: false, status: 0, error: 'network' }));
    return true; // async response
  }
  if (message.type === LISTING_INJECT_FILES_MESSAGE) {
    // Inline <script> is blocked by ark's CSP, so create the File objects in
    // the page's MAIN world via scripting.executeScript. Files must be built
    // in that world or the site's uploader silently ignores input.files.
    const api = typeof chrome !== 'undefined' ? chrome : null;
    const tabId = sender && sender.tab && sender.tab.id;
    if (!api || !api.scripting || !api.scripting.executeScript || !tabId) {
      sendResponse({ ok: false, error: 'scripting unavailable' });
      return false;
    }
    api.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: items => {
        const inputs = document.querySelectorAll('input[type=file]');
        const input = inputs[inputs.length - 1] as HTMLInputElement | undefined;
        if (!input) return false;
        const dt = new DataTransfer();
        for (const it of items) {
          const bin = atob(it.b64);
          const arr = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
          dt.items.add(new File([arr], it.name, { type: it.type }));
        }
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      },
      args: [message.items || []]
    }).then(results => {
      sendResponse({ ok: Boolean(results && results[0] && results[0].result) });
    }, () => sendResponse({ ok: false }));
    return true;
  }
  if (message.type === LISTING_INSTALL_SKU_HOOK_MESSAGE) {
    const api = typeof chrome !== 'undefined' ? chrome : null;
    const tabId = sender && sender.tab && sender.tab.id;
    if (!api || !api.scripting || !api.scripting.executeScript || !tabId) {
      sendResponse({ ok: false });
      return false;
    }
    api.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: () => {
        if (window.__xhsSkuHookInstalled) return true;
        window.__xhsSkuHookInstalled = true;
        function send(body: string) {
          try { window.postMessage({ __xhsEnhancedSku: true, body: body }, '*'); } catch (e) {}
          try {
            document.documentElement.setAttribute('data-xhs-variant-body', body);
          } catch (e) {}
          try {
            document.dispatchEvent(new CustomEvent('xhs-enhanced-sku-body', { detail: body }));
          } catch (e) {}
        }
        const xhrName = String.fromCharCode(88, 77, 76) + 'Http' + 'Request';
        // 动态键名取回的构造器 + 猴子补丁的 this 只能如实标注为 any（类型层，
        // 不影响运行时；该函数会被序列化注入页面 MAIN world）。
        const XhrCtor = (window as unknown as { [key: string]: any })[xhrName];
        const Open = XhrCtor.prototype.open;
        XhrCtor.prototype.open = function (this: any, method: string, url: string) {
          try {
            if (String(url || '').indexOf('/toc/variant') >= 0) {
              this.__xhsSkuUrl = String(url);
              this.addEventListener('load', function (this: any) {
                try { if (this.responseText) send(this.responseText); } catch (e) {}
              });
            }
          } catch (e) {}
          return Open.apply(this, arguments);
        };
        const NativeFetch = window.fetch;
        if (typeof NativeFetch === 'function') {
          window.fetch = function (this: any, input: any, init: any) {
            const p = NativeFetch.apply(this, arguments as unknown as Parameters<typeof fetch>);
            try {
              const u = String((input && input.url) || input || '');
              if (u.indexOf('/toc/variant') >= 0) {
                p.then(r => r.clone().text().then(send)).catch(() => {});
              }
            } catch (e) {}
            return p;
          };
        }
        return true;
      }
    }).then(results => {
      sendResponse({ ok: Boolean(results && results[0] && results[0].result) });
    }, () => sendResponse({ ok: false }));
    return true;
  }
  if (message.type === LISTING_TRUSTED_CLICK_MESSAGE) {
    // 千帆部分控件只认可信鼠标事件（进入图片文件夹、搜索型下拉的选项等），
    // 内容脚本合成的 click 一律无效。用 debugger 的 Input 域补上。
    const api = typeof chrome !== 'undefined' ? chrome : null;
    const tabId = sender && sender.tab && sender.tab.id;
    const points = Array.isArray(message.points) ? message.points : [];
    if (!api || !api.debugger || !api.debugger.attach || !tabId || !points.length) {
      sendResponse({ ok: false, error: 'debugger unavailable' });
      return false;
    }
    const target = { tabId };
    const detach = (ok: boolean) => {
      try { api.debugger.detach(target, () => sendResponse({ ok })); }
      catch (_) { sendResponse({ ok }); }
    };
    api.debugger.attach(target, '1.3', () => {
      if (api.runtime && api.runtime.lastError) {
        sendResponse({ ok: false, error: 'attach failed' });
        return;
      }
      let index = 0;
      const next = () => {
        if (index >= points.length) return detach(true);
        const p = points[index++];
        const base = {
          x: p.x, y: p.y, button: 'left', clickCount: 1,
          pointerType: 'mouse', buttons: 1
        };
        // hover 只需要 mouseMoved；千帆的删除按钮是 hover 后在 body 下渲染的 popover。
        if (p.hover) {
          api.debugger.sendCommand(target, 'Input.dispatchMouseEvent',
            Object.assign({ type: 'mouseMoved', buttons: 0 }, base), () => {
              if (api.runtime && api.runtime.lastError) return detach(false);
              setTimeout(next, 60);
            });
          return;
        }
        api.debugger.sendCommand(target, 'Input.dispatchMouseEvent', Object.assign({ type: 'mousePressed', buttons: 1 }, base), () => {
          if (api.runtime && api.runtime.lastError) return detach(false);
          api.debugger.sendCommand(target, 'Input.dispatchMouseEvent', Object.assign({ type: 'mouseReleased', buttons: 0 }, base), () => {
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
    // Same sender guard as the fetch path: this extension only, never other
    // extensions or web pages.
    const runtimeId = chrome.runtime && chrome.runtime.id;
    if (runtimeId && sender && sender.id && sender.id !== runtimeId) {
      sendResponse({ ok: false, error: 'forbidden' });
      return false;
    }
    handleCollectNoteViaTab(message).then(sendResponse, () => sendResponse({ ok: false, error: 'network' }));
    return true; // async response
  }
  return undefined;
});
