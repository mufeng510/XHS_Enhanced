// 1688 铺货助手面板（detail.1688.com/offer/<id>.html 页面专用）。
// 面板结构与交互复刻 src/content/goods.ts（小红书商品面板）；数据源不同：
// 1688 商品页把整包 JSON 内联在 <script> 里，且页面 CSP 不可靠，所以这里
// 绝不读 window 对象，一律扫脚本文本（lib/offer1688.ts 的 extractOfferData）。
// 页面是整页加载，不需要 goods.ts 的 SPA 路由 observer；只在 pathname 匹配
// /offer/<id>.html 时创建面板（防误注入，matches 之外的双保险）。
// 下载/上架取字节走后台特权通道：*.alicdn.com 是 1688 图片 CDN，无 Referer
// 要求，DNR 规则不用动（rules.json 仍恰好 2 条）。

import { getRoot, isTestMode } from '../lib/env.ts';
import { fetchBytes, fetchText } from '../lib/remote.ts';
import type { FetchBytesResult } from '../lib/remote.ts';
import { normalizeSpace } from '../lib/text.ts';
import { buildZip, splitZipEntries, MAX_ZIP_BYTES } from '../lib/zip.ts';
import { triggerCoverDownload } from '../lib/cover.ts';
import { compressGoodsImageToLimit } from '../lib/goods-image.ts';
import {
  LISTING_PAYLOAD_KEY, LISTING_STATE_KEY, LISTING_ABORT_KEY, ARK_PICTURE_SPACE_URL
} from '../lib/listing.ts';
import {
  extractOfferData, buildOfferItems, buildOfferListingPayload, buildOfferZipFileName,
  toHighResUrl, dedupeUrls, parseDetailImages, needsCompression, MAX_IMAGE_BYTES
} from '../lib/offer1688.ts';
import type { DownloadItem, OfferExtract } from '../lib/offer1688.ts';

const ROOT = getRoot();

const PANEL_ID = 'xhs-enhanced-offer-panel';
const STYLE_ID = 'xhs-enhanced-offer-style';
const COLLAPSE_ID = 'xhs-enhanced-offer-collapse';
const DOWNLOAD_BUTTON_ID = 'xhs-enhanced-offer-download';
const AUTO_LIST_ID = 'xhs-enhanced-offer-auto-list';
const COUNT_ID = 'xhs-enhanced-offer-count';
const STATUS_ID = 'xhs-enhanced-offer-status';
const COLLAPSED_CLASS = 'xhs-enhanced-offer-collapsed';
const TITLE_TEXT = '1688 铺货助手';
const COUNT_EMPTY = '未采集到商品数据';
const COUNT_NONE = '未发现 1688 商品图片';
// offerId 从路径取（内联 JSON 里的 offerId 不一定有，见 lib/offer1688.ts）。
const OFFER_PATH_RE = /(?:^|\/)offer\/(\d+)\.html?/i;

// 面板控件的模块级引用（buildPanel 赋值、removeOfferPanel 清空）。
let panel: HTMLDivElement | null = null;
let countNode: HTMLParagraphElement | null = null;
let statusNode: HTMLParagraphElement | null = null;
let downloadButton: HTMLButtonElement | null = null;
let autoListButton: HTMLButtonElement | null = null;
let collapseButton: HTMLButtonElement | null = null;
// 收起态跨整页刷新不保留（未持久化，goods.ts 同款取舍）。
let panelCollapsed = false;
let inFlight = false;
let offerExtract: OfferExtract = { title: '', main: [], skuProps: [], skuInfoMap: {}, droppedCount: 0 };
let offerId = '';
// 详情脚本文本（detailUrl → fetchText）：页面加载即采缓存，下载/上架复用。
let detailText = '';
let detailTextFailed = false;
// 测试 seam 的路由覆盖（content/index.ts 的 routeProvider 同款）：仅 isTestMode
// 分支可写，boot/currentPathname 读它替代真实 location。
let testRouteProvider: (() => string) | null = null;
let bootedPathname = '';

function setStatus(message: string): void {
  if (statusNode && statusNode.isConnected) statusNode.textContent = message || '';
}

function setBusy(busy: boolean): void {
  inFlight = busy;
  if (downloadButton) downloadButton.disabled = busy;
  if (downloadButton) downloadButton.textContent = busy ? '下载中…' : '下载铺货资料';
  if (autoListButton) autoListButton.disabled = busy;
}

// Collapse/expand：收起时只留标题行（goods.ts 同款交互）。
function applyCollapsedState(): void {
  if (!panel || !panel.isConnected) return;
  panel.classList.toggle(COLLAPSED_CLASS, panelCollapsed);
  if (collapseButton) {
    collapseButton.textContent = panelCollapsed ? '＋' : '−';
    collapseButton.title = panelCollapsed ? '展开面板' : '收起面板';
    collapseButton.setAttribute('aria-label', panelCollapsed ? '展开面板' : '收起面板');
    collapseButton.setAttribute('aria-expanded', String(!panelCollapsed));
  }
}

function onToggleCollapse(): void {
  panelCollapsed = !panelCollapsed;
  applyCollapsedState();
}

// ---- 数据采集 --------------------------------------------------------------

function isOfferRoute(pathname: unknown): boolean {
  return OFFER_PATH_RE.test(String(pathname || ''));
}

function getOfferIdFromPath(pathname: unknown): string {
  const match = OFFER_PATH_RE.exec(String(pathname || ''));
  return match && match[1] ? match[1] : '';
}

// 路由读取统一入口：测试覆盖优先（content/index.ts getCurrentRoute 同款），
// 否则读真实 location.pathname。isOfferRoute / getOfferIdFromPath / pageUrl
// 的路由输入全部走它。
function currentPathname(): string {
  if (isTestMode() && testRouteProvider) return String(testRouteProvider() || '');
  return ROOT.location ? String(ROOT.location.pathname || '') : '';
}

// 上架 payload 的 pageUrl：测试模式给假路径（currentPathname），生产给真实 href；
// 仅信息性字段，真机语义不变。
function currentPageUrl(): string {
  if (isTestMode()) return currentPathname();
  return ROOT.location ? String(ROOT.location.href || '') : '';
}

// 一键上架的跳转出口：测试模式不真导航（否则会把 harness 页面带走），只把
// 目标记到全局供断言；生产分支照旧 location.assign（goods.ts 同款语义）。
function navigate(url: string): void {
  if (isTestMode()) {
    try { globalThis.__XHSE_LAST_NAVIGATION__ = url; } catch (_) { /* ignore */ }
    return;
  }
  ROOT.location.assign(url);
}

function collectInlineScripts(): string[] {
  const doc = ROOT.document;
  if (!doc || typeof doc.querySelectorAll !== 'function') return [];
  const out: string[] = [];
  for (const node of Array.from(doc.querySelectorAll('script'))) {
    const text = node.textContent || '';
    if (text) out.push(text);
  }
  return out;
}

// skuProps 全部维度的 value[].imageUrl（给计数行与下载清单用；payload 的
// skus 只取第一个带图维度，由 lib/offer1688.ts 决定）。
function skuImageUrlsOf(data: OfferExtract): string[] {
  const out: string[] = [];
  for (const group of Array.isArray(data.skuProps) ? data.skuProps : []) {
    for (const value of (Array.isArray(group && group.value) ? group.value : [])) {
      if (value && typeof value.imageUrl === 'string' && value.imageUrl) out.push(value.imageUrl);
    }
  }
  return out;
}

function normalizedCount(urls: string[]): number {
  return dedupeUrls(urls.map(u => toHighResUrl(u)).filter((u): u is string => u !== null)).length;
}

function updateCountLabel(): void {
  if (!countNode || !countNode.isConnected) return;
  const main = normalizedCount(offerExtract.main);
  const sku = normalizedCount(skuImageUrlsOf(offerExtract));
  const detail = detailText ? parseDetailImages(detailText).length : 0;
  if (!main && !sku && !detail) {
    countNode.textContent = offerExtract.detailUrl || offerExtract.main.length ? COUNT_NONE : COUNT_EMPTY;
    return;
  }
  countNode.textContent = '主图 ' + main + ' · 详情图 ' + detail + ' · 规格 ' + sku;
}

// 页面加载即采：内联脚本 → extractOfferData；详情图计数需要 detailUrl 的
// 脚本文本，异步经后台拉一次并缓存（下载/上架复用；失败留 0，下载时再试）。
function rescan(): void {
  offerExtract = extractOfferData(collectInlineScripts());
  offerId = getOfferIdFromPath(currentPathname());
  detailText = '';
  detailTextFailed = false;
  updateCountLabel();
  if (offerExtract.detailUrl) {
    fetchText(offerExtract.detailUrl, { timeout: 30000 }).then(res => {
      if (res && res.ok && res.text) {
        detailText = res.text;
        detailTextFailed = false;
      } else {
        detailTextFailed = true;
      }
      updateCountLabel();
    }, () => {
      detailTextFailed = true;
      updateCountLabel();
    });
  }
}

// document.title 是「<商品名> - 阿里巴巴」；payload 构造（lib/offer1688.ts 的
// buildOfferListingPayload）会剥尾缀 + 60 字截断，这里只给原始文本，取不到
// 由库内部退 extract.title。
function pageOfferTitle(): string {
  try { return String((ROOT.document && ROOT.document.title) || ''); } catch (_) { return ''; }
}

// zip 文件名也用干净标题：剥「 - 阿里巴巴」站点尾缀（1688-helper 同款规则，
// 与 lib/offer1688.ts buildOfferTitle 一致）；清洗与 60 截断在
// buildOfferZipFileName 内部的 sanitizeFileName 完成。
function offerTitleForNaming(): string {
  return normalizeSpace(pageOfferTitle() || offerExtract.title || '').replace(/ - 阿里巴巴$/, '');
}

// ---- 下载铺货资料 ----------------------------------------------------------

function mapWithConcurrencyLocal<T, R>(items: T[], limit: unknown, worker: (item: T, index: number) => Promise<R> | R): Promise<Array<R | null>> {
  const list = Array.isArray(items) ? items : [];
  const lanes = [];
  const results: (R | null)[] = new Array(list.length);
  let cursor = 0;
  const width = Math.max(1, Math.min(Number(limit) || 1, list.length || 1));
  for (let lane = 0; lane < width; lane += 1) {
    lanes.push((async () => {
      while (cursor < list.length) {
        const index = cursor;
        cursor += 1;
        try {
          results[index] = await worker(list[index], index);
        } catch (_) {
          results[index] = null;
        }
      }
    })());
  }
  return Promise.all(lanes).then(() => results);
}

interface PackedOfferEntry {
  item: DownloadItem;
  name: string;
  bytes: Uint8Array;
  compressed: boolean;
  /** 压缩后仍超 3MiB（或压缩失败保原图），状态行单独报告（C-2 审查 S2） */
  oversize: boolean;
  /** 解码/重编码失败，保留原图 */
  compressFailed: boolean;
}

// 重编码后扩展名可能与 URL 原扩展名不同（webp→PNG 等），条目名跟着换。
function renameEntryExt(name: string, ext: string): string {
  return /\.[A-Za-z]+$/.test(name) ? name.replace(/\.[A-Za-z]+$/, ext) : name + ext;
}

async function packOfferItem(item: DownloadItem, res: FetchBytesResult | null): Promise<PackedOfferEntry | null> {
  const bytes = res && res.ok && res.bytes && res.bytes.length ? res.bytes : null;
  if (!bytes) return null;
  if (needsCompression(bytes.length, item.category)) {
    // 主图/SKU 超 3MiB 才压缩，详情图永不压缩（1688-helper 原语义）。
    const blob = await compressGoodsImageToLimit(bytes, ROOT, MAX_IMAGE_BYTES);
    if (blob) {
      const compressed = new Uint8Array(await blob.arrayBuffer());
      const outExt = blob.type === 'image/png' ? '.PNG' : '.JPG';
      // compressGoodsImageToLimit 压不进上限时返回最小产物（仍超限）——
      // 与 goods.ts packEntry 同款三态：达限 / 缩小但仍超限 / 失败保原图
      //（C-2 审查 S2：不再把「缩小但未达限」报成已压缩成功）。
      if (compressed.length && compressed.length <= MAX_IMAGE_BYTES) {
        return { item, name: renameEntryExt(item.name, outExt), bytes: compressed, compressed: true, oversize: false, compressFailed: false };
      }
      if (compressed.length && compressed.length < bytes.length) {
        return { item, name: renameEntryExt(item.name, outExt), bytes: compressed, compressed: true, oversize: true, compressFailed: false };
      }
    }
    // 解码/重编码失败或产物更大：保留原图并计数（goods.ts 同款）。
    return { item, name: item.name, bytes, compressed: false, oversize: true, compressFailed: true };
  }
  return { item, name: item.name, bytes, compressed: false, oversize: false, compressFailed: false };
}

// 详情脚本文本：优先用页面加载时缓存的；没有再拉一次（加载时失败也重试，
// 网络抖动常见）。失败给 '' 并提示，不中断主图/SKU 下载。
async function ensureDetailText(): Promise<{ text: string; failed: boolean }> {
  if (detailText) return { text: detailText, failed: false };
  if (!offerExtract.detailUrl) return { text: '', failed: false };
  const res = await fetchText(offerExtract.detailUrl, { timeout: 30000 });
  if (res && res.ok && res.text) {
    detailText = res.text;
    detailTextFailed = false;
    updateCountLabel();
    return { text: detailText, failed: false };
  }
  detailTextFailed = true;
  return { text: '', failed: true };
}

async function onDownload(): Promise<void> {
  if (inFlight) return;
  const chromeApi = ROOT.chrome;
  if (!chromeApi || !chromeApi.runtime || typeof chromeApi.runtime.sendMessage !== 'function') {
    setStatus('当前环境不支持下载，请在扩展页面中使用');
    return;
  }
  setBusy(true);
  try {
    const detail = await ensureDetailText();
    if (detail.failed) setStatus('详情图获取失败，继续下载主图/SKU 图…');
    const items = buildOfferItems({
      main: offerExtract.main,
      sku: skuImageUrlsOf(offerExtract),
      detailText: detail.text
    });
    if (!items.length) {
      setBusy(false);
      setStatus(COUNT_NONE);
      return;
    }
    await startOfferPacking(items, detail.failed);
  } catch (_) {
    setBusy(false);
    setStatus('下载失败');
  }
}

async function startOfferPacking(items: DownloadItem[], detailFailed: boolean): Promise<void> {
  const total = items.length;
  let done = 0;
  setStatus('正在下载 0/' + total + '…');
  const packed = await mapWithConcurrencyLocal(items, 3, async item => {
    const res = await fetchBytes(item.url, { timeout: 30000 });
    done += 1;
    setStatus('正在下载 ' + done + '/' + total + '…');
    return packOfferItem(item, res);
  });
  const fetched: PackedOfferEntry[] = [];
  let failed = 0;
  for (const entry of packed) {
    if (entry) fetched.push(entry);
    else failed += 1;
  }
  if (!fetched.length) {
    setBusy(false);
    setStatus('全部 ' + total + ' 张图片下载失败');
    return;
  }
  setStatus('正在打包 ' + fetched.length + ' 个文件…');
  const now = new Date();
  try {
    // 忠实 1688-helper 原行为：zip 里不写 00_商品信息.txt。
    const entries = fetched.map(entry => ({ name: entry.name, bytes: entry.bytes }));
    const totalBytes = entries.reduce((sum, entry) => sum + (entry.bytes ? entry.bytes.length : 0), 0);
    const parts = totalBytes > MAX_ZIP_BYTES ? splitZipEntries(entries, MAX_ZIP_BYTES) : [entries];
    const baseName = buildOfferZipFileName(now, offerTitleForNaming());
    for (let partIndex = 0; partIndex < parts.length; partIndex += 1) {
      const zipBytes = buildZip(parts[partIndex], { now });
      const zipBlob = new Blob([zipBytes], { type: 'application/zip' });
      // 超 200MiB 分卷：_partK 后缀（goods.ts 同款规则；lib 只出基础名）。
      const fileName = parts.length > 1
        ? baseName.replace(/\.zip$/, '_part' + (partIndex + 1) + '.zip')
        : baseName;
      triggerCoverDownload(zipBlob, fileName);
    }
    setBusy(false);
    // goods.ts 同款报表语义：compressed 计所有成功压缩（含缩小但仍超限），
    // oversize 单独一行，避免「已压缩 N 张」掩盖未达限的图。
    const compressedCount = fetched.filter(entry => entry.compressed).length;
    const oversizeCount = fetched.filter(entry => entry.oversize).length;
    const details: string[] = [];
    if (compressedCount > 0) details.push('主图/SKU 已压缩 ' + compressedCount + ' 张');
    if (oversizeCount > 0) details.push('主图/SKU ' + oversizeCount + ' 张仍超过 3MiB');
    if (detailFailed) details.push('详情图获取失败');
    if (offerExtract.droppedCount > 0) details.push('已忽略 ' + offerExtract.droppedCount + ' 个非图片空间链接');
    if (failed) details.push('失败 ' + failed + ' 张');
    setStatus('已下载 ' + fetched.length + ' 张' + (details.length ? '（' + details.join('；') + '）' : ''));
  } catch (_) {
    setBusy(false);
    setStatus('打包下载失败');
  }
}

// ---- 一键上架到千帆（goods.ts onAutoList 尾部同款） ------------------------

function writeListingStorage(chromeApi: typeof chrome, values: Record<string, unknown>): Promise<void> {
  return new Promise<void>(resolve => {
    try { chromeApi.storage.local.set(values, resolve); }
    catch (_) { resolve(); }
  });
}

async function onAutoList(): Promise<void> {
  if (inFlight) return;
  const chromeApi = ROOT.chrome;
  if (!chromeApi || !chromeApi.runtime || !chromeApi.storage) {
    setStatus('当前环境不支持一键上架，请在扩展页面中使用');
    return;
  }
  setBusy(true);
  setStatus('正在采集上架数据…');
  try {
    const detail = await ensureDetailText();
    const payload = buildOfferListingPayload({
      extract: offerExtract,
      detailText: detail.text,
      offerId,
      pageUrl: currentPageUrl(),
      title: pageOfferTitle()
    });
    if (!payload.images.main.length) {
      setBusy(false);
      setStatus('未扫描到主图，无法上架');
      return;
    }
    // 与 goods 一键上架完全同键：千帆端 listing.js 无需知道 payload 来源。
    await writeListingStorage(chromeApi, { [LISTING_PAYLOAD_KEY]: payload });
    setStatus('已采集 ' + payload.images.main.length + ' 主图 / ' + payload.images.detail.length
      + ' 详情图 / ' + payload.skus.length + ' SKU，正在跳转到千帆…');
    await writeListingStorage(chromeApi, {
      [LISTING_STATE_KEY]: { step: 'folder', folderName: '', uploaded: {}, updatedAt: Date.now() },
      [LISTING_ABORT_KEY]: { stop: false }
    });
    // 复用当前标签页跳转，避免后台新开标签造成多标签状态竞争（goods.ts 同款）；
    // 测试模式下 navigate 只记录目标不真跳。
    navigate(ARK_PICTURE_SPACE_URL);
  } catch (_) {
    setStatus('采集上架数据失败');
  } finally {
    setBusy(false);
  }
}

// ---- 面板 -----------------------------------------------------------------

// offer1688.js 是独立 bundle：content.js 的全局 style 在 1688 页面不存在，
// 面板样式必须自带（goods 面板规则子集，前缀换 offer）。
function ensureStyle(): void {
  const doc = ROOT.document;
  if (!doc || doc.getElementById(STYLE_ID)) return;
  const head = doc.head || doc.documentElement;
  if (!head || typeof doc.createElement !== 'function') return;
  try {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      #${PANEL_ID}{position:fixed;right:20px;top:150px;z-index:2147483646;width:252px;padding:14px 14px 12px;border-radius:12px;background:rgba(30,30,30,.93);color:#fff;font:13px/1.5 system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.35);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px)}
      .xhs-enhanced-offer-title{display:flex;align-items:center;justify-content:space-between;gap:8px;font-weight:700;font-size:14px;margin-bottom:8px;cursor:pointer}
      .xhs-enhanced-offer-header-actions{display:flex;align-items:center;gap:6px}
      .xhs-enhanced-offer-collapse{flex:0 0 auto;border:0;border-radius:6px;padding:1px 8px;background:rgba(255,255,255,.14);color:#fff;font:700 14px/1.4 system-ui,sans-serif;cursor:pointer}
      .xhs-enhanced-offer-collapse:hover{background:rgba(255,255,255,.24)}
      .xhs-enhanced-offer-collapse:focus-visible{outline:2px solid #fff;outline-offset:2px}
      #${PANEL_ID}.${COLLAPSED_CLASS}{width:auto;min-width:0;padding:6px 10px}
      .${COLLAPSED_CLASS} .xhs-enhanced-offer-body{display:none}
      .${COLLAPSED_CLASS} .xhs-enhanced-offer-title{margin-bottom:0}
      .xhs-enhanced-offer-row{display:flex;gap:8px;margin-bottom:10px}
      #${DOWNLOAD_BUTTON_ID}{flex:1;border:0;border-radius:8px;padding:8px 10px;font:600 13px/1.4 system-ui,sans-serif;cursor:pointer;white-space:nowrap}
      .xhs-enhanced-offer-primary{background:#ff2442;color:#fff}
      .xhs-enhanced-offer-primary:hover{background:#e61e3c}
      #${DOWNLOAD_BUTTON_ID}:disabled{opacity:.55;cursor:default}
      #${AUTO_LIST_ID}{width:100%;border:1px solid rgba(255,255,255,.28);border-radius:8px;padding:7px 10px;background:rgba(255,255,255,.1);color:#fff;font:600 12px/1.4 system-ui,sans-serif;cursor:pointer}
      #${AUTO_LIST_ID}:hover{background:rgba(255,255,255,.2)}
      #${AUTO_LIST_ID}:disabled{opacity:.55;cursor:default}
      .xhs-enhanced-offer-count{color:#fff;font-weight:700;margin:2px 0 4px}
      .xhs-enhanced-offer-status{min-height:1.4em;color:rgba(255,255,255,.78);margin:0;word-break:break-all}
      #${DOWNLOAD_BUTTON_ID}:focus-visible,#${AUTO_LIST_ID}:focus-visible{outline:2px solid #fff;outline-offset:2px}
    `;
    head.appendChild(style);
  } catch (_) {
    /* never let styling break the panel */
  }
}

function buildPanel(): HTMLDivElement {
  const doc = ROOT.document;
  const element = doc.createElement('div');
  element.id = PANEL_ID;
  element.setAttribute('role', 'complementary');
  element.setAttribute('aria-label', '1688 铺货助手');

  const header = doc.createElement('div');
  header.className = 'xhs-enhanced-offer-title';
  const titleNode = doc.createElement('span');
  titleNode.textContent = TITLE_TEXT;
  header.appendChild(titleNode);

  const headerActions = doc.createElement('div');
  headerActions.className = 'xhs-enhanced-offer-header-actions';
  collapseButton = doc.createElement('button');
  collapseButton.type = 'button';
  collapseButton.id = COLLAPSE_ID;
  collapseButton.className = 'xhs-enhanced-offer-collapse';
  // 图标的 click 不能冒泡到标题行，否则一次点击会折叠两次（goods.ts 同款）。
  collapseButton.addEventListener('click', event => {
    if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
    onToggleCollapse();
  });
  headerActions.appendChild(collapseButton);
  header.appendChild(headerActions);
  header.addEventListener('click', onToggleCollapse);
  element.appendChild(header);

  const body = doc.createElement('div');
  body.className = 'xhs-enhanced-offer-body';
  element.appendChild(body);

  const downloadRow = doc.createElement('div');
  downloadRow.className = 'xhs-enhanced-offer-row';
  downloadButton = doc.createElement('button');
  downloadButton.type = 'button';
  downloadButton.id = DOWNLOAD_BUTTON_ID;
  downloadButton.className = 'xhs-enhanced-offer-primary';
  downloadButton.textContent = '下载铺货资料';
  downloadButton.addEventListener('click', () => { void onDownload(); });
  downloadRow.appendChild(downloadButton);
  body.appendChild(downloadRow);

  const listRow = doc.createElement('div');
  listRow.className = 'xhs-enhanced-offer-row';
  autoListButton = doc.createElement('button');
  autoListButton.type = 'button';
  autoListButton.id = AUTO_LIST_ID;
  autoListButton.className = 'xhs-enhanced-offer-secondary';
  autoListButton.textContent = '一键上架到千帆';
  autoListButton.addEventListener('click', () => { void onAutoList(); });
  listRow.appendChild(autoListButton);
  body.appendChild(listRow);

  countNode = doc.createElement('p');
  countNode.id = COUNT_ID;
  countNode.className = 'xhs-enhanced-offer-count';
  countNode.textContent = COUNT_EMPTY;
  body.appendChild(countNode);

  statusNode = doc.createElement('p');
  statusNode.id = STATUS_ID;
  statusNode.className = 'xhs-enhanced-offer-status';
  statusNode.setAttribute('role', 'status');
  statusNode.setAttribute('aria-live', 'polite');
  body.appendChild(statusNode);

  return element;
}

function ensureOfferPanel(): boolean {
  if (!ROOT.document || !ROOT.document.body) return false;
  if (panel && panel.isConnected) return true;
  removeOfferPanel();
  ensureStyle();
  panel = buildPanel();
  ROOT.document.body.appendChild(panel);
  applyCollapsedState();
  rescan();
  return true;
}

function removeOfferPanel(): void {
  const node = panel && panel.isConnected ? panel : (ROOT.document && ROOT.document.getElementById ? ROOT.document.getElementById(PANEL_ID) : null);
  if (node) node.remove();
  panel = null;
  countNode = null;
  statusNode = null;
  downloadButton = null;
  autoListButton = null;
  collapseButton = null;
  offerExtract = { title: '', main: [], skuProps: [], skuInfoMap: {}, droppedCount: 0 };
  offerId = '';
  detailText = '';
  detailTextFailed = false;
  inFlight = false;
}

function boot(): void {
  const pathname = currentPathname();
  // 防误注入：manifest matches 已限定 detail.1688.com/offer*，这里按路径双保险。
  // 测试 seam 的 setTestRoute 换路由时按新路由销毁/重建面板；生产是整页加载，
  // boot 只在加载时跑一次，removeOfferPanel 都是空操作，行为不变。
  if (!isOfferRoute(pathname)) {
    removeOfferPanel();
    bootedPathname = '';
    return;
  }
  if (pathname !== bootedPathname) {
    removeOfferPanel();
    bootedPathname = pathname;
  }
  ensureOfferPanel();
}

function scheduleBoot(): void {
  const doc = ROOT.document;
  if (!doc) return;
  if (doc.body) {
    boot();
    return;
  }
  // content/index.ts init 的教训：document_start 注入时 body 尚未出现，面板
  // 永远建不出来。manifest 是 document_idle，正常不会走到这里；保留
  // DOMContentLoaded 重试守卫。
  try { doc.addEventListener('DOMContentLoaded', () => boot(), { once: true }); } catch (_) { /* ignore */ }
}

// ---- 测试 seam（harness 专用，复刻 content/index.ts 的 TEST_MODE 分支）-------
// 生产环境 __XHS_ENHANCED_TEST_MODE__ 恒为 undefined，这段不参与生产行为。
// harness 页面跑在 /search_result 而面板没有路由 observer：测试用 setTestRoute
// 覆盖路由读取并手动驱动 boot/rescan，navigate 只记录目标而不真跳。

if (isTestMode()) {
  ROOT.__XHS_OFFER_TEST_API__ = {
    setTestRoute(pathname: string) {
      testRouteProvider = () => String(pathname || '');
      boot();
    },
    clearTestRoute() {
      testRouteProvider = null;
      boot();
    },
    rescan,
    navigate
  };
}

scheduleBoot();
