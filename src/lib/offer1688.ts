// 1688 铺货资料下载 + 千帆上架 payload 构造：纯函数（零 chrome API / 零 DOM 依赖）。
// 移植自同作者的 1688-helper（MIT）src/modules/downloadImages/pure.ts 原语义；
// 页面数据结构按 1688-helper docs/1688_PAGES.md §4 / §8.3 真机实测：
//   - 主图：result.data.Root.fields.dataJson.images[].fullPathImageURI（同对象的
//     size220x220ImageURI / size310x310ImageURI / searchImageURI / summImageURI 都是
//     预览图，禁用）；主源缺图时兜底 result.global.globalData.model.offerDetail.
//     mainImageList[] / imageList[]（fullPathImageURI ?? imageURI，相对路径
//     imageURI 由 toHighResUrl 补 cbu01.alicdn.com）
//   - SKU 规格图：dataJson.skuModel.skuProps[].value[].imageUrl（offerDetail.skuProps 为兜底源）
//   - SKU 价格库存：dataJson.skuModel.skuInfoMap（键 = specAttrs；真机样本另有
//     result.data.skuModel 变体，见 1688-helper tests/sku-model.test.ts）
//   - 详情图：result.data.description.fields.detailUrl → fetch 得到的
//     `var offer_details={"content":"<img …>"}` 文本（fetch 不在本模块职责内，
//     这里只接收 detailText 字符串）
// 真实页面把整包 JSON 内联在 <script> 里：`window.context = {…}` 或
// `window.context=(function(b,d){return d})(window.contextPath,{…})`（IIFE 实参）。
// CSP 可能让内联脚本不执行，因此绝不依赖 window 对象，一律解析脚本文本。
//
// 业务规则（用户拍板，2026-12-27 任务书）：
//   1. 1688→千帆 售价 = 基价 × 1.5（LISTING_MARKUP_FACTOR），四舍五入到分（2 位）；
//   2. zip 文件名 1688_<商品标题>-<时间戳>.zip（时间戳复用 listingStamp）；
//   3. zip 条目名沿用 1688-helper：主图01.JPG / 详情图01.PNG / SKU图01.JPG
//      （类名 + 2 位序号 + 大写真实扩展名，序号按商品内顺序从 01 起）；
//   4. 主图/SKU 图 >3MiB 才压缩，详情图永不压缩（1688-helper 原语义）。

import { sanitizeFileName } from './zip.ts';
import { listingStamp } from './listing.ts';
import { normalizeSpace } from './text.ts';

/** 主图 / SKU 图体积上限：超过须压缩（3 MiB）。详情图永不压缩。 */
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

// 用户拍板（2026-12-27 任务书）：1688→千帆上架售价 = 基价 × 1.5，四舍五入到分。
export const LISTING_MARKUP_FACTOR = 1.5;

// ark 商品标题上限 60 字（同 listing.ts TITLE_MAX；千帆上架两处共用一个上限，
// 该常量在 listing.ts 未导出，这里按任务书约束只 import listingStamp，故就地声明）。
const OFFER_TITLE_MAX = 60;

export type ImageCategory = 'main' | 'detail' | 'sku';

export const CATEGORY_LABEL: Record<ImageCategory, string> = {
  main: '主图',
  detail: '详情图',
  sku: 'SKU图',
};

/** SKU 规格维度（dataJson.skuModel.skuProps[] 的单条，fid 等无关字段丢弃） */
export interface SkuPropValue {
  name: string;
  imageUrl: string;
}

export interface SkuPropGroup {
  prop: string;
  value: SkuPropValue[];
}

/** skuInfoMap 条目（price / discountPrice 真机为 string|number；其余字段未用） */
export interface SkuInfoEntry {
  price?: string | number;
  discountPrice?: string | number;
  canBookCount?: string | number;
}

/** ZIP 条目：类名+序号+大写扩展名，如 主图01.JPG */
export interface DownloadItem {
  url: string;
  name: string;
  category: ImageCategory;
  /** 该类图片在商品中的顺序（从 1 开始） */
  index: number;
}

/** 下载清单输入：主图 / SKU 图原始 URL + 详情接口脚本文本 */
export interface OfferDownloadInput {
  main?: string[] | null;
  sku?: string[] | null;
  detailText?: string | null;
}

/** extractOfferData 的输出：缺什么给空（'' / [] / {}），绝不伪造 */
export interface OfferExtract {
  /** 内联 JSON 里能探到的 offerId（可能没有；调用方通常从 URL 取） */
  offerId?: string;
  /** 内联 JSON 里的标题（常见于 product 信息；没有给 ''，调用方从 DOM 兜底） */
  title: string;
  main: string[];
  skuProps: SkuPropGroup[];
  skuInfoMap: Record<string, SkuInfoEntry>;
  detailUrl?: string;
  /** 被高清化规则丢弃的 URL 数（非 alicdn / 非图片），供上层告警，避免静默缺图 */
  droppedCount: number;
}

const ALLOWED_HOST_SUFFIX = 'alicdn.com';
const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif)(?:\?.*)?$/i;

/**
 * 归一化图片 URL 为高清原图（1688-helper 原语义移植）：
 *  - 协议相对 //host/... 补 https；http 升 https
 *  - 页面常见相对路径 img/ibank/... 补 cbu01.alicdn.com
 *  - 去掉 alicdn 的尺寸/用途后缀（.220x220 / .310x310 / .search / .summ / _60x60q90 等）
 * 非法（非 alicdn 域名、非图片扩展名）返回 null。
 */
export function toHighResUrl(raw: unknown): string | null {
  const s = (typeof raw === 'string' ? raw : '').trim().replace(/&amp;/g, '&');
  if (!s) return null;
  let url: string;
  if (s.startsWith('//')) url = `https:${s}`;
  else if (/^https?:\/\//i.test(s)) url = s.replace(/^http:\/\//i, 'https://');
  else if (/^img\//i.test(s)) url = `https://cbu01.alicdn.com/${s}`;
  else return null;

  // 只剥已知的预览后缀（.220x220 / _60x60q90 / .search / .summ）；不用宽泛的
  // small/thumb 词，以免把合法原图名（如 product-small.jpg）改写到不存在的资源
  url = url.replace(/[._](?:search|summ|\d{1,4}x\d{1,4}(?:q\d{1,2})?)(?=\.(?:jpe?g|png|webp|gif)(?:$|\?))/i, '');

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.toLowerCase();
  if (host !== ALLOWED_HOST_SUFFIX && !host.endsWith(`.${ALLOWED_HOST_SUFFIX}`)) return null;
  if (!IMAGE_EXT_RE.test(parsed.pathname)) return null;
  return parsed.href;
}

/** 保序去重 */
export function dedupeUrls(urls: string[] | null | undefined): string[] {
  return [...new Set((Array.isArray(urls) ? urls : []).filter((u): u is string => typeof u === 'string'))];
}

/** 取大写扩展名（ZIP 内命名用，如 .JPG / .PNG），缺省 .JPG */
export function extOf(url: unknown): string {
  const m = /(\.(?:jpe?g|png|webp|gif))(?:[?#].*)?$/i.exec(String(url || ''));
  const ext = (m?.[1] ?? '.jpg').toUpperCase();
  return ext === '.JPEG' ? '.JPG' : ext;
}

/** 路径段清洗：去掉路径分隔符与控制字符，空值回退 fallback */
export function safeSegment(raw: unknown, fallback: string): string {
  const s = (typeof raw === 'string' ? raw : '').replace(/[\\/\0-\x1f]/g, '').trim();
  return s || fallback;
}

/** 截取从 start 开始、括号平衡且忽略字符串内括号的最外层 JSON 对象 */
function balancedJsonObject(text: string, start: number): string | null {
  if (text[start] !== '{') return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i += 1) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

/** 从详情接口脚本文本解析高清详情图 URL（可解析 var offer_details={...} 或直接 HTML） */
export function parseDetailImages(text: unknown): string[] {
  if (!text || typeof text !== 'string') return [];
  let html = text;
  const marker = 'offer_details';
  // 锚定 marker 之后的第一个 '='，而不是全文第一个 '='：脚本前面可能有别的
  // 赋值（window.x={…};var offer_details={…}），错切对象后 JSON 无 content 会
  // 退回原文扫描，而原文里 img 是 JSON 转义引号（src=\"…\"），属性正则提不到
  // 图（评审修正 2026-12-27，1688-helper 原实现的脆弱点）。
  const markerIdx = text.indexOf(marker);
  if (markerIdx >= 0) {
    const eq = text.indexOf('=', markerIdx);
    if (eq >= 0) {
      const start = text.indexOf('{', eq);
      if (start >= 0) {
        const raw = balancedJsonObject(text, start);
        if (raw) {
          try {
            const parsed = JSON.parse(raw) as { content?: unknown };
            if (typeof parsed.content === 'string') html = parsed.content;
          } catch {
            // 脚本不是合法 JSON（页面结构变化）→ 退回在原文里找 img，不伪造
          }
        }
      }
    }
  }
  const out: string[] = [];
  const imgRe = /<img\b[^>]*>/gi;
  const attr = (tag: string, name: string): string | undefined => {
    const m = new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, 'i').exec(tag);
    return m?.[1];
  };
  for (const match of html.matchAll(imgRe)) {
    const tag = match[0] || '';
    // 详情图常见懒加载：先取真实地址属性，src 常是 1x1 占位图
    const raw = attr(tag, 'data-src') ?? attr(tag, 'data-lazy-src') ?? attr(tag, 'data-ks-lazyload') ?? attr(tag, 'src');
    if (!raw || /placeholder|loading|1x1|blank/i.test(raw)) continue;
    const url = toHighResUrl(raw);
    if (url) out.push(url);
  }
  return dedupeUrls(out);
}

/** 由采集结果生成 ZIP 条目清单：类名+该类内顺序（主图01.JPG…）；同类 URL 保序去重 */
export function buildOfferItems(payload: OfferDownloadInput | null | undefined): DownloadItem[] {
  const input = payload || {};
  const groups: Array<[ImageCategory, string[]]> = [
    ['main', Array.isArray(input.main) ? input.main : []],
    ['detail', input.detailText ? parseDetailImages(input.detailText) : []],
    ['sku', Array.isArray(input.sku) ? input.sku : []],
  ];
  const items: DownloadItem[] = [];
  for (const [category, urls] of groups) {
    const normalized = dedupeUrls(urls.map(toHighResUrl).filter((u): u is string => u !== null));
    normalized.forEach((url, i) => {
      items.push({
        url,
        name: `${CATEGORY_LABEL[category]}${String(i + 1).padStart(2, '0')}${extOf(url)}`,
        category,
        index: i + 1,
      });
    });
  }
  return items;
}

/** 仅主图/SKU 图超过 3MiB 时需要压缩；详情图保持原图（1688-helper 原语义） */
export function needsCompression(size: unknown, category: ImageCategory): boolean {
  return category !== 'detail' && Number(size) > MAX_IMAGE_BYTES;
}

/** 统计被高清化规则丢弃的 URL 数（非 alicdn / 非图片），供上层告警 */
export function countDroppedUrls(payload: OfferDownloadInput | null | undefined): number {
  const input = payload || {};
  return [...(Array.isArray(input.main) ? input.main : []), ...(Array.isArray(input.sku) ? input.sku : [])]
    .filter((u): u is string => typeof u === 'string' && u.trim().length > 0 && toHighResUrl(u) === null)
    .length;
}

// ---------------------------------------------------------------------------
// 内联脚本解析 → OfferExtract
// ---------------------------------------------------------------------------

// 只处理含这些标记的脚本，缩小解析面（任务书 2026-12-27）。
const SCRIPT_MARKERS = ['skuModel', 'fullPathImageURI', 'offer_details'];

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function pickPath(obj: unknown, path: string[]): unknown {
  let cur: unknown = obj;
  for (const key of path) {
    const node = asObject(cur);
    if (!node) return undefined;
    cur = node[key];
  }
  return cur;
}

/** 主图收集：三源拼接（1688-helper 注入端原语义）——dataJson.images、
 *  offerDetail.mainImageList、offerDetail.imageList 依序并入，去重交由下游
 *  （buildOfferItems / buildOfferListingPayload 的 dedupeUrls）。真机 E2E
 *  （1688-helper，真实商品 31 张主图逐一核验）验证的正是拼接行为：轮播图
 *  可能分散在不同源，主源有图就忽略兜底源会漏图（评审修正 2026-12-27，
 *  推翻任务书初稿的「兜底」措辞）。 */
function collectMainImages(dataJson: unknown, offerDetail: unknown): string[] {
  const out: string[] = [];
  const pushFrom = (list: unknown): void => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      const o = asObject(item);
      if (!o) continue;
      const full = o.fullPathImageURI ?? o.imageURI;
      if (typeof full === 'string' && full.trim()) out.push(full);
    }
  };
  pushFrom(pickPath(dataJson, ['images']));
  pushFrom(pickPath(offerDetail, ['mainImageList']));
  pushFrom(pickPath(offerDetail, ['imageList']));
  return out;
}

/** skuProps 校验收敛：prop / value[].name 必填，imageUrl 容缺（''） */
function collectSkuProps(raw: unknown): SkuPropGroup[] {
  if (!Array.isArray(raw)) return [];
  const groups: SkuPropGroup[] = [];
  for (const item of raw) {
    const o = asObject(item);
    const prop = normalizeSpace(o && o.prop);
    if (!o || !prop) continue;
    const values: SkuPropValue[] = [];
    for (const v of (Array.isArray(o.value) ? o.value : [])) {
      const vo = asObject(v);
      const name = normalizeSpace(vo && vo.name);
      if (!vo || !name) continue;
      values.push({ name, imageUrl: typeof vo.imageUrl === 'string' ? vo.imageUrl : '' });
    }
    if (values.length) groups.push({ prop, value: values });
  }
  return groups;
}

/** skuInfoMap 校验收敛：只保留带可用价格字段的条目（price/discountPrice: string|number） */
function collectSkuInfoMap(raw: unknown): Record<string, SkuInfoEntry> {
  const src = asObject(raw);
  if (!src) return {};
  const out: Record<string, SkuInfoEntry> = {};
  for (const [key, value] of Object.entries(src)) {
    const o = asObject(value);
    if (!o) continue;
    const price = typeof o.price === 'string' || typeof o.price === 'number' ? o.price : undefined;
    const discount = typeof o.discountPrice === 'string' || typeof o.discountPrice === 'number' ? o.discountPrice : undefined;
    if (price === undefined && discount === undefined) continue;
    const entry: SkuInfoEntry = {};
    if (price !== undefined) entry.price = price;
    if (discount !== undefined) entry.discountPrice = discount;
    const stock = typeof o.canBookCount === 'string' || typeof o.canBookCount === 'number' ? o.canBookCount : undefined;
    if (stock !== undefined) entry.canBookCount = stock;
    out[key] = entry;
  }
  return out;
}

/**
 * 候选 JSON 对象起点。真实页面两种包裹（都按真机样本）：
 *  1) `window.context = {…}` —— 赋值等号后紧跟 `{`；
 *  2) `window.context=(function(b,d){return d})(window.contextPath,{…})`（1688-helper
 *     tests/sku-model.test.ts 真机样本）—— JSON 是 IIFE 实参，等号后是 `(`，
 *     因此额外锚定「首键为 "result" 的对象」与 `"skuModel":` 后的对象。
 */
function candidateObjectStarts(text: string): number[] {
  const starts: number[] = [];
  const seen = new Set<number>();
  const push = (index: number): void => {
    if (index >= 0 && index < text.length && text[index] === '{' && !seen.has(index)) {
      seen.add(index);
      starts.push(index);
    }
  };
  for (let i = text.indexOf('='); i >= 0; i = text.indexOf('=', i + 1)) {
    let j = i + 1;
    while (j < text.length && /\s/.test(text[j])) j += 1;
    push(j);
  }
  let m: RegExpExecArray | null;
  const resultRe = /\{\s*"result"\s*:/g;
  while ((m = resultRe.exec(text)) !== null) push(m.index);
  const skuRe = /"skuModel"\s*:\s*\{/g;
  while ((m = skuRe.exec(text)) !== null) push(m.index + m[0].length - 1);
  return starts;
}

/** 把一个解析成功的 JSON 对象里的商品字段并入累计结果（首见优先，绝不抛错） */
function absorbObject(obj: Record<string, unknown>, acc: OfferExtract): void {
  const dataJson = pickPath(obj, ['result', 'data', 'Root', 'fields', 'dataJson']);
  const offerDetail = pickPath(obj, ['result', 'global', 'globalData', 'model', 'offerDetail']);
  if (!acc.main.length) acc.main = collectMainImages(dataJson, offerDetail);
  // SKU：Root.fields.dataJson.skuModel 为主源；真机样本另有 result.data.skuModel
  // 变体（1688-helper skuModel.ts）；offerDetail.skuProps 为兜底；`"skuModel":`
  // 锚点直接命中 skuModel 对象本身（skuProps/skuInfoMap 在顶层）。
  if (!acc.skuProps.length) {
    acc.skuProps = collectSkuProps(
      pickPath(dataJson, ['skuModel', 'skuProps'])
      ?? pickPath(obj, ['result', 'data', 'skuModel', 'skuProps'])
      ?? pickPath(offerDetail, ['skuProps'])
      ?? pickPath(obj, ['skuModel', 'skuProps'])
      ?? pickPath(obj, ['skuProps'])
    );
  }
  if (!Object.keys(acc.skuInfoMap).length) {
    acc.skuInfoMap = collectSkuInfoMap(
      pickPath(dataJson, ['skuModel', 'skuInfoMap'])
      ?? pickPath(obj, ['result', 'data', 'skuModel', 'skuInfoMap'])
      ?? pickPath(offerDetail, ['skuInfoMap'])
      ?? pickPath(obj, ['skuModel', 'skuInfoMap'])
      ?? pickPath(obj, ['skuInfoMap'])
    );
  }
  if (!acc.detailUrl) {
    const url = pickPath(obj, ['result', 'data', 'description', 'fields', 'detailUrl']);
    if (typeof url === 'string' && /^https?:\/\//i.test(url.trim())) acc.detailUrl = url.trim();
  }
  if (!acc.title) {
    // 标题在内联 JSON 里的位置无真机样本佐证，只做少量候选探测，取不到给 ''
    //（调用方从 document.title 兜底，见 1688-helper sku-collector.ts 同款策略）。
    for (const path of [
      ['result', 'data', 'Root', 'fields', 'dataJson', 'subject'],
      ['result', 'data', 'Root', 'fields', 'dataJson', 'title'],
      ['result', 'global', 'globalData', 'model', 'offerDetail', 'title'],
    ]) {
      const t = pickPath(obj, path);
      if (typeof t === 'string' && normalizeSpace(t)) {
        acc.title = normalizeSpace(t);
        break;
      }
    }
  }
  if (!acc.offerId) {
    for (const path of [
      ['result', 'data', 'Root', 'fields', 'dataJson', 'offerId'],
      ['result', 'global', 'globalData', 'model', 'offerDetail', 'offerId'],
    ]) {
      const id = pickPath(obj, path);
      if (typeof id === 'string' || typeof id === 'number') {
        const s = String(id).trim();
        if (s) {
          acc.offerId = s;
          break;
        }
      }
    }
  }
}

/**
 * 从 document 采集到的内联脚本文本数组提取商品数据。逐脚本、逐候选对象尝试
 * 「balancedJsonObject → JSON.parse」；解析失败或字段缺失就跳过，绝不抛错、
 * 绝不伪造（缺什么给空）。
 */
export function extractOfferData(scripts: string[] | null | undefined): OfferExtract {
  const acc: OfferExtract = { title: '', main: [], skuProps: [], skuInfoMap: {}, droppedCount: 0 };
  for (const raw of Array.isArray(scripts) ? scripts : []) {
    if (typeof raw !== 'string' || !raw) continue;
    if (!SCRIPT_MARKERS.some(marker => raw.includes(marker))) continue;
    for (const start of candidateObjectStarts(raw)) {
      const balanced = balancedJsonObject(raw, start);
      if (!balanced) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(balanced);
      } catch {
        continue; // JS 字面量 / 页面结构变化 → 跳过
      }
      const obj = asObject(parsed);
      if (obj) absorbObject(obj, acc);
    }
  }
  const skuUrls: string[] = [];
  for (const group of acc.skuProps) {
    for (const v of group.value) {
      if (v.imageUrl) skuUrls.push(v.imageUrl);
    }
  }
  acc.droppedCount = countDroppedUrls({ main: acc.main, sku: skuUrls });
  return acc;
}

// ---------------------------------------------------------------------------
// 加价与价格表
// ---------------------------------------------------------------------------

const OFFER_PRICE_RE = /^\s*[¥￥]?\s*(\d+(?:\.\d+)?)\s*$/;

/** 解析价格文本为正数：'3.5' / '¥2.98' / 2.98 → number；解析不了（含 0/负数/空）→ null */
function parseOfferPrice(value: unknown): number | null {
  let n: number;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string') {
    const m = OFFER_PRICE_RE.exec(value);
    if (!m) return null;
    n = Number(m[1]);
  } else return null;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * 上架售价 = 基价 × 加价倍率（默认 1.5，用户拍板 2026-12-27），四舍五入到分，
 * 字符串输出（'3.5'→'5.25'、'¥2.98'→'4.47'、'¥9'→'13.5'）；解析不了返回 ''。
 */
export function applyMarkup(base: unknown, factor?: number): string {
  const n = parseOfferPrice(base);
  if (n === null) return '';
  const f = Number(factor);
  const mult = Number.isFinite(f) && f > 0 ? f : LISTING_MARKUP_FACTOR;
  return String(Math.round(n * mult * 100) / 100);
}

/** 已知规格值名索引，最长优先（值名可能互为前缀） */
function knownValueNames(skuProps: SkuPropGroup[] | null | undefined): string[] {
  const names: string[] = [];
  for (const group of Array.isArray(skuProps) ? skuProps : []) {
    for (const v of (Array.isArray(group && group.value) ? group.value : [])) {
      const name = normalizeSpace(v && v.name);
      if (name) names.push(name);
    }
  }
  return Array.from(new Set(names)).sort((a, b) => b.length - a.length);
}

/**
 * 拆分 skuInfoMap 键（specAttrs）为规格值数组：先精确匹配已知规格值名（最长
 * 优先，值间允许 , ， 、 与空白，也允许无分隔连写）；匹配不出再退化按
 * `,` `，` `、` 切分（任务书 2026-12-27：多维度键大概率为逗号连接，需按已知
 * 规格值容错拆分）。
 */
function segmentSpecAttrs(specAttrs: string, known: string[]): string[] {
  const text = normalizeSpace(specAttrs);
  if (!text) return [];
  const values: string[] = [];
  let i = 0;
  let ok = true;
  while (i < text.length) {
    const hit = known.find(name => text.startsWith(name, i));
    if (hit !== undefined) {
      values.push(hit);
      i += hit.length;
      continue;
    }
    const sep = /^[\s,，、]+/.exec(text.slice(i));
    if (sep) {
      i += sep[0].length;
      continue;
    }
    ok = false;
    break;
  }
  if (ok && values.length) return values;
  return text.split(/[,，、]/).map(v => v.trim()).filter(Boolean);
}

/**
 * 由 skuInfoMap + skuProps 生成价格表。键形式沿用本项目 listing.ts 的
 * extractVariantPriceMap 策略：`values 排序后 '|' 连接`、`values 原序 '|' 连接`、
 * 以及每个单值，四种都放（首个命中不覆盖）。基价 = discountPrice ?? price
 * （组合价优先；discountPrice 解析不出时退 price）→ ×加价倍率。
 */
export function buildOfferPriceMap(
  skuInfoMap: Record<string, SkuInfoEntry> | null | undefined,
  skuProps: SkuPropGroup[] | null | undefined,
  factor?: number
): Record<string, string> {
  const map: Record<string, string> = {};
  const info = (skuInfoMap && typeof skuInfoMap === 'object') ? skuInfoMap : {};
  const known = knownValueNames(skuProps);
  for (const [specAttrs, entry] of Object.entries(info)) {
    const price = applyMarkup(entry && entry.discountPrice, factor) || applyMarkup(entry && entry.price, factor);
    if (!price) continue;
    const values = segmentSpecAttrs(specAttrs, known);
    if (!values.length) continue;
    const put = (key: string): void => {
      if (key && !map[key]) map[key] = price;
    };
    put(values.slice().sort().join('|'));
    put(values.join('|'));
    for (const v of values) put(v);
  }
  return map;
}

// ---------------------------------------------------------------------------
// 千帆上架 payload / zip 文件名
// ---------------------------------------------------------------------------

// 调用方输入形态：字段全部可缺省，函数内逐项探测（同 listing.ts ListingPayloadInput）。
export interface OfferListingInput {
  extract?: OfferExtract | null | undefined;
  detailText?: string | null;
  offerId?: string | null;
  pageUrl?: string | null;
  title?: string | null;
  markupFactor?: number;
}

// 与 listing.ts 的 ListingPayload 同形（结构一致；该类型未导出，任务书约束本模块
// 只 import listingStamp，故就地声明，形态由 isListingPayload 与单测锁定）。
export interface OfferListingPayload {
  title: string;
  goodsId: string;
  pageUrl: string;
  images: { main: string[]; detail: string[] };
  skus: Array<{ name: string; url: string; price: string }>;
  fallbackPrice: string;
  priceMap: Record<string, string>;
  variantBody: string;
  specs: Array<{ name: string; values: string[] }>;
  capturedAt: number;
}

/** 1688 标题清洗：去「 - 阿里巴巴」站点尾缀 → normalizeSpace → 60 字截断。
 *  不做 XHS 的「·」品牌截断 —— 那是小红书商品专属规则（见 listing.ts
 *  buildListingTitle 的用户决策），1688 标题没有该结构。 */
function buildOfferTitle(raw: unknown): string {
  const text = normalizeSpace(raw || '').replace(/ - 阿里巴巴$/, '');
  const chars = Array.from(text);
  return chars.length > OFFER_TITLE_MAX ? chars.slice(0, OFFER_TITLE_MAX).join('') : text;
}

/** skuInfoMap 里可得的最小基价（discountPrice 优先，price 兜底）；无则 null */
function minBasePrice(skuInfoMap: Record<string, SkuInfoEntry> | null | undefined): number | null {
  let min: number | null = null;
  for (const entry of Object.values(skuInfoMap || {})) {
    const base = parseOfferPrice(entry && entry.discountPrice) ?? parseOfferPrice(entry && entry.price);
    if (base === null) continue;
    if (min === null || base < min) min = base;
  }
  return min;
}

/**
 * 组装与本项目 buildListingPayload 同形的千帆上架 payload（可通过 isListingPayload）。
 *  - title：输入 title（调用方已做 extract.title / DOM 兜底）→ 尾缀剥离 + 60 截断
 *  - images.main = extract.main 高清化去重；images.detail = parseDetailImages(detailText)
 *  - skus = 第一个带图维度中**带图**的 value → { name, url, price }（空 url 剔除，
 *    与千帆端下标对齐）；无任何维带图时为 []
 *  - fallbackPrice = skuInfoMap 最小基价 × 倍率（无则 ''，绝不伪造）
 *  - priceMap = buildOfferPriceMap(...)；variantBody = ''（1688 无 /toc/variant 通道）
 *  - specs = 全部维度 { name: prop, values }（千帆端勾选纯文字规格用）
 */
export function buildOfferListingPayload(input: OfferListingInput | null | undefined): OfferListingPayload {
  const src = input || {};
  const emptyExtract: OfferExtract = { title: '', main: [], skuProps: [], skuInfoMap: {}, droppedCount: 0 };
  const extract = (src.extract && typeof src.extract === 'object') ? src.extract : emptyExtract;
  const factor = src.markupFactor;
  const priceMap = buildOfferPriceMap(extract.skuInfoMap, extract.skuProps, factor);
  const minBase = minBasePrice(extract.skuInfoMap);
  const fallbackPrice = minBase === null ? '' : applyMarkup(minBase, factor);
  // 第一个「有 imageUrl 的维度」出 SKU 图；只保留能高清化出可用 url 的值：
  // 千帆端规格图匹配按下标对齐（content/listing.ts stepSpecs 用 payload.skus
  // 的数量选图、按下标填规格名），而上传侧对空 url 会 filter(Boolean) 跳过——
  // 留着空 url 条目会造成选图数与规格名错位（评审修正 2026-12-27）。
  // 无任何维带图 → skus = []（纯文字规格走 specs，价格走 priceMap/fallbackPrice）。
  const imageDim = extract.skuProps.find(group => (Array.isArray(group.value) ? group.value : [])
    .some(v => v && typeof v.imageUrl === 'string' && v.imageUrl.trim().length > 0));
  const skus = imageDim
    ? imageDim.value.map(v => {
      const name = normalizeSpace(v && v.name);
      return {
        name,
        url: toHighResUrl(v && v.imageUrl) || '',
        price: priceMap[name] || fallbackPrice,
      };
    }).filter(sku => sku.name && sku.url)
    : [];
  const titleSource = normalizeSpace(src.title || '') ? src.title : extract.title;
  return {
    title: buildOfferTitle(titleSource),
    goodsId: String(src.offerId || extract.offerId || ''),
    pageUrl: String(src.pageUrl || ''),
    images: {
      main: dedupeUrls(extract.main.map(u => toHighResUrl(u)).filter((u): u is string => u !== null)),
      detail: parseDetailImages(typeof src.detailText === 'string' ? src.detailText : ''),
    },
    skus,
    fallbackPrice,
    priceMap,
    // 1688 没有 XHS 的 /toc/variant 签名接口，价格全部来自 skuInfoMap，无原始响应体可存。
    variantBody: '',
    specs: extract.skuProps.map(group => ({
      name: normalizeSpace(group && group.prop),
      values: (Array.isArray(group && group.value) ? group.value : [])
        .map(v => normalizeSpace(v && v.name))
        .filter(Boolean),
    })).filter(group => group.name && group.values.length),
    capturedAt: Date.now(),
  };
}

/** ZIP 文件名：`1688_<商品标题>-<时间戳>.zip`（用户拍板 2026-12-27）。
 *  时间戳复用 listingStamp（YYYYMMDD_HHmm）；标题走 sanitizeFileName 清洗。 */
export function buildOfferZipFileName(now: unknown, title: unknown): string {
  const safe = sanitizeFileName(title || '', '商品', 60);
  return `1688_${safe}-${listingStamp(now)}.zip`;
}
