// 小红书商品高清图下载 — 纯函数库（goods-detail 页面）。
// 继承自油猴脚本「小红书商品高清图片下载器」的思路：扫描页面里的小红书
// CDN 图片并转成高清地址下载；与油猴版本相比的扩展：
//   1. 额外识别 srcset / data-* / <source> / 行内 background-image；
//   2. HTML 文本扫描排除 JS/CSS/字体等静态资源与头像/表情等修饰图；
//   3. 按“去掉 query 与 !后缀 的 host+path”去重，保留分辨率更高的候选；
//   4. 下载产物为单个 zip（含 info.txt 商品信息），而不是逐张触发下载；
//   5. 高清格式可选：高清 PNG（默认）/ 原始格式 / JPEG q90。
import { normalizeSpace } from './text';
import { sanitizeFileName } from './zip';

export const GOODS_ROUTE_RE = /^\/goods-detail\/[^/?#]+/;

// XHS image CDN families we accept for downloads. Anything else (fe-static
// app assets, arbitrary origins) is rejected.
const IMAGE_CDN_HOST_RE = /(^|\.)xhscdn\.com$/i;
const IMAGE_CDN_EXACT_HOSTS = new Set(['ci.xiaohongshu.com', 'img.xiaohongshu.com', 'qimg.xiaohongshu.com']);
// App bundle / font / data assets on the same CDNs — never download these.
const STATIC_ASSET_PATH_RE = /\.(?:m?js|css|mjs|map|json|woff2?|ttf|otf|svg|html|txt)(\?|$|!)/i;
const STATIC_ASSET_HOST_RE = /(^|\.)(?:fe-static|formula-static)\.xhscdn\.com$/i;
// Decorative images that ride along on XHS pages: avatars, emoji, logos,
// 1px tracking pixels. Filtered out unless the user opts in.
const DECORATION_RE = /(avatar|emoji|favicon|logo|spacer|placeholder|1x1)/i;
// Trailing punctuation commonly caught by a loose URL regex in JSON/HTML.
const TRAILING_JUNK_RE = /(?:[.,;:!?>)]+|&[a-z#0-9]+;)$/i;
const URL_TEXT_RE = /https?:\/\/[^\s"'<>()\\]+/g;

// 图片分区：主图轮播、图文详情、SKU 规格图（选规格时预览图随规格变化）、其余。
// 用于 zip 内文件名区分：主图_01.png / 详情图_01.png / SKU_<规格名>_01.jpg / 其它_01.png。
export const GOODS_SECTIONS = Object.freeze(['main', 'detail', 'sku', 'other']);
export const GOODS_SECTION_LABELS = Object.freeze({ main: '主图', detail: '详情图', sku: 'SKU 图', other: '其它' });
const SECTION_DETAIL_SELECTOR = '[class*="graphic-detail"]';
const SECTION_MAIN_SELECTOR = '[class*="layout-swiper"], [class*="layout-slide"], [class*="swiper"], [class*="scroll-x"], [class*="carousel-container"], [class*="carousel-image"], [class*="swiper-area"]';
const DOCUMENT_POSITION_FOLLOWING = 4;

// 分区与条目类型（仅供编译期，运行时无变化）。
export type GoodsSection = 'main' | 'detail' | 'sku' | 'other';
// 商品图条目：扫描/去重管线的输出，也是下载与 info.txt 的输入。
export interface GoodsEntry {
  url: string;
  section: GoodsSection;
  skuName?: string;
}
// planDetailImageGroups 的输入条目：宽高来自 CDN 元数据或解码后的像素尺寸。
interface GoodsPlanEntry {
  section?: unknown;
  width?: unknown;
  height?: unknown;
}

// 分类规则：① 落在 graphic-detail 容器内 → detail；② 命中主图轮播类名且位于
// graphic-detail 边界之前（或页面无边界标记）→ main，之后则说明是推荐区里的
// 轮播，归入 other；③ 无类名命中时按边界兜底：边界之前 main，之后 other。
export function classifyGoodsSection(node: Element | null | undefined, doc?: Document | null): GoodsSection {
  if (!node || typeof node.closest !== 'function') return 'other';
  if (node.closest(SECTION_DETAIL_SELECTOR)) return 'detail';
  const scope = doc || (node.ownerDocument || null);
  const detailRoot = scope && typeof scope.querySelector === 'function' ? scope.querySelector(SECTION_DETAIL_SELECTOR) : null;
  const mainHit = node.closest(SECTION_MAIN_SELECTOR);
  const beforeDetail = !detailRoot
    || typeof node.compareDocumentPosition !== 'function'
    || Boolean(node.compareDocumentPosition(detailRoot) & DOCUMENT_POSITION_FOLLOWING);
  if (mainHit) return beforeDetail ? 'main' : 'other';
  return beforeDetail ? 'main' : 'other';
}

export function countGoodsSections(entries: Array<{ section?: unknown }> | null | undefined) {
  const counts: Record<GoodsSection, number> = { main: 0, detail: 0, sku: 0, other: 0 };
  for (const entry of entries || []) {
    const section = entry && entry.section;
    if (section === 'main' || section === 'detail' || section === 'sku') counts[section] += 1;
    else counts.other += 1;
  }
  return counts;
}

export const GOODS_COMPRESS_MAX_BYTES = 3 * 1024 * 1024; // 主图/SKU 压缩目标：3 MiB
// 千帆上架时详情图的上限：5 MiB（以前不压缩）。
export const GOODS_DETAIL_COMPRESS_MAX_BYTES = 5 * 1024 * 1024;
// 从接近无损的高画质开始试：PNG 原图重新编码为 JPEG 时，高画质往往也远小于
// 上限（实测同一张 2000×2000 图 q0.98 仅 1.2MB），没必要一上来就降到 0.85。
export const JPEG_QUALITY_LADDER = Object.freeze([0.98, 0.95, 0.92, 0.88, 0.82, 0.75, 0.65, 0.55, 0.45]);
// 尺寸压缩的渐进比例（在 JPEG 质量全部试完后启用，直到 ≤ 上限或到达下限）
export const SCALE_DOWN_FACTOR = 0.85;
export const SCALE_DOWN_MIN = 0.35;
export const SCALE_DOWN_STEP = 0.15;

// 各分区的字节上限：主图/SKU 3MiB，详情图 5MiB，其它不限制。
export function goodsCompressLimitFor(section: unknown): number {
  if (section === 'main' || section === 'sku') return GOODS_COMPRESS_MAX_BYTES;
  if (section === 'detail') return GOODS_DETAIL_COMPRESS_MAX_BYTES;
  return 0;
}

// 下载功能的压缩判定：主图与 SKU 图、开关打开、且当前字节数超限时为 true。
export function shouldCompressGoodsImage(section: unknown, byteLength: unknown, enabled: unknown): boolean {
  if (!enabled) return false;
  if (section !== 'main' && section !== 'sku') return false;
  const size = Number(byteLength);
  if (!Number.isFinite(size) || size <= 0) return false;
  return size > GOODS_COMPRESS_MAX_BYTES;
}

// 上架千帆时的压缩判定：主图/SKU 超 3MiB、详情图超 5MiB。
export function shouldCompressListingImage(section: unknown, byteLength: unknown, enabled: boolean = true): boolean {
  if (!enabled) return false;
  const limit = goodsCompressLimitFor(section);
  if (!limit) return false;
  const size = Number(byteLength);
  if (!Number.isFinite(size) || size <= 0) return false;
  return size > limit;
}

export function scaledDimensions(width: unknown, height: unknown, factor: unknown): { width: number; height: number } {
  const f = Number(factor);
  const w = Math.max(1, Math.floor((Number(width) || 1) * (Number.isFinite(f) ? f : 1)));
  const h = Math.max(1, Math.floor((Number(height) || 1) * (Number.isFinite(f) ? f : 1)));
  return { width: w, height: h };
}

export function isGoodsDetailRoute(href: unknown): boolean {
  const text = String(href || '');
  if (!text) return false;
  let pathname = text;
  try {
    pathname = new URL(text, 'https://www.xiaohongshu.com').pathname;
  } catch (_) {
    const cut = text.search(/[?#]/);
    if (cut >= 0) pathname = text.slice(0, cut);
  }
  return GOODS_ROUTE_RE.test(pathname);
}

export function getGoodsIdFromHref(href: unknown): string {
  const text = String(href || '');
  let pathname = text;
  try {
    pathname = new URL(text, 'https://www.xiaohongshu.com').pathname;
  } catch (_) {
    const cut = text.search(/[?#]/);
    if (cut >= 0) pathname = text.slice(0, cut);
  }
  const match = pathname.match(/^\/goods-detail\/([0-9a-zA-Z_-]{6,})/);
  return match ? match[1] : '';
}

export function isXhsImageCdnUrl(url: unknown): boolean {
  try {
    const u = new URL(String(url || ''));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const host = u.hostname.toLowerCase();
    return IMAGE_CDN_HOST_RE.test(host) || IMAGE_CDN_EXACT_HOSTS.has(host);
  } catch (_) {
    return false;
  }
}

// Raw-text (HTML / JS chunk) URL extraction with conservative trimming.
// Handles the common `\u002F` escaping used inside inline JSON payloads.
export function extractUrlsFromText(text: unknown): string[] {
  const source = String(text || '').replace(/\\u002[fF]/g, '/');
  const out: string[] = [];
  const matches = source.match(URL_TEXT_RE) || [];
  for (const raw of matches) {
    const trimmed = raw.replace(TRAILING_JUNK_RE, '');
    try {
      const u = new URL(trimmed);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') continue;
      out.push(u.href);
    } catch (_) {
      // not a URL — skip
    }
  }
  return out;
}

// True when the URL is an image served by an XHS CDN host and is not an app
// asset nor a decorative image. `includeDecorations` keeps decorative images
// but still rejects JS/CSS/fonts and non-CDN origins.
export function looksLikeGoodsImageUrl(url: unknown, options?: { includeDecorations?: boolean } | null): boolean {
  if (!isXhsImageCdnUrl(url)) return false;
  let u;
  try { u = new URL(String(url || '')); } catch (_) { return false; }
  const host = u.hostname.toLowerCase();
  if (STATIC_ASSET_HOST_RE.test(host)) return false;
  const path = u.pathname;
  if (STATIC_ASSET_PATH_RE.test(path)) return false;
  const includeDecorations = Boolean(options && options.includeDecorations);
  if (!includeDecorations && DECORATION_RE.test(host + path)) return false;
  return true;
}

// Canonical key: strips the query string and a trailing `!...` edit suffix,
// so the same underlying image at different widths/formats collapses.
export function canonicalGoodsImageKey(url: unknown): string {
  try {
    const u = new URL(String(url || ''));
    const path = u.pathname.replace(/![^/]*$/, '');
    return (u.hostname.toLowerCase() + path).toLowerCase();
  } catch (_) {
    return String(url || '');
  }
}

// Rough quality rank for choosing the best representative of one canonical
// image: an imageView2 width param decides (higher = better); no width param
// means the untransformed master file, which outranks any width-limited
// derivative of itself. 1x1 tracking pixels rank lowest.
export function rankGoodsImageCandidate(url: unknown): number {
  const text = String(url || '');
  const widthMatch = text.match(/\/w\/(\d{2,5})/);
  if (!widthMatch) return 4096;
  return Math.min(Number(widthMatch[1]) || 0, 4096);
}

// Dedupe by canonical key keeping the highest-ranked candidate. First-seen
// order is preserved for stable output.
export function dedupeGoodsImages(urls: Array<unknown> | null | undefined): string[] {
  const bestByKey = new Map<string, string>();
  const order: string[] = [];
  for (const raw of urls || []) {
    const url = String(raw || '').trim();
    if (!url || !isXhsImageCdnUrl(url)) continue;
    const key = canonicalGoodsImageKey(url);
    const prev = bestByKey.get(key);
    if (!prev) {
      bestByKey.set(key, url);
      order.push(key);
      continue;
    }
    if (rankGoodsImageCandidate(url) > rankGoodsImageCandidate(prev)) {
      bestByKey.set(key, url);
    }
  }
  return order.map(key => bestByKey.get(key)!);
}

export function normalizeGoodsSection(value: unknown): GoodsSection {
  return value === 'main' || value === 'detail' || value === 'sku' ? value : 'other';
}

// 详情图的切片规律（真机 API graphicDetailsV4.images 实测）：一张长图被拆成
// 连续两张——前一张 W×1500，后一张 W×<1500（宽度相同），如下载时两张都被
// 保留就会看到“详情图_01 是上半截、详情图_02 是下半截”。据此规划拼接分组。
export const GOODS_DETAIL_SLICE_HEIGHT = 1500;

export function planDetailImageGroups(entries: Array<GoodsPlanEntry | null | undefined> | null | undefined): number[][] {
  const list = Array.isArray(entries) ? entries : [];
  const groups: number[][] = [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    const next = list[i + 1];
    const w = Math.round(Number(item && item.width) || 0);
    const h = Math.round(Number(item && item.height) || 0);
    const nw = Math.round(Number(next && next.width) || 0);
    const nh = Math.round(Number(next && next.height) || 0);
    const isSplit = item && item.section === 'detail' && next && next.section === 'detail'
      && w > 0 && nw === w && h === GOODS_DETAIL_SLICE_HEIGHT
      && nh > 0 && nh < GOODS_DETAIL_SLICE_HEIGHT;
    if (isSplit) {
      groups.push([i, i + 1]);
      i += 1; // 下一张已并入本组
    } else {
      groups.push([i]);
    }
  }
  return groups;
}

// SKU 预览图来自页面「选规格」接口；同一规格名 + 同一底层图片的重复项折叠，
// 但故意不与主图/详情图去重——用户要的是每个规格单独一张文件。
export function dedupeSkuEntries(entries: Array<{ skuName?: unknown; url?: unknown } | null | undefined> | null | undefined): GoodsEntry[] {
  const seen = new Set<string>();
  const out: GoodsEntry[] = [];
  for (const entry of entries || []) {
    const skuName = normalizeSpace(entry && entry.skuName).slice(0, 60);
    const url = String((entry && entry.url) || '').trim();
    if (!skuName || !url || !looksLikeGoodsImageUrl(url, {})) continue;
    const key = skuName + '|' + canonicalGoodsImageKey(url);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ url, section: 'sku', skuName });
  }
  return out;
}

// Full pipeline: extract → filter → dedupe. DOM-derived candidates carry a
// section (main/detail/other); text-scanned URLs are section=other. The first
// section seen wins for a canonical key; an 'other' section upgrades to a
// known one when a better candidate arrives. URL quality still decides which
// derivative is kept.
export function collectGoodsImageEntries(domEntries: Array<{ url?: unknown; section?: unknown } | null | undefined> | null | undefined, textUrls: Array<unknown> | null | undefined, options: { includeDecorations?: boolean } | null | undefined): GoodsEntry[] {
  const merged: GoodsEntry[] = [];
  for (const item of domEntries || []) {
    const url = String((item && item.url) || '').trim();
    if (!url) continue;
    merged.push({ url, section: normalizeGoodsSection(item!.section) });
  }
  for (const url of textUrls || []) {
    const clean = String(url || '').trim();
    if (!clean) continue;
    merged.push({ url: clean, section: 'other' });
  }
  const filtered = merged.filter(item => looksLikeGoodsImageUrl(item.url, options));
  const bestByKey = new Map<string, GoodsEntry>();
  const order: string[] = [];
  for (const item of filtered) {
    const key = canonicalGoodsImageKey(item.url);
    const prev = bestByKey.get(key);
    if (!prev) {
      bestByKey.set(key, item);
      order.push(key);
      continue;
    }
    const mergedSection = prev.section === 'other' && item.section !== 'other' ? item.section : prev.section;
    if (rankGoodsImageCandidate(item.url) > rankGoodsImageCandidate(prev.url)) {
      bestByKey.set(key, { url: item.url, section: mergedSection });
    } else if (mergedSection !== prev.section) {
      bestByKey.set(key, { url: prev.url, section: mergedSection });
    }
  }
  return order.map(key => bestByKey.get(key)!);
}

export const GOODS_FORMAT_MODES = Object.freeze([
  { value: 'png', label: '高清 PNG' },
  { value: 'original', label: '原始格式' },
  { value: 'jpeg', label: 'JPEG q90' }
]);

export const GOODS_FORMAT_LABELS = Object.freeze({ png: '高清 PNG（imageView2/2/format/png）', original: '原始格式（不改写参数）', jpeg: 'JPEG q90（imageView2/2/format/jpeg/q/90）' });

// Userscript semantics: rewrite the image's query to force a full-size
// re-encode. `original` drops the query entirely (best-effort master file).
export function toHDGoodsUrl(url: unknown, mode: unknown): string {
  const search = mode === 'original' ? '' : (mode === 'jpeg' ? '?imageView2/2/format/jpeg/q/90' : '?imageView2/2/format/png');
  try {
    const u = new URL(String(url || ''));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return String(url || '');
    u.search = search;
    return u.href;
  } catch (_) {
    return String(url || '');
  }
}

export function extensionForMime(mime: unknown, fallback: string = 'png'): string {
  const text = String(mime || '').toLowerCase();
  if (/jpeg|jpg/.test(text)) return 'jpg';
  if (/png/.test(text)) return 'png';
  if (/webp/.test(text)) return 'webp';
  if (/gif/.test(text)) return 'gif';
  if (/avif/.test(text)) return 'avif';
  if (/heic/.test(text)) return 'heic';
  const safe = normalizeSpace(fallback).replace(/[^a-z0-9]/gi, '').toLowerCase();
  return safe || 'png';
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

// `<商品标题>-YYYYMMDD_HHmm.zip`；分卷时追加 `_partK`。标题走文件系统安全清洗。
export function buildGoodsZipFileName(now: unknown, title: unknown, partIndex: number = 0, partTotal: number = 1): string {
  // Duck-typed date check: callers may pass a Date from another realm (vm).
  const date = (now && typeof (now as Date).getTime === 'function' && !Number.isNaN((now as Date).getTime())) ? (now as Date) : new Date();
  const stamp = String(date.getFullYear())
    + pad2(date.getMonth() + 1)
    + pad2(date.getDate())
    + '_'
    + pad2(date.getHours())
    + pad2(date.getMinutes());
  const safeTitle = sanitizeFileName(title || '', '商品', 60);
  const base = `${safeTitle}-${stamp}`;
  return partTotal > 1 ? `${base}_part${partIndex + 1}.zip` : `${base}.zip`;
}

export function buildGoodsImageFileName(index: unknown, ext: unknown, section: unknown): string {
  const seq = String((Number(index) || 0) + 1).padStart(2, '0');
  const safeExt = String(ext || 'png').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'png';
  const prefix = section === 'main' ? '主图' : section === 'detail' ? '详情图' : (section ? '其它' : '');
  return prefix ? `${prefix}_${seq}.${safeExt}` : `${seq}.${safeExt}`;
}

// `SKU_<规格名>_<序号>.<ext>`，规格名保留中文、过滤文件系统非法字符。
export function buildGoodsSkuImageFileName(skuName: unknown, index: unknown, ext: unknown): string {
  const seq = String((Number(index) || 0) + 1).padStart(2, '0');
  const safeExt = String(ext || 'jpg').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'jpg';
  const safeName = sanitizeFileName(skuName || '', '规格', 40) || '规格';
  return `SKU_${safeName}_${seq}.${safeExt}`;
}

// info.txt 的元信息形态（字段全部可缺省，与函数内逐项运行时探测对应）。
// compressMain/compressSku 由 content/goods 的 compressStats() 构造。
interface GoodsInfoMeta {
  pageUrl?: string;
  goodsId?: string;
  title?: string;
  scannedAt?: string;
  count?: number;
  mode?: string;
  sections?: unknown;
  skus?: unknown;
  compressMain?: CompressStats | null;
  compressSku?: CompressStats | null;
  stitched?: number;
}
interface CompressStats {
  enabled?: unknown;
  compressed?: unknown;
  oversize?: unknown;
  failed?: unknown;
}

// info.txt 随压缩包一起导出的商品元信息。
export function buildGoodsInfoText(meta: GoodsInfoMeta | null | undefined): string {
  const m = meta || {};
  const lines = [
    '小红书商品高清图',
    '商品链接：' + (m.pageUrl || ''),
    '商品 ID：' + (m.goodsId || ''),
    '商品标题：' + (m.title || ''),
    '扫描时间：' + (m.scannedAt || ''),
    '图片数量：' + (Number(m.count) || 0),
    '高清格式：' + ((GOODS_FORMAT_LABELS as Record<string, string>)[m.mode as string] || m.mode || ''),
    '来源：小红书商品详情页（由“小红书网页版增强”扩展批量导出）'
  ];
  const sections = m.sections && typeof m.sections === 'object' ? (m.sections as Record<string, unknown>) : null;
  if (sections) {
    const parts = [];
    for (const section of ['main', 'detail', 'sku', 'other'] as const) {
      const n = Number(sections[section]) || 0;
      if (n > 0) parts.push(GOODS_SECTION_LABELS[section] + ' ' + n + ' 张');
    }
    if (parts.length) {
      const at = lines.findIndex(line => line.indexOf('图片数量：') === 0);
      lines.splice(at + 1, 0, '分区：' + parts.join('，'));
    }
  }
  const skus = Array.isArray(m.skus) ? m.skus : null;
  if (skus && skus.length) {
    const sourceAt = lines.findIndex(line => line.indexOf('来源：') === 0);
    const skuLines = ['SKU 规格：'];
    for (const sku of skus) {
      skuLines.push('  ' + String(sku && sku.name || '') + ' → ' + String(sku && sku.file || ''));
    }
    lines.splice(sourceAt >= 0 ? sourceAt : lines.length, 0, ...skuLines);
  }
  const addCompressLine = (label: string, meta: CompressStats | null | undefined) => {
    if (!meta || typeof meta !== 'object') return;
    const pieces = [label + '压缩：' + (meta.enabled ? '开启（目标 ≤3MB）' : '关闭')];
    if (Number(meta.compressed) > 0) pieces.push('已压缩 ' + Number(meta.compressed) + ' 张');
    if (Number(meta.oversize) > 0) pieces.push('仍超过 3MB ' + Number(meta.oversize) + ' 张');
    if (Number(meta.failed) > 0) pieces.push('无法解码 ' + Number(meta.failed) + ' 张（保留原图）');
    lines.splice(lines.length - 1, 0, pieces.join('，'));
  };
  addCompressLine('主图', m.compressMain);
  addCompressLine('SKU 图', m.compressSku);
  const stitched = Number(m.stitched) || 0;
  if (stitched > 0) {
    lines.splice(lines.length - 1, 0, '详情图拼接：' + stitched + ' 组（上下切片无损还原为整张 PNG）');
  }
  return lines.join('\n') + '\n';
}

export function getGoodsTitleFromDocument(documentRef: Document | null | undefined): string {
  try {
    const doc = documentRef || (typeof document !== 'undefined' ? document : null);
    const raw = doc && doc.title ? String(doc.title) : '';
    const cleaned = normalizeSpace(raw.replace(/\s*[-–_|]\s*小红书\s*$/, '').replace(/^(小红书\s*[-–_|]\s*)/, ''));
    return cleaned;
  } catch (_) {
    return '';
  }
}
