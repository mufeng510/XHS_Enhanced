// 千帆自动上架 — 纯函数与常量。
// 输入来自 goods-detail 采集，输出给 ark.xiaohongshu.com 的 content script 驱动表单。
// 这里只放无副作用的函数，便于 node:test 直接验证。

import { sanitizeFileName } from './zip.js';
import { normalizeSpace } from './text.js';

export const LISTING_PAYLOAD_KEY = 'xhs-enhanced:listing-payload';
export const LISTING_STATE_KEY = 'xhs-enhanced:listing-state';
export const LISTING_ABORT_KEY = 'xhs-enhanced:listing-abort';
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

function pad2(value) {
  return String(value).padStart(2, '0');
}

// `<商品标题>-<时间戳>.zip` 同款时间戳：YYYYMMDD_HHmm。
export function listingStamp(now) {
  const date = (now && typeof now.getTime === 'function' && !Number.isNaN(now.getTime())) ? now : new Date();
  return String(date.getFullYear())
    + pad2(date.getMonth() + 1)
    + pad2(date.getDate())
    + '_'
    + pad2(date.getHours())
    + pad2(date.getMinutes());
}

// 与下载功能同一语义：把 imageView2 里的 format 改成 png（高清无损），但保留
// 原查询串的其它参数（签名等），避免 toHDGoodsUrl 整段替换 query 破坏签名。
export function toListingImageUrl(url) {
  const text = String(url || '');
  if (!/^https?:\/\//i.test(text)) return text;
  if (/format\/(webp|avif|heic)/i.test(text)) {
    return text.replace(/format\/(webp|avif|heic)/i, 'format/png');
  }
  return /[?]/.test(text) ? text : text + '?imageView2/2/format/png';
}

// 商品页 document.title 只是「商品详情」；真正标题在「商品名称」列表项里。
export function extractProductTitle(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return '';
  const labels = Array.from(doc.querySelectorAll('p.name'));
  const label = labels.find(el => normalizeSpace(el.textContent) === '商品名称');
  const value = label && label.parentElement ? label.parentElement.querySelector('p.text') : null;
  return value ? normalizeSpace(value.textContent) : '';
}

// 用户规则：采集到的标题在「·」处截断，去掉首段品牌名；再按 ark 的 60 字上限截断。
export function buildListingTitle(rawTitle, maxLength = TITLE_MAX) {
  const text = normalizeSpace(rawTitle || '');
  const parts = text.split('·');
  const core = parts.length > 1 ? parts.slice(1).join('·').trim() : text;
  const cleaned = core || text;
  const chars = Array.from(cleaned);
  const limit = Math.max(1, Number(maxLength) || TITLE_MAX);
  return chars.length > limit ? chars.slice(0, limit).join('') : cleaned;
}

// 图片空间按月归档：顶层文件夹名 YYYY-MM（本地时间）。
export function buildMonthFolderName(now) {
  const date = (now && typeof now.getTime === 'function' && !Number.isNaN(now.getTime())) ? now : new Date();
  return String(date.getFullYear()) + '-' + pad2(date.getMonth() + 1);
}

// 文件夹名上限 20 字。同名已存在时追加 `-MMDDHHmm`（仍能塞进 20 字）。
export function buildFolderName(title, exists, now) {
  const base = sanitizeFileName(title || '', '商品', FOLDER_NAME_MAX);
  if (!exists) return Array.from(base).slice(0, FOLDER_NAME_MAX).join('');
  const date = (now && typeof now.getTime === 'function' && !Number.isNaN(now.getTime())) ? now : new Date();
  const suffix = '-' + pad2(date.getMonth() + 1) + pad2(date.getDate()) + pad2(date.getHours()) + pad2(date.getMinutes());
  const room = FOLDER_NAME_MAX - suffix.length;
  return Array.from(base).slice(0, Math.max(1, room)).join('') + suffix;
}

// 测试期：每轮文件夹名带秒级时间戳，避免同一分钟内重跑撞名。
export function buildTestFolderName(title, now) {
  const date = (now && typeof now.getTime === 'function' && !Number.isNaN(now.getTime())) ? now : new Date();
  const suffix = '-' + pad2(date.getMonth() + 1) + pad2(date.getDate())
    + pad2(date.getHours()) + pad2(date.getMinutes()) + pad2(date.getSeconds());
  const base = sanitizeFileName(title || '', '商品', FOLDER_NAME_MAX);
  return Array.from(base).slice(0, Math.max(1, FOLDER_NAME_MAX - suffix.length)).join('') + suffix;
}

function findPriceDeep(value, depth = 0) {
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
        const hit = findPriceDeep(value[key], depth + 1);
        if (hit) return hit;
      }
    }
    for (const key of Object.keys(value)) {
      const hit = findPriceDeep(value[key], depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

// 从 /toc/variant 完整响应体抽价格。结构随页面版本变化，故做深度容忍搜索；
// 抽不到时调用方用页面展示价兜底。
export function extractSkuPrices(body) {
  let data;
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

function specValuesOf(node) {
  const values = [];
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
export function shortSpecValue(value) {
  return String(value == null ? '' : value)
    .replace(/[【\[(（][^】\])）]*[】\])）]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractVariantPriceMap(body) {
  let data;
  try { data = JSON.parse(String(body || '')); } catch (_) { return {}; }
  const map = {};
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
      const put = (key, val) => { if (key && !map[key]) map[key] = val; };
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
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const item of node) walk(item); return; }
    let price = null;
    for (const key of PRICE_KEYS.concat(['dealPrice'])) {
      if (Object.prototype.hasOwnProperty.call(node, key)) {
        price = findPriceDeep(node[key], 0);
        if (price) break;
      }
    }
    const values = specValuesOf(node);
    if (price && values.length >= 1) {
      const key = values.slice().sort().join('|');
      if (!map[key]) map[key] = price;
      for (const value of values) if (!map[value]) map[value] = price;
    }
    for (const key of Object.keys(node)) walk(node[key]);
  };
  walk(data);
  return map;
}

// 多维规格商品的「已选」文案会带上级规格名 + 当前选中的子规格值
// （如「橙色-南瓜卫裤 73」）。千帆只需要第一维（颜色分类）的值作为
// 规格图对应的规格名，这里用面板里真实的规格选项名把它收敛回去。
export function resolveSkuColorName(selectedName, chipNames) {
  const name = normalizeSpace(selectedName);
  const chips = (Array.isArray(chipNames) ? chipNames : []).map(normalizeSpace).filter(Boolean);
  const hit = chips.find(chip => name && name.startsWith(chip));
  return hit || name;
}

// 页面展示价：如「¥59.9 到手价 ¥38.8」取到手价（红色），否则取第一个价格。
export function extractDisplayedPrice(text) {
  const str = String(text || '');
  const deal = str.match(/到手价\s*[¥￥]?\s*(\d+(?:\.\d{1,2})?)/);
  if (deal) return deal[1];
  const any = str.match(/[¥￥]\s*(\d+(?:\.\d{1,2})?)/);
  return any ? any[1] : '';
}

// 组装 payload。skus 形如 { name, url, price }；images 为 { main, detail } URL 数组。
export function buildListingPayload(input) {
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
    priceMap: (src.priceMap && typeof src.priceMap === 'object') ? Object.assign({}, src.priceMap) : {},
    variantBody: String(src.variantBody || ''),
    // 规格面板里的全部维度及值；第一维（颜色）已由规格图覆盖，其余维度
    // 在千帆里是纯文字规格，需要另行勾选并填值。
    specs: (Array.isArray(src.specs) ? src.specs : []).map(group => ({
      name: normalizeSpace(group && group.name) || '',
      values: (Array.isArray(group && group.values) ? group.values : []).map(normalizeSpace).filter(Boolean)
    })).filter(group => group.name && group.values.length),
    capturedAt: Date.now()
  };
}

export function isListingPayload(value) {
  if (!value || typeof value !== 'object') return false;
  return Array.isArray(value.images) === false
    && Boolean(value.images && Array.isArray(value.images.main) && Array.isArray(value.images.detail))
    && Array.isArray(value.skus)
    && typeof value.title === 'string';
}

export function nextStep(step) {
  const index = LISTING_STEPS.indexOf(step);
  if (index < 0 || index >= LISTING_STEPS.length - 1) return 'done';
  return LISTING_STEPS[index + 1];
}

// 上传列表每行 = 文件名 + 大小 + 状态；外层容器还会包住多行和汇总文案。
// 从元素文本里判断某个文件的终态：只认「只包含这一个批次文件名」的短文本，
// 排除汇总/父容器；同一文件重试后会同时有旧「失败」行和新「成功」行，以成功为准。
export function uploadFileStatus(texts, name, batchNames) {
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
