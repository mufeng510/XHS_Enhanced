// 千帆自动上架 — 纯函数与常量。
// 输入来自 goods-detail 采集，输出给 ark.xiaohongshu.com 的 content script 驱动表单。
// 这里只放无副作用的函数，便于 node:test 直接验证。

// 显式 .ts 后缀：本文件进入「单测直接 require 源码 .ts」的加载链（offer1688.ts
// import 本文件的 listingStamp），Node require(esm)+类型剥离链要求显式扩展名
//（tsconfig allowImportingTsExtensions 注释，同 remote.ts → env.ts 的写法）。
import { sanitizeFileName } from './zip.ts';
import { normalizeSpace } from './text.ts';

export const LISTING_PAYLOAD_KEY = 'xhs-enhanced:listing-payload';
export const LISTING_STATE_KEY = 'xhs-enhanced:listing-state';
export const LISTING_ABORT_KEY = 'xhs-enhanced:listing-abort';
export const LISTING_CACHE_KEY = 'xhs-enhanced:listing-upload-cache';
export const LISTING_START_MESSAGE = 'xhs-enhanced:listing-start';
export const LISTING_INJECT_FILES_MESSAGE = 'xhs-enhanced:listing-inject-files';
export const LISTING_TRUSTED_CLICK_MESSAGE = 'xhs-enhanced:listing-trusted-click';
export const LISTING_INSTALL_SKU_HOOK_MESSAGE = 'xhs-enhanced:listing-install-sku-hook';

export const ARK_PICTURE_SPACE_URL = 'https://ark.xiaohongshu.com/app-system/pictureSpace';
export const ARK_CREATE_URL = 'https://ark.xiaohongshu.com/app-item/good/create';

// 真机确认的选项文案 / 限制（docs/design-auto-list.md）。
export const SHIPPING_TEMPLATE = '全国严谨基础包邮';
export const SALE_TIME_LABEL = '不设置，手工上架开售';
export const DEFAULT_INVENTORY = '9999';
export const TITLE_MAX = 60;
export const FOLDER_NAME_MAX = 20;
export const SKU_IMAGE_MAX_BYTES = 3 * 1024 * 1024;
export const SKU_IMAGE_RATIOS = Object.freeze([[1, 1], [3, 4]]);

export const LISTING_STEPS = Object.freeze([
  'idle', 'folder', 'upload', 'create', 'detail', 'specs', 'pricing', 'service', 'submit', 'done'
]);

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

// `<商品标题>-<时间戳>.zip` 同款时间戳：YYYYMMDD_HHmm。
export function listingStamp(now: unknown): string {
  const date = (now && typeof (now as Date).getTime === 'function' && !Number.isNaN((now as Date).getTime())) ? (now as Date) : new Date();
  return String(date.getFullYear())
    + pad2(date.getMonth() + 1)
    + pad2(date.getDate())
    + '_'
    + pad2(date.getHours())
    + pad2(date.getMinutes());
}

// 与下载功能同一语义：把 imageView2 里的 format 改成 png（高清无损），但保留
// 原查询串的其它参数（签名等），避免 toHDGoodsUrl 整段替换 query 破坏签名。
export function toListingImageUrl(url: unknown): string {
  const text = String(url || '');
  if (!/^https?:\/\//i.test(text)) return text;
  if (/format\/(webp|avif|heic)/i.test(text)) {
    return text.replace(/format\/(webp|avif|heic)/i, 'format/png');
  }
  return /[?]/.test(text) ? text : text + '?imageView2/2/format/png';
}

// 商品页 document.title 只是「商品详情」；真正标题在「商品名称」列表项里。
export function extractProductTitle(doc: Document | null | undefined): string {
  if (!doc || typeof doc.querySelectorAll !== 'function') return '';
  const labels = Array.from(doc.querySelectorAll('p.name'));
  const label = labels.find(el => normalizeSpace(el.textContent) === '商品名称');
  const value = label && label.parentElement ? label.parentElement.querySelector('p.text') : null;
  return value ? normalizeSpace(value.textContent) : '';
}

// 用户规则：采集到的标题在「·」处截断，去掉品牌；再按 ark 的 60 字上限截断。
// 品牌可能在首段（`MagicdollCraft·原创·…`）或在末段（`白色卷毛小羊… · 奶`）。
function looksLikeLatinBrand(segment: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9 .&'’_-]*$/.test(segment);
}

export function buildListingTitle(rawTitle: unknown, maxLength: number = TITLE_MAX): string {
  const text = normalizeSpace(rawTitle || '');
  let cleaned = text;
  if (text.includes('·')) {
    const parts = text.split('·').map(part => part.trim());
    const first = parts[0] || '';
    const last = parts[parts.length - 1] || '';
    const firstChars = Array.from(first).length;
    const lastChars = Array.from(last).length;
    if (parts.length > 1 && looksLikeLatinBrand(first)) {
      cleaned = parts.slice(1).join('·').trim() || text;
    } else if (parts.length > 1 && lastChars > 0 && lastChars * 2 < firstChars) {
      // 品牌尾缀（如「… · 奶」）：末段远短于主标题，保留前面的商品标题。
      cleaned = parts.slice(0, -1).join('·').trim() || text;
    } else {
      const core = parts.slice(1).join('·').trim();
      cleaned = core || text;
    }
  }
  const chars = Array.from(cleaned);
  const limit = Math.max(1, Number(maxLength) || TITLE_MAX);
  return chars.length > limit ? chars.slice(0, limit).join('') : cleaned;
}

// 图片空间归档：根目录按年 YYYY 建文件夹、年份内按月 MM 建子文件夹、商品文件夹
// 建在月份里。根目录的直接子文件夹有 20 个上限（真机 2026-12-30 确认），按年分层
// 后每年只占根目录一个位置。
export function buildYearFolderName(now: unknown): string {
  const date = validDate(now);
  return String(date.getFullYear());
}

// 月份子文件夹名：MM（两位补零），建在年份文件夹内。
export function buildMonthFolderName(now: unknown): string {
  const date = validDate(now);
  return pad2(date.getMonth() + 1);
}

function validDate(now: unknown): Date {
  return (now && typeof (now as Date).getTime === 'function' && !Number.isNaN((now as Date).getTime())) ? (now as Date) : new Date();
}

// 文件夹名上限 20 字。同名已存在时追加 `-MMDDHHmm`（仍能塞进 20 字）。
export function buildFolderName(title: unknown, exists: unknown, now: unknown): string {
  const base = sanitizeFileName(title || '', '商品', FOLDER_NAME_MAX);
  if (!exists) return Array.from(base).slice(0, FOLDER_NAME_MAX).join('');
  const date = (now && typeof (now as Date).getTime === 'function' && !Number.isNaN((now as Date).getTime())) ? (now as Date) : new Date();
  const suffix = '-' + pad2(date.getMonth() + 1) + pad2(date.getDate()) + pad2(date.getHours()) + pad2(date.getMinutes());
  const room = FOLDER_NAME_MAX - suffix.length;
  return Array.from(base).slice(0, Math.max(1, room)).join('') + suffix;
}

// 测试期：每轮文件夹名带秒级时间戳，避免同一分钟内重跑撞名。
export function buildTestFolderName(title: unknown, now: unknown): string {
  const date = (now && typeof (now as Date).getTime === 'function' && !Number.isNaN((now as Date).getTime())) ? (now as Date) : new Date();
  const suffix = '-' + pad2(date.getMonth() + 1) + pad2(date.getDate())
    + pad2(date.getHours()) + pad2(date.getMinutes()) + pad2(date.getSeconds());
  const base = sanitizeFileName(title || '', '商品', FOLDER_NAME_MAX);
  return Array.from(base).slice(0, Math.max(1, FOLDER_NAME_MAX - suffix.length)).join('') + suffix;
}

function findPriceDeep(value: unknown, depth: number = 0): string | null {
  if (value == null || depth > 4) return null;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return String(value);
  if (typeof value === 'string') {
    const m = value.match(/^\s*[¥￥]?\s*(\d+(?:\.\d{1,2})?)\s*$/);
    return m ? m[1] : null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findPriceDeep(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof value === 'object') {
    const preferred = ['price', 'salePrice', 'minPrice', 'priceText', 'salePriceText', 'promoPrice', 'finalPrice'];
    for (const key of preferred) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        const hit = findPriceDeep((value as Record<string, unknown>)[key], depth + 1);
        if (hit) return hit;
      }
    }
    for (const key of Object.keys(value)) {
      const hit = findPriceDeep((value as Record<string, unknown>)[key], depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

// 从 /toc/variant 完整响应体抽价格。结构随页面版本变化，故做深度容忍搜索；
// 抽不到时调用方用页面展示价兜底。
export function extractSkuPrices(body: unknown): (string | null)[] {
  let data: any; // JSON.parse 边界：结构与可信度由下方运行时探测决定
  try { data = JSON.parse(String(body || '')); } catch (_) { return []; }
  const templates = data && data.data && data.data.template_data;
  if (!Array.isArray(templates)) return [];
  return templates.map(item => findPriceDeep(item));
}

// 从 /toc/variant 响应里抽「每个最细规格组合」的价格。结构随页面版本变化，
// 这里容忍地遍历所有对象：同时含价格字段和规格值字段的节点就是一条 SKU。
// 返回的 key 用规格值拼接（排序后），调用方按组合行里的规格值查表。
const PRICE_KEYS = ['priceText', 'price', 'salePrice', 'finalPrice', 'promoPrice', 'salePriceText', 'minPrice', 'dealPrice'];
const SPEC_VALUE_KEYS = ['value', 'specValue', 'text', 'name', 'title'];

function specValuesOf(node: Record<string, unknown>) {
  const values: string[] = [];
  for (const key of SPEC_VALUE_KEYS) {
    const raw = node[key];
    if (typeof raw === 'string' || typeof raw === 'number') {
      const text = normalizeSpace(String(raw));
      // 纯数字规格值（如 73）也要保留，只排除带货币符号的价格文案。
      if (text && text.length <= 30 && !/[¥￥]/.test(text)) values.push(text);
    }
  }
  for (const key of ['specs', 'attributes', 'variants', 'specList']) {
    const list = node[key];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (item && typeof item === 'object') {
        const v = item.value != null ? item.value : (item.text != null ? item.text : item.name);
        if (v != null) {
          const text = normalizeSpace(String(v));
          if (text && text.length <= 30 && !/[¥￥]/.test(text)) values.push(text);
        }
      }
    }
  }
  return Array.from(new Set(values));
}

// 规格值可能带括号说明（如 "73【建议60-70cm】"），千帆价格表往往只显示
// 短值 "73"；查表时两种写法都要能命中。
export function shortSpecValue(value: unknown): string {
  return String(value == null ? '' : value)
    .replace(/[【\[(（][^】\])）]*[】\])）]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// 千帆「添加规格类型」是固定枚举（颜色分类 / 参考身高 / 尺码(spv) / 裤长 …），
// 小红书商品页的规格维度名不一定与之一致（如「规格/尺寸」），精确匹配会落空。
// 返回千帆侧选项的原文名；没有可对应项时返回 null。
export function matchArkSpecType(groupName: unknown, optionNames: Array<unknown> | null | undefined): string | null {
  const name = normalizeSpace(groupName || '');
  if (!name) return null;
  const options = (Array.isArray(optionNames) ? optionNames : []).map(normalizeSpace).filter(Boolean);
  if (!options.length) return null;
  const bare = (text: string) => String(text || '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
  const target = bare(name);
  // 1) 去掉括号说明后完全相同：「尺码(spv)」≈「尺码」
  const exact = options.find(option => bare(option) === target);
  if (exact) return exact;
  // 2) 语义同义词：按维度含义匹配千帆枚举
  const rules: Array<[RegExp, RegExp]> = [
    [/颜色|色系|配色|color/i, /颜色/],
    [/尺码|尺寸|码数|规格|size/i, /尺码|尺寸/],
    [/身高|高度/i, /身高/],
    [/年龄/i, /年龄/],
    [/款式|版型|风格|样式/i, /款式/],
    [/面料|材质|成分/i, /面料|材质/],
    [/裤长|衣长|裙长|长度/i, /长度|裤长|衣长/],
    [/包装|数量|件数/i, /数量|包装/],
    [/套装|组合/i, /套装/]
  ];
  for (const [from, to] of rules) {
    if (!from.test(name)) continue;
    const hit = options.find(option => to.test(option));
    if (hit) return hit;
  }
  // 3) 双向包含（去掉括号说明后）
  return options.find(option => {
    const text = bare(option);
    return Boolean(text) && (text.includes(target) || target.includes(text));
  }) || null;
}

export function extractVariantPriceMap(body: unknown): Record<string, string> {
  let data: any; // JSON.parse 边界：结构随页面版本变化，全部走运行时探测
  try { data = JSON.parse(String(body || '')); } catch (_) { return {}; }
  const map: Record<string, string> = {};
  // 真机结构：template_data[] 每一项 = 一个最细组合；
  // contentE1.variants[].value 是各维规格值，headerV4.dealPrice 是到手价。
  const templates = data && data.data && data.data.template_data;
  if (Array.isArray(templates)) {
    for (const item of templates) {
      const variants = item && item.contentE1 && item.contentE1.variants;
      const values = Array.isArray(variants)
        ? variants.map(v => normalizeSpace(v && v.value)).filter(Boolean) : [];
      const shorts = values.map(shortSpecValue);
      const header = item && item.headerV4;
      // 用户要求填原价（划线价），不是到手价 dealPrice。
      const price = normalizeSpace(header && header.priceText)
        || normalizeSpace(header && header.price)
        || normalizeSpace(header && header.dealPrice);
      if (!values.length || !price) continue;
      const put = (key: string, val: string) => { if (key && !map[key]) map[key] = val; };
      put(values.slice().sort().join('|'), price);
      put(values.join('|'), price);
      put(shorts.slice().sort().join('|'), price);
      put(shorts.join('|'), price);
      for (let i = 0; i < values.length; i += 1) {
        put(values[i], price);
        put(shorts[i], price);
      }
    }
  }
  if (Object.keys(map).length) return map;
  // 结构变化时容忍遍历：同时含价格和规格值的节点记一条 SKU。
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const item of node) walk(item); return; }
    let price: string | null = null;
    for (const key of PRICE_KEYS.concat(['dealPrice'])) {
      if (Object.prototype.hasOwnProperty.call(node, key)) {
        price = findPriceDeep((node as Record<string, unknown>)[key], 0);
        if (price) break;
      }
    }
    const values = specValuesOf(node as Record<string, unknown>);
    if (price && values.length >= 1) {
      const key = values.slice().sort().join('|');
      if (!map[key]) map[key] = price;
      for (const value of values) if (!map[value]) map[value] = price;
    }
    for (const key of Object.keys(node)) walk((node as Record<string, unknown>)[key]);
  };
  walk(data);
  return map;
}

// 多维规格商品的「已选」文案会带上级规格名 + 当前选中的子规格值
// （如「橙色-南瓜卫裤 73」）。千帆只需要第一维（颜色分类）的值作为
// 规格图对应的规格名，这里用面板里真实的规格选项名把它收敛回去。
export function resolveSkuColorName(selectedName: unknown, chipNames: Array<unknown> | null | undefined): string {
  const name = normalizeSpace(selectedName);
  const chips = (Array.isArray(chipNames) ? chipNames : []).map(normalizeSpace).filter(Boolean);
  const hit = chips.find(chip => name && name.startsWith(chip));
  return hit || name;
}

// 页面展示价：如「¥59.9 到手价 ¥38.8」取到手价（红色），否则取第一个价格。
export function extractDisplayedPrice(text: unknown): string {
  const str = String(text || '');
  const deal = str.match(/到手价\s*[¥￥]?\s*(\d+(?:\.\d{1,2})?)/);
  if (deal) return deal[1];
  const any = str.match(/[¥￥]\s*(\d+(?:\.\d{1,2})?)/);
  return any ? any[1] : '';
}

// goods-detail 采集侧的输入形态（字段全部可缺省，函数内逐项探测）。
interface ListingPayloadInput {
  title?: unknown;
  goodsId?: unknown;
  pageUrl?: unknown;
  images?: { main?: unknown; detail?: unknown } | null;
  skus?: Array<{ name?: unknown; url?: unknown; price?: unknown } | null | undefined> | null;
  fallbackPrice?: unknown;
  priceMap?: unknown;
  variantBody?: unknown;
  specs?: Array<{ name?: unknown; values?: unknown } | null | undefined> | null;
}
// 组装后的 payload：content/listing 按步骤消费的稳定形态。
export interface ListingPayload {
  title: string;
  goodsId: string;
  pageUrl: string;
  images: { main: unknown[]; detail: unknown[] };
  skus: Array<{ name: string; url: string; price: string }>;
  fallbackPrice: string;
  priceMap: Record<string, string>;
  variantBody: string;
  specs: Array<{ name: string; values: string[] }>;
  capturedAt: number;
}

// 组装 payload。skus 形如 { name, url, price }；images 为 { main, detail } URL 数组。
export function buildListingPayload(input: ListingPayloadInput | null | undefined): ListingPayload {
  const src = input || {};
  const title = buildListingTitle(src.title);
  const rawSkus = Array.isArray(src.skus) ? src.skus : [];
  const fallback = normalizeSpace(src.fallbackPrice || '');
  const skus = rawSkus.map((sku, index) => ({
    name: normalizeSpace(sku && sku.name) || '规格' + (index + 1),
    url: String((sku && sku.url) || ''),
    price: normalizeSpace(sku && sku.price) || fallback
  }));
  return {
    title,
    goodsId: String(src.goodsId || ''),
    pageUrl: String(src.pageUrl || ''),
    images: {
      main: (src.images && Array.isArray(src.images.main) ? src.images.main : []).slice(),
      detail: (src.images && Array.isArray(src.images.detail) ? src.images.detail : []).slice()
    },
    skus,
    // 展示价兜底：SKU 采集失败时价格表仍能填上，草稿可保存（人工再核对）。
    fallbackPrice: fallback,
    // 每个最细规格组合的售价（key 为规格值拼接，见 extractVariantPriceMap）。
    priceMap: ((src.priceMap && typeof src.priceMap === 'object') ? Object.assign({}, src.priceMap) : {}) as Record<string, string>,
    variantBody: String(src.variantBody || ''),
    // 规格面板里的全部维度及值；第一维（颜色）已由规格图覆盖，其余维度
    // 在千帆里是纯文字规格，需要另行勾选并填值。
    specs: (Array.isArray(src.specs) ? src.specs : []).map(group => ({
      name: normalizeSpace(group && group.name) || '',
      values: (Array.isArray(group && group.values) ? (group!.values as unknown[]) : []).map(normalizeSpace).filter(Boolean)
    })).filter(group => group.name && group.values.length),
    capturedAt: Date.now()
  };
}

// isListingPayload 的探测目标形态（字段按运行时逐项验证，全部可选）。
interface PayloadLike {
  images?: { main?: unknown; detail?: unknown } | null;
  skus?: unknown;
  title?: unknown;
}
export function isListingPayload(value: PayloadLike | null | undefined): boolean {
  if (!value || typeof value !== 'object') return false;
  return Array.isArray(value.images) === false
    && Boolean(value.images && Array.isArray(value.images.main) && Array.isArray(value.images.detail))
    && Array.isArray(value.skus)
    && typeof value.title === 'string';
}

export function nextStep(step: string): string {
  const index = LISTING_STEPS.indexOf(step);
  if (index < 0 || index >= LISTING_STEPS.length - 1) return 'done';
  return LISTING_STEPS[index + 1];
}

// 上传列表每行 = 文件名 + 大小 + 状态；外层容器还会包住多行和汇总文案。
// 从元素文本里判断某个文件的终态：只认「只包含这一个批次文件名」的短文本，
// 排除汇总/父容器；同一文件重试后会同时有旧「失败」行和新「成功」行，以成功为准。
export function uploadFileStatus(texts: Array<unknown> | null | undefined, name: unknown, batchNames: Array<unknown> | null | undefined): string | null {
  const target = String(name || '');
  if (!target) return null;
  const names = (Array.isArray(batchNames) && batchNames.length ? batchNames : [target])
    .map(item => String(item || ''))
    .filter(Boolean);
  const rows = (Array.isArray(texts) ? texts : [])
    .map(text => normalizeSpace(text))
    .filter(text => text && text.length <= 400 && /上传成功|失败/.test(text));
  const hits = rows.filter(text => text.includes(target)
    && names.filter(other => text.includes(other)).length === 1);
  if (!hits.length) return null;
  if (hits.some(text => /上传成功/.test(text) && !/失败/.test(text))) return 'ok';
  if (hits.some(text => /失败/.test(text))) return 'failed';
  return null;
}
