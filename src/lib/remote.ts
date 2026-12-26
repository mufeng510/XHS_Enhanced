// Privileged network channel. Page-side fetch() to cross-origin image bytes is
// blocked by CORS and CDN hotlink protection — so all such requests go through
// the extension's background service worker, which holds host permissions.
// Binary responses come back base64 (structured clone cannot carry ArrayBuffer
// from the worker reliably across all Chromium versions).
// 注：此 import 保留 .js 后缀是刻意的——tests/unit/background.test.cjs 经
// src/lib/remote.js shim require 本模块时走 Node 的 ESM 加载器，而 Node ESM
// 不解析无扩展名 import（会退回 env.js shim → env.ts）。其余模块的相对
// import 均已去掉 .js 后缀，esbuild/tsc 两侧照常解析。
import { getChrome } from './env.js';

export const FETCH_MESSAGE = 'xhs-enhanced:fetch';
export const COLLECT_NOTE_VIA_TAB_MESSAGE = 'xhs-enhanced:collect-note-via-tab';
// SW -> hidden tab: parse your own inline __INITIAL_STATE__ and reply.
export const COLLECT_NOTE_MESSAGE = 'xhs-enhanced:collect-note';

interface FetchOptions {
  timeout?: unknown;
  method?: string;
  headers?: Record<string, string>;
  data?: unknown;
}

interface FetchRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  data?: unknown;
  timeout?: number;
  responseType?: string;
}

// 后台回包的已观察形态（字段均可缺省：网络层失败时只有 error）。
interface BackgroundResponse {
  ok?: boolean;
  status?: number;
  base64?: string;
  contentType?: string;
  text?: string;
  error?: string;
}

export type FetchBytesResult =
  | { ok: false; status: number; bytes: null; error: string }
  | { ok: true; status: number; bytes: Uint8Array<ArrayBuffer>; contentType: string };
export type FetchTextResult =
  | { ok: false; status: number; text: string; error: string }
  | { ok: true; status: number; text: string; contentType: string };

async function sendToBackground(request: FetchRequest): Promise<BackgroundResponse | null> {
  const chrome = getChrome();
  if (!chrome || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
    return null; // No privileged channel (plain page / unit tests without a mock).
  }
  try {
    const response = await chrome.runtime.sendMessage(Object.assign({ type: FETCH_MESSAGE }, request));
    if (response && typeof response === 'object') return response;
    return { ok: false, status: 0, error: 'network' };
  } catch (_) {
    return { ok: false, status: 0, error: 'network' };
  }
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> | null {
  if (typeof globalThis.atob !== 'function') return null;
  let binary;
  try {
    binary = globalThis.atob(base64);
  } catch (_) {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i) & 0xff;
  return bytes;
}

export function hasPrivilegedChannel(): boolean {
  const chrome = getChrome();
  return Boolean(chrome && chrome.runtime && typeof chrome.runtime.sendMessage === 'function');
}

// Low-level: fetch arbitrary bytes. Resolves to { ok, status, bytes, contentType }
// or null when no privileged channel exists / the request failed at the
// transport layer. `error` mirrors the background worker's machine code:
// 'network' | 'timeout' | 'permission' | 'http'.
export async function fetchBytes(url: string, options: FetchOptions = {}): Promise<FetchBytesResult | null> {
  const timeout = Number(options.timeout) > 0 ? Number(options.timeout) : 20000;
  const response = await sendToBackground({
    url,
    method: options.method || 'GET',
    headers: options.headers || {},
    data: options.data,
    timeout,
    responseType: 'arraybuffer'
  });
  if (!response) return null;
  if (!response.ok) {
    return { ok: false, status: Number(response.status) || 0, bytes: null, error: response.error || 'network' };
  }
  const bytes = typeof response.base64 === 'string' ? base64ToBytes(response.base64) : null;
  if (!bytes) return { ok: false, status: Number(response.status) || 0, bytes: null, error: 'decode' };
  return { ok: true, status: Number(response.status) || 0, bytes, contentType: response.contentType || '' };
}

// HTML/text channel (note detail pages for the batch downloader). Mirrors
// fetchBytes but returns the response body as a string; the background caps
// bodies at MAX_BODY_BYTES regardless of the payload type.
export async function fetchText(url: string, options: FetchOptions = {}): Promise<FetchTextResult | null> {
  const timeout = Number(options.timeout) > 0 ? Number(options.timeout) : 30000;
  const response = await sendToBackground({
    url,
    method: options.method || 'GET',
    headers: options.headers || {},
    data: options.data,
    timeout,
    responseType: 'text'
  });
  if (!response) return { ok: false, status: 0, text: '', error: 'network' };
  if (!response.ok) {
    return { ok: false, status: Number(response.status) || 0, text: '', error: response.error || 'network' };
  }
  return {
    ok: true,
    status: Number(response.status) || 200,
    text: typeof response.text === 'string' ? response.text : '',
    contentType: response.contentType || ''
  };
}
