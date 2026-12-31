// Pure, DOM-free logic: parsing, route predicates, token extraction, cover URL
// helpers. Everything here is unit-tested in node without a browser.
import { normalizeSpace } from './text';

export const DEFAULT_THRESHOLD = 100;
export const THRESHOLD_STORAGE_KEY = 'xhs-enhanced:popular-threshold';
export const FOCUS_STORAGE_KEY = 'xhs-enhanced:focus-popular';

export const SHARE_BASE = 'https://www.xiaohongshu.com/';
export const XSEC_TOKEN_QUERY = 'xsec_token';
export const XSEC_SOURCE_VALUE = 'pc_feed';

export const NOTE_ID_PATTERN = /\/(?:explore|discovery\/item|search_result(?:_ai)?)\/([A-Za-z0-9]+)/;
// Real __INITIAL_STATE__ uses camelCase xsecToken; noteCard often has noteId next to xsecToken.
const NOTE_ID_THEN_TOKEN_PATTERN = /"noteId"\s*:\s*"([0-9a-fA-F]+)"\s*,\s*"xsecToken"\s*:\s*"([^"]+)"/g;
const TOKEN_THEN_NOTE_ID_PATTERN = /"xsecToken"\s*:\s*"([^"]+)"(?:(?!"xsecToken"\s*:)[\s\S]){0,1200}?"noteId"\s*:\s*"([0-9a-fA-F]+)"/g;
const OUTER_ENTRY_TOKEN_PATTERN = /"id"\s*:\s*"([0-9a-fA-F]+)"(?:(?!"id"\s*:\s*")[\s\S]){0,4000}?"ssrRendered"\s*:\s*(?:true|false)\s*,\s*"xsecToken"\s*:\s*"([^"]+)"/g;
export const DETAIL_ROUTE_PATTERN = /^\/(?:explore|discovery\/item|search_result(?:_ai)?)\/[A-Za-z0-9]+$|^\/user\/profile\/[A-Za-z0-9]+\/[A-Za-z0-9]+$/;

// 已观察到的 __INITIAL_STATE__ / note 详情片段形态。只声明代码会访问的键，值
// 一律 unknown/可选：运行时逐字段探测（typeof / Array.isArray），类型不承诺
// 存在性——这与迁移前 JS 的动态行为一致。
interface RawImageInfoEntry {
  imageScene?: unknown;
  url?: unknown;
}
interface RawImageEntry {
  urlDefault?: unknown;
  urlPre?: unknown;
  width?: unknown;
  height?: unknown;
  infoList?: unknown;
}
interface RawNoteDetail {
  title?: unknown;
  type?: unknown;
  imageList?: unknown;
}
export interface SlimNoteImage {
  urlDefault: string;
  urlPre: string;
  width: number;
  height: number;
  infoList: { imageScene: string; url: string }[];
}
export interface SlimNoteDetail {
  title: string;
  type: string;
  imageList: SlimNoteImage[];
}
// __INITIAL_STATE__ 里任意层级的节点：对象、数组或空值（递归数组成员同型）。
type StateNode = Record<string, unknown> | StateNode[] | null | undefined;

export function parseThreshold(value: unknown): { ok: false } | { ok: true; value: number } {
  const text = String(value == null ? '' : value);
  if (!/^(?:0|[1-9]\d*)$/.test(text)) return { ok: false };
  const parsed = Number(text);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? { ok: true, value: parsed } : { ok: false };
}

export function parseLikeCount(input: unknown): { ok: false; reason: string } | { ok: true; value: number; normalized: string } {
  const original = normalizeSpace(input);
  if (!original) return { ok: false, reason: 'empty' };
  const groupedInteger = /^(?:\d+|\d{1,3}(?:[ ,，]\d{3})+)$/.test(original);
  const suffixedNumber = /^\d+(?:\.\d+)?[万萬wWkK]$/.test(original);
  if (!groupedInteger && !suffixedNumber) return { ok: false, reason: 'unsupported' };
  const compact = original.replace(/[\s,，]/g, '');
  const match = compact.match(/^(\d+(?:\.\d+)?)([万萬wWkK]?)$/);
  if (!match) return { ok: false, reason: 'unsupported' };
  const number = Number(match[1]);
  const multiplier = /[万萬]/.test(match[2]) ? 10000 : /[wW]/.test(match[2]) ? 10000 : /[kK]/.test(match[2]) ? 1000 : 1;
  const value = number * multiplier;
  if (!Number.isFinite(value) || value < 0) return { ok: false, reason: 'invalid' };
  return { ok: true, value, normalized: compact.toLowerCase() };
}

export function isTargetRoute(pathname: unknown): boolean {
  // Home feed (/explore), search result list and user profile pages carry note
  // cards; /explore/<id> etc. are note detail views and are excluded by the
  // exact match.
  const path = String(pathname || '').split('?')[0].replace(/\/+$/, '');
  return path === '/search_result' || path === '/search_result_ai' || path === '/explore' || path.startsWith('/user/profile/');
}

export function isProfileRoute(pathname: unknown): boolean {
  const path = String(pathname || '').split('?')[0];
  return path.startsWith('/user/profile/');
}

export function isDetailRoute(pathname: unknown): boolean {
  const path = String(pathname || '').split('?')[0];
  return DETAIL_ROUTE_PATTERN.test(path);
}

export function getNoteIdFromHref(href: unknown): string {
  const text = String(href == null ? '' : href);
  if (!text) return '';
  const match = text.match(NOTE_ID_PATTERN);
  return match ? match[1] : '';
}

export function parseQueryValue(query: unknown, key: string): string {
  if (!query || !key) return '';
  const text = String(query);
  const match = text.match(new RegExp('[?&]' + key + '=([^&\\s#]+)'));
  if (!match) return '';
  try {
    return decodeURIComponent(match[1].replace(/\+/g, ' '));
  } catch (_) {
    // Malformed percent-encoding in a page href must not crash the click path.
    return '';
  }
}

export function getXsecTokenFromHref(href: unknown): string {
  const text = String(href == null ? '' : href);
  return parseQueryValue(text, XSEC_TOKEN_QUERY);
}

export function collectTokensFromStateObject(value: StateNode, map: Record<string, string>, depth: number, seen: WeakSet<object> | null): void {
  if (!value || depth > 12) return;
  if (typeof value !== 'object') return;
  if (seen) {
    if (seen.has(value)) return;
    seen.add(value);
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) collectTokensFromStateObject(value[i], map, depth + 1, seen);
    return;
  }
  const id = typeof value.noteId === 'string' ? value.noteId
    : typeof value.id === 'string' ? value.id
      : '';
  const token = typeof value.xsecToken === 'string' ? value.xsecToken : '';
  if (id && token && !map[id]) map[id] = token;
  const keys = Object.keys(value);
  const preferred: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (key === 'notes' || key === 'note' || key === 'noteCard' || key === 'noteDetailMap' || key === 'user' || key === 'feed') preferred.push(key);
    else rest.push(key);
  }
  const ordered = preferred.length ? preferred.concat(rest) : keys;
  for (let i = 0; i < ordered.length; i += 1) collectTokensFromStateObject(value[ordered[i]] as StateNode, map, depth + 1, seen);
}

export function findTokenForNoteIdInState(value: StateNode, noteId: string, depth: number, seen: WeakSet<object> | null): string {
  if (!value || !noteId || depth > 12) return '';
  if (typeof value !== 'object') return '';
  if (seen) {
    if (seen.has(value)) return '';
    seen.add(value);
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const found = findTokenForNoteIdInState(value[i], noteId, depth + 1, seen);
      if (found) return found;
    }
    return '';
  }
  const id = typeof value.noteId === 'string' ? value.noteId
    : typeof value.id === 'string' ? value.id
      : '';
  const token = typeof value.xsecToken === 'string' ? value.xsecToken : '';
  if (id === noteId && token) return token;
  const keys = Object.keys(value);
  const preferred: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (key === 'notes' || key === 'note' || key === 'noteCard' || key === 'noteDetailMap' || key === 'user' || key === 'feed' || key === noteId) preferred.push(key);
    else rest.push(key);
  }
  const ordered = preferred.length ? preferred.concat(rest) : keys;
  for (let i = 0; i < ordered.length; i += 1) {
    const found = findTokenForNoteIdInState(value[ordered[i]] as StateNode, noteId, depth + 1, seen);
    if (found) return found;
  }
  return '';
}

// Scan inline <script> text for the serialized __INITIAL_STATE__ object and
// parse it. Returns null when no usable script exists (callers then fall back
// to the script-text regexes). XHS serializes some fields as JS literals —
// `undefined` and `new Map([])` are valid for the page but not for JSON, so
// they degrade to null before parsing. Strict parse first, then progressively
// looser rewrites.
// 返回 any 是刻意的：JSON.parse 的产物未经校验、形态多变，消费端（本文件与
// content/index）各自做运行时探测，窄化成具体接口反而要撒谎。
export function parseInitialStateFromScriptText(text: unknown): any {
  const source = String(text == null ? '' : text);
  if (!source || source.indexOf('__INITIAL_STATE__') < 0) return null;
  const anchor = source.indexOf('__INITIAL_STATE__');
  const eq = source.indexOf('=', anchor);
  if (eq < 0) return null;
  let start = eq + 1;
  while (start < source.length && source[start] !== '{' && source[start] !== '[') {
    // Skip whitespace and newlines; bail on anything before the payload.
    if (!/[\s]/.test(source[start])) {
      if (/[a-zA-Z_$]/.test(source[start])) return null;
    }
    start += 1;
  }
  if (start >= source.length) return null;
  const end = scanBalancedObject(source, start);
  if (end < 0) return null;
  const jsonText = source.slice(start, end + 1);
  try {
    return JSON.parse(jsonText);
  } catch (_) {
    const fixes = [
      (value: string) => value.replace(/\bundefined\b/g, 'null'),
      (value: string) => value.replace(/\bundefined\b/g, 'null').replace(/\bnew\s+(?:Map|Set)\(\s*\[\s*\]\s*\)/g, 'null'),
      (value: string) => value.replace(/\bundefined\b/g, 'null').replace(/\bnew\s+(?:Map|Set)\(\s*\[[\s\S]*?\]\s*\)/g, 'null')
    ];
    for (const fix of fixes) {
      try {
        return JSON.parse(fix(jsonText));
      } catch (__) { /* try the next, looser rewrite */ }
    }
    return null;
  }
}

function scanBalancedObject(source: string, start: number): number {
  const stack = [source[start]];
  let inString = false;
  let escaped = false;
  for (let i = start + 1; i < source.length; i += 1) {
    const ch = source[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{' || ch === '[') { stack.push(ch); continue; }
    if (ch === '}' || ch === ']') {
      const open = stack.pop();
      if (ch === '}' && open !== '{') return -1;
      if (ch === ']' && open !== '[') return -1;
      if (!stack.length) return i;
    }
  }
  return -1;
}

// Slim a note from the __INITIAL_STATE__ payload down to what the batch
// downloader needs, so it can cross the runtime message boundary without
// dragging megabytes of unrelated state along. Returns null when the note
// or its imageList is missing.
export function slimNoteDetail(note: RawNoteDetail | null | undefined): SlimNoteDetail | null {
  const value = note && typeof note === 'object' ? note : null;
  if (!value) return null;
  const rawList = Array.isArray(value.imageList) ? value.imageList : [];
  const imageList: SlimNoteImage[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const infoList: { imageScene: string; url: string }[] = [];
    if (Array.isArray(item.infoList)) {
      for (const entry of item.infoList) {
        if (!entry || typeof entry !== 'object') continue;
        const url = String(entry.url || '');
        if (!url) continue;
        infoList.push({ imageScene: String(entry.imageScene || ''), url });
      }
    }
    imageList.push({
      urlDefault: String(item.urlDefault || ''),
      urlPre: String(item.urlPre || ''),
      width: Number(item.width) || 0,
      height: Number(item.height) || 0,
      infoList
    });
  }
  return {
    title: String(value.title || ''),
    type: String(value.type || ''),
    imageList
  };
}

// Extract the note detail out of a server-rendered note page, given its raw
// HTML text (SW fetch path). Returns { title, type, imageList } or null when
// the HTML does not carry a usable __INITIAL_STATE__ (login redirect, bot
// wall, mark-up change) so callers can fall back to a hidden tab.
// Batch-download layout preference. 'notes' (default) keeps the per-note
// folder; 'flat' drops every image into a single folder instead.
export const BATCH_LAYOUT_VALUES = Object.freeze(['notes', 'flat']);
export function normalizeBatchLayout(value: unknown): 'notes' | 'flat' {
  const text = String(value == null ? '' : value).trim().toLowerCase();
  return text === 'notes' ? 'notes' : 'flat';
}

// Batch-download scope preference. 'all' is the safe default (cover + inner);
// anything unexpected degrades to it rather than downloading nothing.
export const BATCH_SCOPE_VALUES = Object.freeze(['cover', 'inner', 'all']);
export function normalizeBatchScope(value: unknown): 'cover' | 'inner' | 'all' {
  const text = String(value == null ? '' : value).trim().toLowerCase();
  return text === 'cover' || text === 'inner' ? text : 'all';
}

export function extractNoteFromInitialStateHtml(htmlText: unknown): SlimNoteDetail | null {
  const text = String(htmlText == null ? '' : htmlText);
  const marker = '__INITIAL_STATE__=';
  const anchor = text.indexOf(marker);
  if (anchor < 0) return null;
  const scriptStart = text.lastIndexOf('<script', anchor);
  const scriptEnd = text.indexOf('</script>', anchor);
  if (scriptStart < 0 || scriptEnd < 0) return null;
  const openTagEnd = text.indexOf('>', scriptStart);
  if (openTagEnd < 0 || openTagEnd >= scriptEnd) return null;
  const scriptText = text.slice(openTagEnd + 1, scriptEnd);
  const state = parseInitialStateFromScriptText(scriptText);
  const noteMap = state && state.note && state.note.noteDetailMap;
  if (!noteMap || typeof noteMap !== 'object') return null;
  const first = Object.values(noteMap)[0] as { note?: RawNoteDetail } | null | undefined;
  const note = first && first.note;
  return slimNoteDetail(note);
}

// Best URL to download an imageList entry with, in priority order: the
// default (transcoded, browser-friendly) rendition, then the preview, then
// the named WB_* scenes from infoList. Masters are reached separately via
// coverUrlCandidates(), so plain urlDefault variants are enough here.
export function pickBestImageUrl(image: RawImageEntry | null | undefined): string {
  if (!image || typeof image !== 'object') return '';
  const direct = String(image.urlDefault || '').trim() || String(image.urlPre || '').trim();
  if (direct) return direct;
  const list = Array.isArray(image.infoList) ? image.infoList : [];
  const preferred = ['WB_DFT', 'WB_PRV', 'WB_BIG'];
  for (const scene of preferred) {
    const hit = list.find(entry => entry && String(entry.imageScene || '').toUpperCase() === scene && entry.url);
    if (hit) return String(hit.url).trim();
  }
  const any = list.find(entry => entry && entry.url);
  return any ? String(any.url).trim() : '';
}


export function buildShareLink(id: string, token: string | undefined): string {
  if (!id) return '';
  const link = SHARE_BASE + 'explore/' + id;
  if (token) return link + '?' + XSEC_TOKEN_QUERY + '=' + encodeURIComponent(token) + '&xsec_source=' + XSEC_SOURCE_VALUE;
  return link;
}

export function signatureFor(route: string, likeRaw: string | undefined): string {
  return `${route}${likeRaw || ''}`;
}

export function toNoWatermarkCoverUrl(input: unknown, base?: string | null): string {
  const raw = normalizeSpace(input);
  if (!raw) return '';
  if (/^(?:data:|blob:)/i.test(raw)) return raw;
  try {
    const pageBase = base || (globalThis.location && globalThis.location.href) || SHARE_BASE;
    const url = new URL(raw, pageBase);
    // XHS processed variants put watermark/size transforms after '!' in the path.
    url.pathname = url.pathname.replace(/!.*$/, '');
    // imageView2-style process queries are often key-only path fragments; clear them aggressively.
    if (/imageview2|x-oss-process|watermark/i.test(url.search)) {
      url.search = '';
    } else {
      const dropKeys: string[] = [];
      url.searchParams.forEach((value, key) => {
        const k = String(key).toLowerCase();
        const v = String(value).toLowerCase();
        if (k.indexOf('imageview') >= 0 || v.indexOf('imageview') >= 0) dropKeys.push(key);
        if (k === 'x-oss-process' || k.indexOf('watermark') >= 0) dropKeys.push(key);
      });
      for (const key of dropKeys) url.searchParams.delete(key);
    }
    return url.toString();
  } catch (_) {
    return raw.replace(/![^/?#]*/g, '').replace(/[?&](?:imageView2|x-oss-process|watermark)[^#]*/ig, '');
  }
}

export function pickLargestFromSrcset(srcset: unknown): string {
  const text = normalizeSpace(srcset);
  if (!text) return '';
  let bestUrl = '';
  let bestScore = -1;
  for (const part of text.split(',')) {
    const bits = normalizeSpace(part).split(/\s+/);
    if (!bits.length || !bits[0]) continue;
    const url = bits[0];
    let score = 0;
    const desc = bits[1] || '';
    const w = desc.match(/(\d+)w/i);
    const x = desc.match(/([\d.]+)x/i);
    if (w) score = Number(w[1]) || 0;
    else if (x) score = Math.round((Number(x[1]) || 0) * 1000);
    else score = 1;
    if (score >= bestScore) {
      bestScore = score;
      bestUrl = url;
    }
  }
  return bestUrl;
}

// The sns-webpic host only ever hands out CDN-processed derivatives; the master
// object lives on ci.xiaohongshu.com under the same object key. Drop the
// /{12-digit timestamp}/{32-hex token}/ signed prefix and keep the remainder --
// the scene segment (notes_pre_post, note_pre_post_uhdr, spectrum, or nothing) is
// part of the key, so probing ci with the bare trace id 404s.
export function toCdnObjectPath(input: unknown, base?: string | null): string {
  const raw = normalizeSpace(input);
  if (!raw || /^(?:data:|blob:)/i.test(raw)) return '';
  let path = '';
  try {
    const pageBase = base || (globalThis.location && globalThis.location.href) || SHARE_BASE;
    path = new URL(raw, pageBase).pathname;
  } catch (_) {
    path = raw.split('#')[0].split('?')[0];
  }
  path = String(path).replace(/!.*$/, '').replace(/^\/+/, '');
  if (!path) return '';
  const signed = path.match(/^\d{12}\/[0-9a-f]+\/(.+)$/i);
  const body = signed ? signed[1] : path;
  // split() 的结果数组恒非空，pop() 实际不会返回 undefined（类型标注层面的非空断言）。
  const traceId = body.split('/').pop()!;
  return /^[0-9a-z_]{8,}$/i.test(traceId) ? body : '';
}

export function coverUrlCandidates(raw: unknown): string[] {
  const original = normalizeSpace(raw);
  if (!original) return [];
  if (/^(?:data:|blob:)/i.test(original)) return [original];
  const normalized = toNoWatermarkCoverUrl(original);
  const out: string[] = [];
  const push = (value: unknown) => {
    const text = normalizeSpace(value);
    if (!text || out.indexOf(text) >= 0) return;
    out.push(text);
  };
  const objectPath = toCdnObjectPath(original);
  if (objectPath) {
    // Master object first, with no '!suffix': the suffix is a forced format
    // instruction that also applies on ci, so '!nd_dft_wlteh_webp_3' would hand
    // back a webp transcode even from the otherwise untouched object.
    push('https://ci.xiaohongshu.com/' + objectPath);
    // Masters are stored as jpeg, webp or heic depending on what the uploader
    // sent, so the first hit is not guaranteed to be jpeg. This server-side
    // transcode is the reliable fallback -- Chromium cannot decode heic, so a
    // local canvas pass would fail on exactly these.
    push('https://ci.xiaohongshu.com/' + objectPath + '?imageView2/format/jpeg');
    push('https://sns-img-hw.xhscdn.com/' + objectPath);
  }
  push(normalized);
  push(original);
  if (normalized && !/!/.test(normalized.split("?")[0])) {
    push(normalized.replace(/([?].*)?$/, "!nd_dft_wlteh_webp_3$1"));
  }
  return out.slice(0, 6);
}

export function isForcedJpegCandidate(url: unknown): boolean {
  return /[?&]imageView2\/format\/jpe?g(?:$|[/?&])/i.test(String(url || ''));
}


export function resolveCoverExtFromMime(mimeType: unknown): string {
  const mime = normalizeSpace(String(mimeType == null ? '' : mimeType).split(';')[0]).toLowerCase();
  if (mime === 'image/jpeg' || mime === 'image/jpg') return 'jpg';
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/avif') return 'avif';
  if (mime === 'image/heic' || mime === 'image/heif') return 'heic';
  if (mime === 'image/gif') return 'gif';
  return '';
}

export function resolveCoverExtFromUrl(sourceUrl: unknown): string {
  let path = '';
  try {
    const base = (globalThis.location && globalThis.location.href) || SHARE_BASE;
    path = new URL(String(sourceUrl == null ? '' : sourceUrl), base).pathname;
  } catch (_) {
    path = String(sourceUrl == null ? '' : sourceUrl).split('#')[0].split('?')[0];
  }
  // XHS processed variants append '!nd_*' after the real extension.
  path = String(path).replace(/!.*$/, '');
  const match = path.match(/\.(jpe?g|png|webp|avif|heic|heif|gif)$/i);
  if (!match) return '';
  const ext = match[1].toLowerCase();
  return ext === 'jpe' || ext === 'jpeg' ? 'jpg' : ext;
}

export function buildCoverFileName(noteId: unknown, sourceUrl: unknown, mimeType: unknown): string {
  const sanitizedId = String(noteId == null ? '' : noteId).replace(/[^A-Za-z0-9_-]/g, '');
  const baseName = sanitizedId ? 'xhs-note-' + sanitizedId : 'xhs-cover';
  const ext = resolveCoverExtFromMime(mimeType) || resolveCoverExtFromUrl(sourceUrl) || 'jpg';
  return baseName + '.' + ext;
}

export function guessImageMimeFromUrl(url: unknown): string {
  const text = String(url || '').toLowerCase();
  if (text.indexOf('.png') >= 0) return 'image/png';
  if (text.indexOf('.webp') >= 0 || text.indexOf('webp') >= 0) return 'image/webp';
  if (text.indexOf('.gif') >= 0) return 'image/gif';
  return 'image/jpeg';
}

export function sniffImageMimeFromBytes(bytes: Uint8Array | null | undefined): string {
  if (!bytes || bytes.length < 4) return '';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
  // RIFF....WEBP -- the payload sits at offset 8, so length 12 is the floor.
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    // ISO BMFF: the major brand after 'ftyp' decides heic vs avif vs neither.
    const brand = String.fromCharCode(bytes[8] || 0, bytes[9] || 0, bytes[10] || 0, bytes[11] || 0).toLowerCase();
    if (/^(heic|heix|hevc|hevx|mif1|msf1|heim|heis|heif)$/.test(brand)) return 'image/heic';
    if (/^(avif|avis)$/.test(brand)) return 'image/avif';
    return '';
  }
  return '';
}

export function looksLikeImageBytes(bytes: Uint8Array | null | undefined): boolean {
  return sniffImageMimeFromBytes(bytes) !== '';
}

export function isJpegBlob(blob: Blob | null | undefined): boolean {
  const type = normalizeSpace(blob && blob.type).toLowerCase();
  return type === 'image/jpeg' || type === 'image/jpg';
}

export function parseBaseUrl(value: unknown): { ok: boolean; value: string } {
  const text = normalizeSpace(value).replace(/\/+$/, '');
  if (!text || !/^https?:\/\/\S+$/i.test(text)) return { ok: false, value: '' };
  return { ok: true, value: text };
}
