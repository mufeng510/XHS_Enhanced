// 千帆自动上架驱动脚本（ark.xiaohongshu.com）。
// 由 goods 页「一键上架」启动：读取 chrome.storage 里的 payload 与步骤状态，
// 按 docs/design-auto-list.md 的 7 步流程驱动图片空间与商品发布表单。
// 所有选择器优先用文案 / data-create-field / placeholder 等稳定锚点。

import { getChrome, isTestMode } from '../lib/env';
import type { ContentRoot } from '../lib/env';
import { fetchBytes } from '../lib/remote';
import { shouldCompressListingImage, goodsCompressLimitFor, planDetailImageGroups } from '../lib/goods';
import {
  extForImage, compressGoodsImageToLimit, stitchDetailImages, imageSize,
  createImageBitmapSafe, sourceDimensions, canvasToBlob
} from '../lib/goods-image';
import {
  LISTING_PAYLOAD_KEY, LISTING_STATE_KEY, LISTING_ABORT_KEY, LISTING_CACHE_KEY,
  LISTING_INJECT_FILES_MESSAGE, LISTING_TRUSTED_CLICK_MESSAGE,
  ARK_PICTURE_SPACE_URL, ARK_CREATE_URL, SHIPPING_TEMPLATE, SALE_TIME_LABEL, DEFAULT_INVENTORY,
  FOLDER_NAME_MAX,
  buildFolderName, buildTestFolderName, buildYearFolderName, buildMonthFolderName, shortSpecValue, matchArkSpecType, nextStep, isListingPayload, uploadFileStatus
} from '../lib/listing';
import type { ListingPayload } from '../lib/listing';

const ROOT = getRootSafe();
const PANEL_ID = 'xhs-enhanced-listing-progress';
const ABORT_ID = 'xhs-enhanced-listing-abort';
const CONFIRM_ID = 'xhs-enhanced-listing-confirm';
const MINIMIZE_ID = 'xhs-enhanced-listing-minimize';
const CLOSE_ID = 'xhs-enhanced-listing-close';

const MAIN_PREFIX = 'Z主图_';
const DETAIL_PREFIX = 'D详情图_';
const SKU_PREFIX = 'S规格图_';
// 所有商品共用的第一张详情图：放在图片空间根目录「我的图片」，选图时按文件名直接选中。
const SHARED_DETAIL_NAME = '共用详情图_01.png';

// 步骤状态（storage.local 里的 JSON）：step 为当前执行到的步骤键。
interface ListingState {
  step?: string;
  folderName?: string;
  yearFolderName?: string;
  monthFolderName?: string;
  uploaded?: Record<string, boolean>;
  updatedAt?: number;
}

// payload / state 在 run() 里读取并校验后才进入各步骤函数（STEP_RUNNERS 仅由
// run() 在校验之后调度）；模块加载到 run() 之间恒为 null，类型上按非空使用。
// 图片上传结果的持久缓存：key = 商品 ID（payload.goodsId），第二次上架同一
// 商品时直接复用已上传的文件夹，不重复上传；图片 URL 指纹变化或文件夹被删
// 时自动回退到正常上传。
interface UploadCacheRecord {
  fingerprint: string;
  folderName: string;
  yearFolderName: string;
  monthFolderName: string;
  uploaded: Record<string, boolean>;
  updatedAt?: number;
}

let payload: ListingPayload = null as unknown as ListingPayload;
let state: ListingState = null as unknown as ListingState;
// 测试期临时：每轮新建的文件夹名都带时间戳，避免历史同名文件夹里的旧图混进来。
// 正式使用改回 false 即可恢复「同名才加时间戳」的规则。
const TEST_UNIQUE_FOLDER = true;
let panel: HTMLDivElement | null = null;
let stopped = false;
let running = false;

function getRootSafe(): ContentRoot {
  try { return getChrome() ? globalThis : globalThis; } catch (_) { return globalThis; }
}

function chromeApi(): typeof chrome | null {
  return getChrome();
}

function delay(ms: unknown): Promise<void> {
  return new Promise<void>(resolve => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

// 人类量级节奏：步骤之间留白，避免机器式连点。
function pace(): Promise<void> {
  return delay(350 + Math.floor(Math.random() * 400));
}

function doc(): Document | null {
  return ROOT.document || (typeof document !== 'undefined' ? document : null);
}

function storageLocal(): chrome.storage.LocalStorageArea | null {
  const api = chromeApi();
  return api && api.storage && api.storage.local ? api.storage.local : null;
}

// 步骤进度必须跨 ark 页面刷新保留：storage.session 在扩展重载/页面刷新后
// 偶发丢失，改用 local（每次点「一键上架」都会写入全新状态，不会串单）。
function stateStore(): chrome.storage.LocalStorageArea | null {
  const api = chromeApi();
  return api && api.storage && api.storage.local ? api.storage.local : null;
}

// storage 里读出来的是任意 JSON（与 JSON.parse 边界同类的约定）。
function readStore(store: chrome.storage.LocalStorageArea | null, key: string): Promise<any> {
  return new Promise(resolve => {
    if (!store || typeof store.get !== 'function') return resolve(null);
    try { store.get(key, result => resolve(result && result[key])); }
    catch (_) { resolve(null); }
  });
}

function writeStore(store: chrome.storage.LocalStorageArea | null, key: string, value: unknown): Promise<boolean> {
  return new Promise<boolean>(resolve => {
    if (!store || typeof store.set !== 'function') return resolve(false);
    try { store.set({ [key]: value }, () => resolve(true)); }
    catch (_) { resolve(false); }
  });
}

async function readPayload(): Promise<ListingPayload | null> {
  const raw = await readStore(storageLocal(), LISTING_PAYLOAD_KEY);
  return isListingPayload(raw) ? raw : null;
}

async function readState(): Promise<ListingState> {
  const raw = await readStore(stateStore(), LISTING_STATE_KEY);
  return raw && typeof raw === 'object' ? raw : { step: 'folder' };
}

async function saveState(patch: Partial<ListingState>): Promise<void> {
  // 已点「中止上架」后不再写进度：否则正在跑的步骤会把状态重新写回去，
  // 页面跳转后下一页看到新状态又自动续跑。
  if (stopped) return;
  state = Object.assign({}, state || {}, patch, { updatedAt: Date.now() });
  await writeStore(stateStore(), LISTING_STATE_KEY, state);
}

// 一次上架的有效期；超时后即使状态还在也不能自动续跑，否则从草稿箱打开
// 商品会被误当成上次未完成的流程接管。
const RUN_TTL_MS = 30 * 60 * 1000;

async function clearRunState(): Promise<void> {
  const store = stateStore();
  if (!store || typeof store.remove !== 'function') return;
  try { store.remove([LISTING_STATE_KEY, LISTING_ABORT_KEY]); } catch (_) { /* ignore */ }
}

async function checkAbort(): Promise<boolean> {
  const flag = await readStore(stateStore(), LISTING_ABORT_KEY);
  if (flag && flag.stop) stopped = true;
  return stopped;
}

// 商品有真实 ID 时才做缓存；goodsId 缺失（兜底值 'goods'）时不复用，避免串单。
function cacheableGoodsId(): string {
  const id = String((payload && payload.goodsId) || '');
  return id && id !== 'goods' ? id : '';
}

function uploadFingerprint(): string {
  const main = (payload.images.main || []).map(String);
  const detail = (payload.images.detail || []).map(String);
  const sku = (payload.skus || []).map(item => (item && item.url) || '').filter(Boolean);
  const text = JSON.stringify([main, detail, sku]);
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
  return hash.toString(16) + ':' + main.length + ':' + detail.length + ':' + sku.length;
}

async function readUploadCache(goodsId: string): Promise<UploadCacheRecord | null> {
  const map = await readStore(storageLocal(), LISTING_CACHE_KEY);
  const record = map && typeof map === 'object' ? map[goodsId] : null;
  return record && typeof record === 'object' && record.folderName ? record as UploadCacheRecord : null;
}

async function rememberUpload(): Promise<void> {
  const goodsId = cacheableGoodsId();
  if (!goodsId) return;
  const map = await readStore(storageLocal(), LISTING_CACHE_KEY);
  const next = map && typeof map === 'object' ? Object.assign({}, map) : {} as Record<string, UploadCacheRecord>;
  next[goodsId] = {
    fingerprint: uploadFingerprint(),
    folderName: state.folderName || '',
    yearFolderName: state.yearFolderName || '',
    monthFolderName: state.monthFolderName || '',
    uploaded: Object.assign({}, state.uploaded || {}),
    updatedAt: Date.now()
  };
  await writeStore(storageLocal(), LISTING_CACHE_KEY, next);
}

let confirmResolver: (() => void) | null = null;
let confirmPending = false;

// 需要人工拍板的节点（类目确认）：暂停自动流程，等用户点面板上的确认按钮。
async function waitForUserConfirm(message: string): Promise<void> {
  if (!panel || !panel.isConnected) ensurePanel();
  if (stopped) throw new Error('已中止');
  setStatus(message);
  const btn = panel && panel.querySelector('[data-role="confirm"]') as HTMLElement | null;
  if (btn) btn.style.display = '';
  confirmPending = true;
  try {
    await new Promise<void>((resolve) => { confirmResolver = resolve; });
  } finally {
    confirmResolver = null;
    confirmPending = false;
    if (btn) btn.style.display = 'none';
  }
  if (stopped || await checkAbort()) throw new Error('已中止');
}

function setStatus(text: unknown): void {
  if (!panel || !panel.isConnected) return;
  const node = panel.querySelector('[data-role="status"]');
  if (node) node.textContent = String(text || '');
}

function appendLog(text: unknown): void {
  if (!panel || !panel.isConnected) return;
  const node = panel.querySelector('[data-role="log"]');
  if (!node) return;
  const line = doc()!.createElement('div');
  line.textContent = String(text || '');
  node.appendChild(line);
  while (node.children.length > 8) node.removeChild(node.firstChild!);
  node.scrollTop = node.scrollHeight;
}

function ensurePanel(): void {
  const d = doc();
  if (!d || !d.body) return;
  panel = d.getElementById(PANEL_ID) as HTMLDivElement | null;
  if (panel) return;
  panel = d.createElement('div');
  panel.id = PANEL_ID;
  panel.setAttribute('role', 'status');
  const style = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;width:300px;padding:10px 12px;'
    + 'border-radius:10px;background:rgba(24,24,28,.94);color:#fff;box-shadow:0 4px 18px rgba(0,0,0,.35);'
    + 'font:12px/1.5 system-ui,sans-serif';
  panel.setAttribute('style', style);
  // 标题栏：标题 + 缩小/展开 + 关闭。面板只是覆盖层，不影响上架流程本身。
  const header = d.createElement('div');
  header.setAttribute('style', 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px');
  const title = d.createElement('div');
  title.textContent = '小红书增强 · 自动上架';
  title.setAttribute('style', 'font-weight:700;white-space:nowrap');
  header.appendChild(title);
  const btnStyle = 'border:1px solid rgba(255,255,255,.35);border-radius:6px;background:transparent;color:#fff;'
    + 'padding:0;width:22px;height:22px;line-height:1;cursor:pointer;font-size:13px';
  const controls = d.createElement('span');
  controls.setAttribute('style', 'display:flex;gap:6px;flex:0 0 auto');
  const minBtn = d.createElement('button');
  minBtn.type = 'button';
  minBtn.id = MINIMIZE_ID;
  minBtn.title = '缩小';
  minBtn.setAttribute('aria-label', '缩小');
  minBtn.textContent = '−';
  minBtn.setAttribute('style', btnStyle);
  const closeBtn = d.createElement('button');
  closeBtn.type = 'button';
  closeBtn.id = CLOSE_ID;
  closeBtn.title = '关闭';
  closeBtn.setAttribute('aria-label', '关闭');
  closeBtn.textContent = '×';
  closeBtn.setAttribute('style', btnStyle);
  controls.appendChild(minBtn);
  controls.appendChild(closeBtn);
  header.appendChild(controls);
  panel.appendChild(header);
  const body = d.createElement('div');
  body.setAttribute('data-role', 'body');
  const status = d.createElement('div');
  status.setAttribute('data-role', 'status');
  status.textContent = '准备中…';
  body.appendChild(status);
  const log = d.createElement('div');
  log.setAttribute('data-role', 'log');
  log.setAttribute('style', 'max-height:120px;overflow:auto;margin-top:6px;opacity:.8');
  body.appendChild(log);
  const confirm = d.createElement('button');
  confirm.type = 'button';
  confirm.id = CONFIRM_ID;
  confirm.setAttribute('data-role', 'confirm');
  confirm.textContent = '类目无误，继续下一步';
  confirm.setAttribute('style', 'display:none;margin-top:8px;width:100%;border:0;border-radius:6px;background:#ff2442;color:#fff;padding:6px 10px;cursor:pointer;font-weight:600');
  confirm.addEventListener('click', () => {
    confirmPending = true;
    const resolve = confirmResolver;
    confirmResolver = null;
    if (resolve) resolve();
  });
  body.appendChild(confirm);
  const abort = d.createElement('button');
  abort.type = 'button';
  abort.id = ABORT_ID;
  abort.textContent = '中止上架';
  abort.setAttribute('style', 'margin-top:8px;border:1px solid rgba(255,255,255,.4);border-radius:6px;background:transparent;color:#fff;padding:4px 10px;cursor:pointer');
  abort.addEventListener('click', async () => {
    stopped = true;
    // 保留中止标记，不清除：后续步骤/新页面读到它就不会自动恢复。
    await writeStore(stateStore(), LISTING_ABORT_KEY, { stop: true, at: Date.now() });
    setStatus('已中止，不再自动恢复；如需重跑请清理草稿箱/图片空间后重新点一键上架');
    confirmPending = false;
    const resolve = confirmResolver;
    confirmResolver = null;
    if (resolve) resolve();
  });
  body.appendChild(abort);
  panel.appendChild(body);
  let collapsed = false;
  minBtn.addEventListener('click', () => {
    collapsed = !collapsed;
    body.style.display = collapsed ? 'none' : '';
    minBtn.textContent = collapsed ? '＋' : '−';
    minBtn.title = collapsed ? '展开' : '缩小';
    minBtn.setAttribute('aria-label', collapsed ? '展开' : '缩小');
    panel!.style.width = collapsed ? 'auto' : '300px';
    panel!.style.maxWidth = collapsed ? '60vw' : '';
  });
  closeBtn.addEventListener('click', () => {
    // 等待人工确认类目时不允许关掉面板，否则确认按钮/中止入口都没了。
    if (confirmPending) {
      setStatus('请先点「类目无误，继续下一步」或「中止上架」');
      return;
    }
    // 只移除覆盖层，不中止流程；上架结束后关掉即可恢复操作。
    if (panel) panel.remove();
    panel = null;
  });
  d.body.appendChild(panel);
}

// ---- 通用 DOM 工具 --------------------------------------------------------

function all(selector: string, root?: Element | Document | null | undefined): Element[] {
  const scope = root || doc();
  if (!scope) return [];
  try { return Array.from(scope.querySelectorAll(selector)); } catch (_) { return []; }
}

function textOf(el: Element | null | undefined): string {
  return el ? String(el.textContent || '').replace(/\s+/g, ' ').trim() : '';
}

function findByText(selector: string, text: string, root?: Element | Document | null | undefined, exact = true): Element | null {
  return all(selector, root).find(el => {
    const t = textOf(el);
    return exact ? t === text : t.includes(text);
  }) || null;
}

function clickElement(el: Element | null | undefined): boolean {
  if (!el) return false;
  try {
    if (typeof (el as HTMLElement).click === 'function') { (el as HTMLElement).click(); return true; }
    else el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return true;
  } catch (_) { return false; }
}

// 可信点击前的坐标确认：等滚动落定（位置连续两次测量一致）并且该坐标的命中
// 元素确实是目标本身。虚拟列表（选图抽屉的文件夹树）会在滚动后异步重渲染，
// 只测一次的旧坐标可能点到别的行（真机复现：点 2026-12 却选中了 小鱼挂件）。
async function measureTrustedPoint(el: Element): Promise<{ x: number; y: number } | null> {
  const d = doc();
  let prev = '';
  let lastSig = '';
  let lastHit = '';
  for (let i = 0; i < 12; i += 1) {
    let rect: DOMRect;
    try { rect = el.getBoundingClientRect(); } catch (_) { return null; }
    const sig = [rect.left, rect.top, rect.width, rect.height].map(Math.round).join(',');
    lastSig = sig;
    if (rect.width > 0 && rect.height > 0 && sig === prev) {
      const x = Math.round(rect.left + rect.width / 2);
      const y = Math.round(rect.top + rect.height / 2);
      const hit = d && d.elementFromPoint ? d.elementFromPoint(x, y) : null;
      if (hit && (hit === el || el.contains(hit) || hit.contains(el))) return { x, y };
      lastHit = hit ? (hit.tagName + '.' + String(hit.className || '').slice(0, 40)) : 'null';
    }
    prev = sig;
    await delay(120);
  }
  appendLog('可信点击取点失败：rect=' + lastSig + ' hit=' + (lastHit || '未稳定'));
  return null;
}

// 千帆部分控件只认可信鼠标事件：进入图片文件夹、搜索下拉的 .d-checkbox-main。
// 交后台用 chrome.debugger 的 Input.dispatchMouseEvent 点，失败再退回普通 click。
async function sendTrustedInput(els: Element | Element[] | null | undefined, hover: unknown, scroll = true): Promise<boolean> {
  const list = (Array.isArray(els) ? els.filter(Boolean) : [els].filter(Boolean)) as Element[];
  if (!list.length) return false;
  const points: Array<{ x: number; y: number; hover: boolean }> = [];
  for (const el of list) {
    if (scroll) {
      try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (_) { /* ignore */ }
    }
    const point = await measureTrustedPoint(el);
    if (point) points.push({ x: point.x, y: point.y, hover: Boolean(hover) });
  }
  if (!points.length) return false;
  const api = chromeApi();
  if (!api || !api.runtime || typeof api.runtime.sendMessage !== 'function') return false;
  try {
    const res = await api.runtime.sendMessage({ type: LISTING_TRUSTED_CLICK_MESSAGE, points });
    if (!res || !res.ok) appendLog('可信输入不可用：' + ((res && res.error) || '未知'));
    return Boolean(res && res.ok);
  } catch (error) {
    appendLog('可信输入不可用：' + (error && (error as { message?: unknown }).message ? (error as { message?: unknown }).message : '未知'));
    return false;
  }
}

function trustedClicks(els: Element | Element[] | null | undefined, scroll = true): Promise<boolean> {
  return sendTrustedInput(els, false, scroll);
}

function trustedHover(els: Element | Element[] | null | undefined): Promise<boolean> {
  return sendTrustedInput(els, true);
}

// 仅用于详情图「上传图片」入口：该 span 需要完整鼠标序列，.click() 不生效。
function clickWithMouseEvents(el: Element | null | undefined): boolean {
  if (!el) return false;
  try {
    for (const type of ['mousedown', 'mouseup', 'click']) {
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
    }
    return true;
  } catch (_) { return false; }
}

function clickText(selector: string, text: string, root: Element | Document | null | undefined, exact = true): boolean {
  return clickElement(findByText(selector, text, root, exact));
}

async function clickTextWhenReady(selector: string, text: string, timeout = 60000, root: Element | Document | null = null, exact = true): Promise<Element> {
  const el = await waitFor(() => findByText(selector, text, root, exact), timeout);
  if (!el) throw new Error('找不到控件：' + text);
  clickElement(el);
  return el;
}

function waitFor<T>(check: () => T | null | undefined | false, timeout = 60000, interval = 150): Promise<T | null> {
  const deadline = Date.now() + timeout;
  return new Promise<T | null>(resolve => {
    const tick = () => {
      let value;
      try { value = check(); } catch (_) { value = null; }
      if (value) return resolve(value);
      if (Date.now() >= deadline) return resolve(null);
      setTimeout(tick, interval);
    };
    tick();
  });
}

function isVisible(el: Element | null | undefined): boolean {
  // 抽屉是 position:fixed，offsetParent 恒为 null，不能用它判断可见性。
  try { return el!.getClientRects().length > 0; } catch (_) { return false; }
}

function currentDialog(): Element | null {
  // 图片空间用 [role=dialog]，而商品发布页的选图/规格图匹配是 d-drawer。
  // 优先真 dialog，找不到再用可见 drawer，保证两种页面都能拿到容器。
  return all('[role="dialog"]').find(isVisible)
    || all('.d-drawer').find(isVisible)
    || null;
}

// 选图抽屉内可能还有内层 [role=dialog]（预览层等），不包含文件夹树。
// 统一返回真正包含文件夹树的容器，避免把点击/查找落在错误的容器里。
// 出现多个可见弹层时取最后一个（DOM 顺序最末尾 = 最上层，正在用的那个）。
function pickerRoot(): Element | null {
  const candidates = [
    ...all('[role="dialog"]').filter(isVisible),
    ...all('.d-drawer').filter(isVisible)
  ];
  const withTree = candidates.filter(el => el.querySelector('.d-virtual-tree'));
  return withTree[withTree.length - 1] || candidates[candidates.length - 1] || null;
}

function pickOption(selectEl: Element | null | undefined, label: string): Promise<boolean> {
  if (!selectEl) return Promise.resolve(false);
  return (async () => {
    if (!await trustedClicks([selectEl])) clickElement(selectEl);
    // 可搜索下拉里若残留了之前误填的文案，会把候选过滤成「暂无数据」。
    const filterInput = all('input[type="text"]', selectEl)[0] as HTMLInputElement | undefined;
    if (filterInput && filterInput.value) {
      setInputValue(filterInput, '');
      await delay(250);
      // 清空时 focus/blur 会把下拉关掉，重新可信点击展开。
      if (!await trustedClicks([selectEl])) clickElement(selectEl);
    }
    const option = await waitFor(() => {
      // 页面上可能同时存在多个已展开的下拉；不同下拉用 .d-option 或
      // .custom-option，两者都认，且只取可见且有文案的。
      const opts = all('.d-option, .custom-option').filter(o => isVisible(o) && textOf(o));
      if (label) {
        const exact = opts.find(o => textOf(o) === label);
        if (exact) return exact;
        const partial = opts.find(o => textOf(o).includes(label));
        if (partial) return partial;
      }
      return opts.find(o => !/请选择/.test(textOf(o))) || null;
    }, 30000);
    if (!option) return false;
    // 自定义下拉真正可点的是内部的勾选框，不是 .custom-option 本身。
    const target = option.querySelector('.d-checkbox-main') || option;
    if (!await trustedClicks([target])) clickElement(option);
    return true;
  })();
}

function setInputValue(input: HTMLInputElement | null | undefined, value: unknown): boolean {
  if (!input) return false;
  try {
    // 真机：d-input-number 这类组件必须先 focus，写完再 blur 才会把值提交给
    // Vue 模型（否则 input.value 变了但 aria-valuenow 仍是 0，保存时变回 0）。
    try { input.focus(); } catch (_) { /* ignore */ }
    const setter = Object.getOwnPropertyDescriptor(
      input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
      'value'
    );
    if (setter && setter.set) setter.set.call(input, String(value == null ? '' : value));
    else input.value = String(value == null ? '' : value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    try { input.blur(); } catch (_) { /* ignore */ }
    return true;
  } catch (_) {
    try { input.value = String(value == null ? '' : value); return true; } catch (_) { return false; }
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

// 与下载功能共用同一条管线：高清 PNG 原样保留；超过分区上限（主图/SKU 3MB、
// 详情图 5MB）才重编码（PNG 源优先无损 PNG，其次高质量 JPEG 阶梯）。
async function limitImageBytes(bytes: Uint8Array, section: string): Promise<UploadLimitResult | null> {
  if (!shouldCompressListingImage(section, bytes.length, true)) return null;
  const limit = goodsCompressLimitFor(section);
  const blob = await compressGoodsImageToLimit(bytes, ROOT, limit);
  if (!blob) return null;
  const compressed = new Uint8Array(await blob.arrayBuffer());
  if (!compressed.length || compressed.length > limit) return null;
  if (blob.type === 'image/png') return { bytes: compressed, ext: 'png', type: 'image/png' };
  return { bytes: compressed, ext: 'jpg', type: 'image/jpeg' };
}

// limitImageBytes / normalizeForUpload 的产出：交给上传组件的内存文件形态。
interface UploadLimitResult {
  bytes: Uint8Array;
  ext: string;
  type: string;
}

// 上传条目：fetchFile 抓回的单张图片（name 在 uploadGroup 里统一补上）。
interface UploadItem extends UploadLimitResult {
  name?: string;
  section?: string;
  width?: number;
  height?: number;
}

// webp/gif → PNG 无条件重编码：千帆图片空间只收 jpg/png。XHS CDN 的图可以
// 用 toListingImageUrl 改 format 参数绕开 webp，但 1688 的 alicdn URL 没有
// 该参数可改（用户决策 2026-12-27），所以一律重编码。解码失败（无 canvas/
// 解码不了）保留原样上传——兜底行为不变：宁可原样被拒收也不静默丢图。
// 动画 GIF 只取第一帧。
async function reencodeAsPng(bytes: Uint8Array): Promise<UploadLimitResult | null> {
  const source = await createImageBitmapSafe(bytes, ROOT);
  if (!source) return null;
  try {
    const size = sourceDimensions(source);
    if (!size.width || !size.height) return null;
    let canvas: HTMLCanvasElement | OffscreenCanvas;
    try {
      if (typeof OffscreenCanvas === 'function') canvas = new OffscreenCanvas(size.width, size.height);
      else if (ROOT.document) {
        canvas = ROOT.document.createElement('canvas');
        canvas.width = size.width;
        canvas.height = size.height;
      } else return null;
    } catch (_) { return null; }
    const ctx = (canvas as HTMLCanvasElement).getContext('2d');
    if (!ctx) return null;
    try { ctx.drawImage(source, 0, 0); } catch (_) { return null; }
    const blob = await canvasToBlob(canvas, 'image/png', undefined);
    if (!blob) return null;
    const out = new Uint8Array(await blob.arrayBuffer());
    return out.length ? { bytes: out, ext: 'png', type: 'image/png' } : null;
  } catch (_) {
    return null;
  } finally {
    try { if (source.close) source.close(); } catch (_) { /* ignore */ }
  }
}

async function normalizeForUpload(bytes: Uint8Array, contentType: unknown, url: string, section: string): Promise<UploadLimitResult | null> {
  const limited = await limitImageBytes(bytes, section);
  if (limited) return limited;
  const ext = extForImage(bytes, contentType, url, 'png', ROOT);
  // webp/gif 低于分区上限也要转成 PNG（见 reencodeAsPng 注释）；
  // 重编码失败时走下面的原样透传兜底。
  if (ext === 'webp' || ext === 'gif') {
    const png = await reencodeAsPng(bytes);
    if (png) {
      // C-2 审查修复：webp→无损 PNG 常膨胀数倍，重编码产物必须复查分区
      // 体积上限（主图/SKU 3MB、详情图 5MB）——超限 PNG 直接上传会被图片
      // 空间拒收，且重试同样超限导致整个上架中止。超限走同一条压缩管线；
      // 压不进上限时退回重编码 PNG（格式正确，至少保住无损画质；与
      // limitImageBytes 对非 webp 超限图的透传兜底语义一致）。
      const relimited = await limitImageBytes(png.bytes, section);
      return relimited || png;
    }
  }
  const type = ext === 'png' ? 'image/png' : ext === 'jpg' ? 'image/jpeg'
    : ext === 'webp' ? 'image/webp' : 'image/jpeg';
  return { bytes, ext, type };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk) as unknown as number[]);
  }
  return btoa(binary);
}

// 文件必须在页面世界创建：isolated world 造的 File 赋给页面的 input.files 后
// 上传组件静默失败；ark 的 CSP 又禁止内联 script。交给后台用
// chrome.scripting.executeScript(world:'MAIN') 注入。
async function setFilesInPageWorld(items: unknown[]): Promise<boolean> {
  const api = chromeApi();
  if (!api || !api.runtime || typeof api.runtime.sendMessage !== 'function') return false;
  try {
    const res = await api.runtime.sendMessage({ type: LISTING_INJECT_FILES_MESSAGE, items });
    return Boolean(res && res.ok);
  } catch (_) { return false; }
}

async function fetchFile(url: string, section: string): Promise<UploadItem | null> {
  const res = await fetchBytes(url, { timeout: 30000 });
  if (!res || !res.ok || !res.bytes || !res.bytes.length) return null;
  const normalized = await normalizeForUpload(res.bytes, res.contentType, url, section);
  if (!normalized) return null;
  const size = await imageSize(normalized.bytes, ROOT);
  return {
    bytes: normalized.bytes, ext: normalized.ext, type: normalized.type,
    section, width: size.width || 0, height: size.height || 0
  };
}

// 一次塞太多文件该上传组件会静默失败；分批 4 张，每批确认成功后再「继续添加图片」。
const UPLOAD_BATCH_SIZE = 4;
// 偶发单个文件上传失败（行内提示「获取上传文件[...]信息失败」）。失败的文件
// 重新塞回上传组件再试，最多 3 轮；仍失败就中止，避免后面按序号选图时错位。
const UPLOAD_MAX_ATTEMPTS = 3;

// 上传列表里每行是「文件名 + 大小 + 状态」，外层容器还会包住多行和汇总文案。
// 先只收集足够短、带状态词的文本；判断某个文件时再排除同时含多个文件名的父容器。
function uploadRowTexts(dialog: Element | null | undefined): string[] {
  const rows: string[] = [];
  for (const el of all('*', dialog)) {
    const text = textOf(el);
    if (!text || text.length > 400) continue;
    if (!/上传成功|失败/.test(text)) continue;
    rows.push(text);
  }
  return rows;
}

// 同一个文件重试后会同时存在旧的「失败」行和新的「成功」行：有成功即成功。
async function waitForUploadOutcome(batch: UploadItem[], label: string): Promise<{ failed: UploadItem[] }> {
  const names = batch.map(item => item.name);
  const outcome = await waitFor((): { failed: UploadItem[] } | null => {
    const dialog = currentDialog();
    if (!dialog) return null;
    const rows = uploadRowTexts(dialog);
    const statuses = names.map(name => uploadFileStatus(rows, name, names));
    if (statuses.some(status => !status)) return null;
    return { failed: batch.filter((item, index) => statuses[index] === 'failed') };
  }, 180000, 300);
  if (!outcome) throw new Error(label + ' 上传未完成（' + names.length + ' 张）');
  return outcome;
}

async function injectFiles(batch: UploadItem[]): Promise<void> {
  const items = batch.map(item => ({
    b64: bytesToBase64(item.bytes), name: item.name, type: item.type
  }));
  if (!await setFilesInPageWorld(items)) throw new Error('无法注入文件');
}

// 打开上传窗口；重开前先点回目标文件夹，避免上传落到根目录。
async function openUploadDialog(folderName: string): Promise<void> {
  if (folderName) await enterSpaceFolder(folderPath(folderName));
  await clickTextWhenReady('button', '上传本地图片', 60000);
  const dialog = await waitFor(() => currentDialog(), 30000);
  if (!dialog) throw new Error('上传窗口未出现');
}
// 上一批结束后继续往同一个窗口塞文件；窗口若被「上传完成自动关闭」关掉就重开。
async function continueUploadDialog(folderName: string): Promise<void> {
  const dialog = currentDialog();
  if (!dialog) return openUploadDialog(folderName);
  const more = await waitFor(() => findByText('button', '继续添加图片', dialog), 30000);
  if (!more) throw new Error('上传窗口没有「继续添加图片」');
  clickElement(more);
  await delay(600);
}

// 失败重试用全新的上传窗口：旧的失败行会留在列表里，干扰「这一张到底成没成」
// 的判断。关掉再点回文件夹、重新打开即可。
async function reopenUploadDialog(folderName: string): Promise<void> {
  closeUploadDialog();
  await delay(800);
  await openUploadDialog(folderName);
}

async function uploadFilesToSite(files: UploadItem[], label: string, folderName: string): Promise<number> {
  let offset = 0;
  let first = true;
  while (offset < files.length) {
    const batch = files.slice(offset, offset + UPLOAD_BATCH_SIZE);
    offset += batch.length;
    if (!first) await continueUploadDialog(folderName);
    first = false;
    let pending = batch;
    for (let attempt = 1; attempt <= UPLOAD_MAX_ATTEMPTS && pending.length; attempt += 1) {
      if (attempt > 1) {
        await reopenUploadDialog(folderName);
        appendLog(label + ' 第 ' + attempt + ' 次重试 ' + pending.length + ' 张：'
          + pending.map(file => file.name).join('、'));
        await delay(1000);
      }
      await injectFiles(pending);
      const outcome = await waitForUploadOutcome(pending, label);
      pending = outcome.failed;
    }
    if (pending.length) {
      throw new Error(label + ' 上传失败：' + pending.map(file => file.name).join('、'));
    }
  }
  return files.length;
}

function closeUploadDialog(): void {
  const dialog = currentDialog();
  if (dialog) clickText('button', '关闭', dialog);
}

// ---- 图片空间：建文件夹 + 上传 -------------------------------------------

// 侧栏 li 与列表表格都可能包含文件夹名；两处都看，避免漏判导致重名报错。
function folderNames(): string[] {
  const names = new Set<string>();
  for (const li of all('li')) {
    const text = ownText(li);
    if (text) names.add(text);
  }
  for (const row of all('table tr')) {
    for (const cell of all('td, th', row)) {
      const text = textOf(cell);
      // 只收看起来像名字的短文本，避免把「移动到/删除」等操作文字算进去。
      if (text && text.length <= 40 && !/移动到|删除|复制链接|更多操作/.test(text)) names.add(text);
    }
  }
  return Array.from(names);
}

// 树形文件夹列表里父节点的 textContent 会包含子文件夹名，只看自身文本。
function ownText(el: Element | null | undefined): string {
  if (!el) return '';
  try {
    const clone = el.cloneNode(true) as Element;
    for (const child of clone.querySelectorAll('ul, li')) child.remove();
    return textOf(clone);
  } catch (_) {
    return textOf(el);
  }
}

// 虚拟列表里未使用的回收行会被停在 -9999px：没有真实坐标，不算渲染出来的行。
function isRendered(el: Element | null | undefined): boolean {
  if (!isVisible(el)) return false;
  try {
    const rect = el!.getBoundingClientRect();
    const viewport = (ROOT && ROOT.innerHeight) || 800;
    return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < viewport;
  } catch (_) {
    return false;
  }
}

// 按名字找文件夹节点：图片空间侧栏是 li；选图抽屉是虚拟树节点，有子文件夹
// 的父节点不带 -leaf，标题在 .d-virtual-tree-node-title。优先真正渲染的行，
// 避免拿到隐藏树/停在 -9999px 的回收行里的同名节点。
function folderNode(name: string, root?: Element | Document | null): Element | null {
  const scope = root || doc();
  const hit = (el: Element) => textOf(el) === name || ownText(el) === name;
  const matches = [
    ...all('.d-virtual-tree-node-title', scope),
    ...all('.d-virtual-tree-node-leaf', scope),
    ...all('li', scope)
  ].filter(hit);
  const rendered = matches.find(isRendered);
  if (rendered) return rendered;
  // 窗口下方但真实存在的行（图片空间侧栏可能很长）仍可用；回收行不可点。
  return matches.find(el => {
    try {
      const rect = el.getBoundingClientRect();
      if (rect.top < -500 || rect.bottom < 0) return false;
      const view = el.closest && el.closest('.vue-recycle-scroller__item-view');
      if (view && /-9999/.test(String(getComputedStyle(view).transform || ''))) return false;
      return true;
    } catch (_) {
      return false;
    }
  }) || null;
}

// 当前文件夹树里真正选中的节点文本（可能同时存在隐藏树，只看渲染出来的）。
function selectedFolderTexts(dialog: Element | null | undefined): string[] {
  const d = pickerRoot() || dialog;
  if (!d) return [];
  return all('.d-virtual-tree-node-selected', d).filter(isRendered).map(textOf);
}

// 目标文件夹路径：YYYY/MM/商品名（用户 2026-12-30 定的归档结构）。
// 旧状态存的是单层 YYYY-MM，拆成年/月两层继续用；更早的没有月份时退回单层。
export function buildFolderPath(folderName: string, st: Partial<ListingState> | null | undefined): string[] {
  const year = st && st.yearFolderName;
  const month = st && st.monthFolderName;
  if (month && /^\d{4}-\d{2}$/.test(month)) return [month.slice(0, 4), month.slice(5, 7), folderName];
  if (year && month) return [year, month, folderName];
  if (month) return [month, folderName];
  return [folderName];
}

function folderPath(folderName: string): string[] {
  return buildFolderPath(folderName, state);
}

// 逐层点进图片空间侧栏的文件夹（点击即进入该目录）。
async function enterSpaceFolder(names: string[]): Promise<void> {
  for (const name of names) {
    const folder = await waitFor(() => folderNode(name), 60000);
    if (!folder) throw new Error('找不到文件夹：' + name);
    clickElement(folder);
    await pace();
  }
}

function hasDuplicateFolderError(): boolean {
  const dialog = currentDialog();
  const text = dialog ? textOf(dialog) : '';
  return /已存在|重复|同名|创建失败/.test(text);
}

// 确保当前目录下存在指定文件夹并进入：已存在就直接选中，不存在才新建。
// 归档层级（YYYY → MM → 商品文件夹）逐层调用。
async function ensureSpaceFolder(name: string): Promise<void> {
  const existing = await waitFor(() => folderNode(name), 30000);
  if (existing) {
    clickElement(existing);
    await pace();
    return;
  }
  await clickTextWhenReady('button', '新建文件夹');
  const input = await waitFor(() => all('input[placeholder="请输入文件夹名"]')[0] as HTMLInputElement | undefined, 30000);
  if (!input) throw new Error('新建文件夹弹窗未出现');
  setInputValue(input, name);
  await pace();
  const dialog = currentDialog();
  if (!clickText('button', '确定', dialog)) throw new Error('无法确认新建文件夹');
  await delay(1200);
  const folder = await waitFor(() => folderNode(name), 30000);
  if (!folder) throw new Error('无法创建文件夹：' + name);
  clickElement(folder);
  await pace();
}

// 第二次上架同一商品：图片已经在图片空间里就不重复上传。
// 命中条件：同商品 ID + 图片 URL 指纹一致 + 上次的 YYYY/MM/文件夹仍存在。
// 返回下一步：'create'（全部图片都在）或 'upload'（只上传剩余分组）；未命中返回 null。
async function tryReuseUpload(): Promise<string | null> {
  const goodsId = cacheableGoodsId();
  if (!goodsId) return null;
  const record = await readUploadCache(goodsId);
  if (!record) return null;
  if (record.fingerprint !== uploadFingerprint()) {
    appendLog('图片条目与上次不同，重新上传');
    return null;
  }
  let yearName = record.yearFolderName || '';
  let monthName = record.monthFolderName || '';
  if (/^\d{4}-\d{2}$/.test(monthName)) {
    yearName = monthName.slice(0, 4);
    monthName = monthName.slice(5, 7);
  }
  if (!monthName) return null;
  appendLog('发现该商品上次已上传的图片，检查文件夹是否还在…');
  const yearNode = await waitFor(() => folderNode(yearName), 8000);
  if (!yearNode) {
    appendLog('上次的文件夹已不存在，重新上传');
    return null;
  }
  clickElement(yearNode);
  await pace();
  const monthNode = await waitFor(() => folderNode(monthName), 5000);
  if (!monthNode) {
    appendLog('上次的文件夹已不存在，重新上传');
    return null;
  }
  clickElement(monthNode);
  await pace();
  const folder = await waitFor(() => folderNode(record.folderName), 5000);
  if (!folder) {
    appendLog('上次的文件夹已不存在，重新上传');
    return null;
  }
  clickElement(folder);
  await pace();
  const uploaded = record.uploaded && typeof record.uploaded === 'object' ? Object.assign({}, record.uploaded) : {};
  await saveState({
    folderName: record.folderName,
    yearFolderName: yearName,
    monthFolderName: monthName,
    uploaded
  });
  const skuNeeded = (payload.skus || []).some(item => item && item.url);
  const complete = !!uploaded.main && !!uploaded.detail && (!skuNeeded || !!uploaded.sku);
  if (complete) {
    appendLog('复用上次已上传的图片：' + yearName + '/' + monthName + '/' + record.folderName);
    setStatus('复用上次已上传的图片，跳过上传');
    await saveState({ step: 'create' });
    await pace();
    ROOT.location.assign(ARK_CREATE_URL);
    return 'create';
  }
  appendLog('复用上次的文件夹，只补传剩余分组');
  await saveState({ step: 'upload' });
  return 'upload';
}

async function stepFolder(): Promise<string> {
  setStatus('正在创建图片文件夹…');
  paddle();
  const reused = await tryReuseUpload();
  if (reused) return reused;
  // payload.title 已经按「·」截断过，这里不能再截一次。
  const baseTitle = payload.title;
  // 归档结构：根目录/YYYY/MM/商品文件夹（用户 2026-12-30 定的层级）。
  let yearName = (state && state.yearFolderName) || buildYearFolderName(new Date());
  let monthName = (state && state.monthFolderName) || buildMonthFolderName(new Date());
  // 旧状态存的是单层 YYYY-MM：拆成年/月两层续用。
  if (/^\d{4}-\d{2}$/.test(monthName)) {
    yearName = monthName.slice(0, 4);
    monthName = monthName.slice(5, 7);
  }
  await ensureSpaceFolder(yearName);
  await ensureSpaceFolder(monthName);
  let folderName = TEST_UNIQUE_FOLDER
    ? buildTestFolderName(baseTitle, new Date())
    : buildFolderName(baseTitle, folderNames().includes(baseTitle), new Date());
  let created: boolean | null = false;
  for (let attempt = 0; attempt < 2 && !created; attempt += 1) {
    await clickTextWhenReady('button', '新建文件夹');
    const input = await waitFor(() => all('input[placeholder="请输入文件夹名"]')[0] as HTMLInputElement | undefined, 30000);
    if (!input) throw new Error('新建文件夹弹窗未出现');
    setInputValue(input, folderName);
    await pace();
    const dialog = currentDialog();
    if (!clickText('button', '确定', dialog)) throw new Error('无法确认新建文件夹');
    await delay(1200);
    if (hasDuplicateFolderError()) {
      // 同名报错：追加时间戳重试一次，并清掉旧的错误提示影响。
      appendLog('文件夹重名，改用带时间戳的名称重试');
      folderName = buildFolderName(baseTitle, true, new Date());
      const cancel = currentDialog();
      if (cancel) clickText('button', '取消', cancel);
      await delay(400);
      continue;
    }
    created = await waitFor(() => folderNames().includes(folderName), 30000, 200);
  }
  if (!created) throw new Error('无法创建文件夹（可能重名）');
  await saveState({ step: 'upload', folderName, monthFolderName: monthName, yearFolderName: yearName, uploaded: {} });
  await rememberUpload();
  appendLog('文件夹：' + yearName + '/' + monthName + '/' + folderName);
  return 'upload';
}

async function uploadGroup(folderName: string, urls: unknown[], prefix: string, label: string): Promise<number> {
  if (!urls || !urls.length) return 0;
  setStatus('正在上传' + label + '…');
  const section = prefix === SKU_PREFIX ? 'sku' : prefix === DETAIL_PREFIX ? 'detail' : 'main';
  await enterSpaceFolder(folderPath(folderName));
  await clickTextWhenReady('button', '上传本地图片');
  const fetched: UploadItem[] = [];
  for (let i = 0; i < urls.length; i += 1) {
    const file = await fetchFile(urls[i] as string, section);
    if (file) fetched.push(file);
    if ((i + 1) % 5 === 0) await pace();
  }
  if (!fetched.length) {
    closeUploadDialog();
    throw new Error(label + ' 图片全部下载失败');
  }
  // 详情图与下载流程一致：W×1500 + W×短图 先拼成一张无损 PNG。
  let files = fetched;
  if (section === 'detail') {
    files = [];
    let stitched = 0;
    for (const group of planDetailImageGroups(fetched)) {
      if (group.length === 1) {
        files.push(fetched[group[0]]);
        continue;
      }
      const merged = await stitchDetailImages(group.map(index => fetched[index]), ROOT);
      if (merged) {
        // 拼接产物是无损 PNG，往往很大；同样受详情图 5MB 上限约束。
        const limited = await limitImageBytes(merged.bytes, 'detail');
        files.push(limited
          ? { bytes: limited.bytes, ext: limited.ext, type: limited.type, width: merged.width, height: merged.height }
          : { bytes: merged.bytes, ext: 'png', type: 'image/png', width: merged.width, height: merged.height });
        stitched += 1;
      } else {
        for (const index of group) files.push(fetched[index]);
      }
    }
    appendLog('详情图拼接 ' + stitched + ' 组');
  }
  files = files.map((file, index) => Object.assign({}, file, {
    name: prefix + pad2(index + 1) + '.' + file.ext
  }));
  appendLog(label + ' 待上传 ' + files.length + ' 张，首张 ' + files[0].name + ' ' + files[0].bytes.length + 'B');
  await uploadFilesToSite(files, label, folderName);
  await pace();
  closeUploadDialog();
  appendLog(label + ' 上传 ' + files.length + ' 张');
  return files.length;
}

async function stepUpload(): Promise<string> {
  const folderName = state.folderName || buildFolderName(payload.title, false, new Date());
  // ark 页面长时间上传后可能自行刷新；按组记录进度，刷新后从下一组继续。
  // 注意每完成一组都要把最新快照写回，否则后面的组会把前面的标志覆盖掉。
  let uploaded: Record<string, boolean> = state.uploaded && typeof state.uploaded === 'object' ? Object.assign({}, state.uploaded) : {};
  setStatus('正在把图片存入文件夹…');
  if (!uploaded.main) {
    await uploadGroup(folderName, payload.images.main, MAIN_PREFIX, '主图');
    uploaded = Object.assign({}, uploaded, { main: true });
    await saveState({ uploaded });
    await rememberUpload();
  }
  if (!uploaded.detail) {
    await uploadGroup(folderName, payload.images.detail, DETAIL_PREFIX, '详情图');
    uploaded = Object.assign({}, uploaded, { detail: true });
    await saveState({ uploaded });
    await rememberUpload();
  }
  const skuUrls = (payload.skus || []).map(s => s.url).filter(Boolean);
  if (skuUrls.length && !uploaded.sku) {
    await uploadGroup(folderName, skuUrls, SKU_PREFIX, 'SKU 图');
    uploaded = Object.assign({}, uploaded, { sku: true });
    await saveState({ uploaded });
    await rememberUpload();
  }
  await saveState({ step: 'create' });
  await rememberUpload();
  setStatus('图片已存入文件夹，正在打开商品发布页…');
  await pace();
  ROOT.location.assign(ARK_CREATE_URL);
  return 'create';
}

// ---- 商品发布：选图 / 表单 ------------------------------------------------

function openImagePicker(triggerText: string, root?: Element | Document | null): Promise<Element> {
  return clickTextWhenReady('span', triggerText, 60000, root, true);
}

// 虚拟树只渲染可视窗口内的行；目标在窗口外时逐屏滚动再找。
async function scrollTreeToNode(name: string, scope: Element | null, anchor: Element | null): Promise<Element | null> {
  const scroller = (anchor && anchor.closest && anchor.closest('.vue-recycle-scroller'))
    || (scope && scope.querySelector ? scope.querySelector('.vue-recycle-scroller') : null);
  if (!scroller) return null;
  scroller.scrollTop = 0;
  scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
  await delay(300);
  for (let guard = 0; guard < 40; guard += 1) {
    const hit = folderNode(name, scope);
    if (hit) return hit;
    const before = scroller.scrollTop;
    scroller.scrollTop = Math.min(before + Math.max(60, scroller.clientHeight - 40), scroller.scrollHeight);
    scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
    await delay(350);
    if (scroller.scrollTop === before) break;
  }
  return folderNode(name, scope);
}

async function selectFolderInPicker(folderName: string): Promise<Element> {
  const dialog = await waitFor(() => pickerRoot(), 60000);
  if (!dialog) throw new Error('图片选择抽屉未出现');
  const visibleLayers = all('.d-drawer, [role="dialog"]').filter(isVisible).length;
  if (visibleLayers > 1) appendLog('检测到多个可见弹层（' + visibleLayers + '），按含文件夹树的首个处理');
  // 根节点可能被折叠（上一次点它的标题会把整棵树折叠），此时子文件夹只是
  // -9999 的回收行，既找不到也滚不到：先展开根节点（点箭头，不点标题）。
  const rootTitle = folderNode('我的图片', dialog);
  const rootNode = rootTitle && rootTitle.closest ? rootTitle.closest('.d-virtual-tree-node') : null;
  const rootSwitcher = rootNode ? rootNode.querySelector('.d-tree-switcher-close') : null;
  if (rootSwitcher) {
    if (!await trustedClicks([rootSwitcher])) clickElement(rootSwitcher);
    await delay(800);
  }
  // 逐层进入：YYYY → MM → 商品文件夹。
  let anchor: Element | null = null;
  const path = folderPath(folderName);
  for (let index = 0; index < path.length; index += 1) {
    const name = path[index];
    let folder = await waitFor(() => folderNode(name, dialog), 8000, 250);
    if (!folder) folder = await scrollTreeToNode(name, dialog, anchor);
    if (!folder) throw new Error('图片抽屉里找不到文件夹：' + name);
    const inFolder = () => selectedFolderTexts(dialog).some(text => {
      // 按路径段精确匹配：月份文件夹名很短（如 12），商品名里的时间戳
      // （…-1230113601）会包含它的子串，includes 会误判「已进入」。
      const parts = String(text || '').split('/').map(part => part.trim());
      return parts[parts.length - 1] === name || parts.includes(name);
    });
    // 标题点击会切换展开状态：已选中时不要再点，否则会把展开的树折叠回去。
    if (!inFolder()) {
      // 虚拟列表会异步重渲染/回收节点，点击坐标可能打在别的行上（真机复现：
      // 点 2026-12 却选中了 小鱼挂件）。每轮重新按名字取节点（必要时重新滚动），
      // 点击后校验选中态，没进就再点。
      for (let attempt = 0; attempt < 4 && !inFolder(); attempt += 1) {
        const current = folderNode(name, dialog) || await scrollTreeToNode(name, dialog, anchor);
        if (!current) {
          appendLog('未找到文件夹节点：' + name + '（第 ' + (attempt + 1) + ' 次）');
          continue;
        }
        let rectText = '';
        try {
          const r = current.getBoundingClientRect();
          rectText = [r.left, r.top, r.width, r.height].map(Math.round).join(',');
        } catch (_) { /* ignore */ }
        const clicked = await trustedClicks([current]);
        appendLog('进入文件夹 ' + name + '（第 ' + (attempt + 1) + ' 次）：rect=' + rectText
          + ' 可信点击=' + (clicked ? 'ok' : 'fail') + ' 已选=' + (selectedFolderTexts(dialog).join('|') || '无'));
        if (!clicked) clickElement(current);
        if (await waitFor(inFolder, 3000, 200)) break;
        const title = current.querySelector('.d-virtual-tree-node-title') || current;
        if (title !== current) {
          if (!await trustedClicks([title])) clickElement(title);
          if (await waitFor(inFolder, 3000, 200)) break;
        }
      }
      if (!inFolder()) throw new Error('未能进入图片文件夹：' + name);
    }
    anchor = folderNode(name, dialog) || folder;
    if (index < path.length - 1) {
      // 虚拟列表折叠时子节点只是 -9999 的回收行：点展开箭头（不要点标题）。
      const node = anchor.closest ? anchor.closest('.d-virtual-tree-node') : null;
      const switcher = node ? node.querySelector('.d-tree-switcher-close') : null;
      if (switcher) {
        if (!await trustedClicks([switcher])) clickElement(switcher);
        await delay(800);
      }
    }
    await pace();
  }
  return dialog;
}

async function selectImagesByPrefix(prefix: string, count: number, dialog: Element | null): Promise<number> {
  // 进入文件夹后抽屉 DOM 会被重渲染，传进来的 dialog 节点可能已失效，
  // 且新文件夹里的图片卡片是异步加载的；等卡片真正出现再选，否则会
  // 以 0 张确认，规格图匹配抽屉就不会弹出。
  const cards = await waitFor(() => {
    const d = pickerRoot() || dialog;
    const found = all('.material-image-card', d).filter(card => {
      const img = card.querySelector('img.card-image');
      return img && String(img.getAttribute('alt') || '').startsWith(prefix);
    });
    return found.length ? found : null;
  }, 30000, 200) || [];
  // 可选中的单位是整张卡片 .material-image-card，不是内部 img；点 img 无效。
  // 反复上架会在图片空间留下重名文件（多个 _01/_02…）。按序号去重，
  // 每个序号只取第一个（抽屉默认按上传时间降序，即最新那张），否则会
  // 选中三张 _01，导致不同规格拿到同一张图。
  const byOrdinal = new Map<string, Element>();
  for (const card of cards) {
    const alt = String(card.querySelector('img.card-image')!.getAttribute('alt') || '');
    const match = alt.match(/_(\d+)\./);
    const ordinal = match ? match[1] : null;
    if (ordinal && !byOrdinal.has(ordinal)) byOrdinal.set(ordinal, card);
  }
  const chosenAlts = Array.from(byOrdinal.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(0, Math.max(0, count))
    .map(entry => String(entry[1].querySelector('img.card-image')!.getAttribute('alt') || ''));
  // 每点一张都重新按 alt 取卡片并算坐标：批量一次传入时，选中会改变网格布局，
  // 后面的坐标就偏了，实测 17 张只选中 7 张。
  for (const alt of chosenAlts) {
    const card = await waitFor(() => {
      const d = pickerRoot() || dialog;
      return all('.material-image-card', d).find(c => c.querySelector('img.card-image')?.getAttribute('alt') === alt) || null;
    }, 8000, 150);
    if (!card) continue;
    if (!await trustedClicks([card])) clickElement(card);
    await delay(150);
  }
  return chosenAlts.length;
}

async function confirmPicker(dialog: Element | null): Promise<void> {
  const confirm = await waitFor(() => {
    const d = pickerRoot() || dialog;
    return findByText('button', '确认', d);
  }, 30000);
  if (!confirm) throw new Error('图片抽屉无确认按钮');
  clickElement(confirm);
  // 等抽屉真正关闭再继续：下一步（规格图匹配/再次开选图抽屉）紧接着执行，
  // 关闭动画没结束的话 pickerRoot() 可能拿到正在消失的旧抽屉。
  await waitFor(() => (pickerRoot() ? null : true), 5000, 150);
}

async function stepCreate(): Promise<string> {
  setStatus('正在上传商品主图…');
  await openImagePicker('上传图片');
  const dialog = await selectFolderInPicker(state.folderName!);
  const selected = await selectImagesByPrefix(MAIN_PREFIX, payload.images.main.length, dialog);
  if (!selected) throw new Error('没有选中任何主图');
  await confirmPicker(dialog);
  await pace();
  const titleInput = await waitFor(() => all('input[placeholder^="系统已自动在商品标题前拼接"]')[0] as HTMLInputElement | undefined, 60000);
  if (!titleInput) throw new Error('找不到商品标题输入框');
  // 真机：必须先 focus → 触发 input/change → 再 blur，类目才会自动识别；
  // 直接对未聚焦的 input 调 blur() 不派发事件。页面偶发漏掉首次事件，
  // 所以每隔 25s 重放一次触发序列，最多 5 轮，以稳定优先。
  let classified: boolean | null = false;
  for (let attempt = 0; attempt < 5 && !classified; attempt += 1) {
    if (attempt) appendLog('重新触发明细类目识别（' + attempt + '）');
    try { titleInput.focus(); } catch (_) { /* ignore */ }
    await delay(200);
    setInputValue(titleInput, payload.title);
    await pace();
    try { titleInput.blur(); } catch (_) { /* ignore */ }
    // 类目是页面自动识别出来的，不要去点类目区域（会把焦点带到搜索框）。
    classified = await waitFor(() => textOf(doc()!.body).includes('已选类目'), 25000, 400);
  }
  if (!classified) throw new Error('商品类目未自动生成');
  await pace();
  // 用户要求：类目识别出来后先停下来，等人工核对无误再继续。
  await waitForUserConfirm('已识别类目，请核对无误后点击「类目无误，继续下一步」');
  await clickTextWhenReady('button', '信息已确认，下一步', 60000);
  await saveState({ step: 'detail' });
  setStatus('已提交第一步，正在处理图文信息…');
  return 'detail';
}

function findRemoveControl(field: Element): Element | null {
  // 已知结构：hover 后 body 下渲染 .trigger-opera__item（文案「删除」）。
  const items = all('.trigger-opera__item').filter(isVisible);
  const hit = items.find(el => textOf(el) === '删除')
    || items.find(el => textOf(el).includes('删除'));
  if (hit) return hit;
  // 兜底：任意可见且文案/aria 含「删除/移除/delete」的轻量控件，排除我们面板。
  return all('button, [role="button"], li, span', doc()!.body)
    .filter(el => isVisible(el) && !el.closest('#' + PANEL_ID))
    .find(el => el.children.length <= 1 && (
      textOf(el) === '删除' || textOf(el) === '移除'
      || /删除|移除|delete/i.test(el.getAttribute('aria-label') || ''))) || null;
}

async function deleteAllDetailImages(): Promise<void> {
  let field = await waitFor(() => all('[data-create-field="详情页图片"]')[0], 60000);
  if (!field) throw new Error('找不到详情页图片区域');
  // 进入第二步后页面才异步填入默认详情图；真机发现这些图会长时间处于
  // 「上传中...」状态，此时缩略图上根本没有删除控件，太早操作会一张都删不到。
  await waitFor(() => all('img', field).length > 0, 60000, 300);
  const uploading = () => all('.upload-trigger', field)
    .some(card => textOf(card).includes('上传中'));
  await waitFor(() => !uploading(), 120000, 500);
  await delay(2000);
  let guard = 0;
  while (guard++ < 60) {
    // 删除过程中页面会重渲染，字段容器可能被替换，每轮重新取。
    field = all('[data-create-field="详情页图片"]')[0] || field;
    const cards = all('.upload-trigger', field).filter(card => card.querySelector('img'));
    if (!cards.length) break;
    // 真机：页面没滚动到详情图区域时，hover 后删除控件不渲染（「删除控件未显示」）。
    // 先滚动到该图并等滚动落定（页面可能是平滑滚动，坐标会漂），再 hover。
    try { cards[0].scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); }
    catch (_) { try { cards[0].scrollIntoView(); } catch (_) { /* ignore */ } }
    await delay(500);
    // 删除控件是 hover 后才渲染的 popover；合成 hover 事件不生效，必须可信 mouseMoved。
    // 多次重试 + 合成事件兜底，提升不同页面版本下 hover 出控件的稳定性。
    let remove = null;
    for (let attempt = 0; attempt < 5 && !remove; attempt += 1) {
      await trustedHover(cards[0]);
      try {
        cards[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        cards[0].dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
      } catch (_) { /* ignore */ }
      await delay(300);
      // 删除控件是 hover 后在 body 下临时渲染的 d-popover，不在字段容器内部。
      remove = findRemoveControl(field);
    }
    if (!remove) {
      appendLog('详情图删除控件未出现，停止删除');
      break;
    }
    const before = cards.length;
    // 删除项只认可信点击；合成 .click() 在千帆不生效（真实复现：hover 后
    // 控件出现但点了没反应，默认图一直留在表单里）。
    // 不滚动，否则 hover 触发的 popover 会因 mouseleave 消失。
    const clicked = await trustedClicks([remove], false);
    if (!clicked) clickElement(remove);
    const removed = await waitFor(() => all('.upload-trigger', field).filter(card => card.querySelector('img')).length < before,
      6000, 200);
    if (!removed) {
      appendLog('详情图删除未生效，停止删除');
      break;
    }
  }
}

// 打开详情图选图抽屉；每张已有图也带 .upload-trigger，真正的新增入口是文案
// 「上传图片」的那个。外层 div 只认可信鼠标事件，需点它内部那个文本 span。
async function openDetailPicker(): Promise<Element> {
  const field = all('[data-create-field="详情页图片"]')[0];
  if (!field) throw new Error('找不到详情页图片区域');
  const triggers = all('.upload-trigger', field);
  const trigger = triggers.find(t => textOf(t).includes('上传图片')) || triggers[triggers.length - 1];
  if (!trigger) throw new Error('详情页图片没有上传入口');
  const leaf = all('*', trigger).find(el => !el.children.length && textOf(el).includes('上传图片'));
  clickWithMouseEvents(leaf || trigger);
  // 抽屉打开后树是异步渲染的：等到树节点真正出现再交给后续步骤，
  // 否则会把「抽屉存在但还没内容」当成已就绪。
  const dialog = await waitFor(() => {
    const d = pickerRoot();
    return d && d.querySelector('.d-virtual-tree-node') ? d : null;
  }, 60000);
  if (!dialog) throw new Error('图片抽屉未出现');
  return dialog;
}

function findCardByName(dialog: Element | null, name: string): Element | null {
  const scopes = [pickerRoot(), dialog].filter(Boolean);
  for (const d of scopes) {
    const card = all('.material-image-card', d).find(el => {
      const img = el.querySelector('img.card-image');
      return img && String(img.getAttribute('alt') || '') === name;
    });
    if (card) return card;
  }
  return null;
}

// 共用详情图：直接从图片空间根目录选中用户上传的那一张，不复制进商品文件夹。
// 抽屉会记住上次选中的文件夹，所以先把根节点「我的图片」点回来；每轮都重试
// 到真正看到图片卡片为止（抽屉/列表都是异步渲染的）。
async function addSharedDetailImage(): Promise<boolean> {
  setStatus('正在添加共用详情图…');
  const dialog = await openDetailPicker();
  const atRoot = () => selectedFolderTexts(dialog).some(text => text.includes('我的图片'));
  const selectedText = () => selectedFolderTexts(dialog).join(' / ').slice(0, 60);
  let card: Element | null = null;
  let rootY: number | null = null;
  for (let attempt = 0; attempt < 6 && !card; attempt += 1) {
    card = findCardByName(dialog, SHARED_DETAIL_NAME);
    if (card) break;
    if (!atRoot()) {
      // 点根节点标题会返回根目录（同时折叠树，下一步会重新展开）。若有 tooltip
      // 盖在标题上会吃掉点击，先让 tooltip 不接收指针事件（纯装饰层）。
      for (const tip of all('.d-popover-tooltip') as HTMLElement[]) {
        try { tip.style.pointerEvents = 'none'; } catch (_) { /* ignore */ }
      }
      const rootNode = folderNode('我的图片', dialog);
      if (rootNode) {
        try { rootY = Math.round(rootNode.getBoundingClientRect().top); } catch (_) { /* ignore */ }
        if (!await trustedClicks([rootNode])) clickElement(rootNode);
        await waitFor(atRoot, 4000, 200);
      }
    }
    await delay(2000);
  }
  if (!card) {
    const cardCount = all('.material-image-card', dialog).length;
    appendLog('根目录未找到共用详情图 ' + SHARED_DETAIL_NAME + '（选中 ' + selectedText() + '，根节点 y=' + rootY + '，卡片数=' + cardCount + '），跳过');
    const cancel = findByText('button', '取消', dialog);
    if (cancel) clickElement(cancel);
    // 等抽屉真正关掉再返回：下一步马上又要开选图抽屉，关闭动画没结束的话
    // pickerRoot() 可能拿到正在消失的旧抽屉（真机：随后进文件夹全部点空）。
    await waitFor(() => (pickerRoot() ? null : true), 4000, 150);
    await delay(200);
    return false;
  }
  if (!await trustedClicks([card])) clickElement(card);
  await delay(200);
  await confirmPicker(dialog);
  await pace();
  return true;
}

async function stepDetail(): Promise<string> {
  setStatus('正在清理默认详情图…');
  await deleteAllDetailImages();
  await addSharedDetailImage();
  if (payload.images.detail.length) {
    setStatus('正在上传详情图…');
    await openDetailPicker();
    const dialog = await selectFolderInPicker(state.folderName!);
    const selected = await selectImagesByPrefix(DETAIL_PREFIX, payload.images.detail.length, dialog);
    if (!selected) throw new Error('没有选中任何详情图');
    await confirmPicker(dialog);
  }
  await saveState({ step: 'specs' });
  return 'specs';
}

async function stepSpecs(): Promise<string> {
  setStatus('正在设置 SKU 规格图…');
  if (!payload.skus || !payload.skus.length) {
    await saveState({ step: 'pricing' });
    return 'pricing';
  }
  await clickTextWhenReady('span', '批量设置规格图', 60000);
  const dialog = await selectFolderInPicker(state.folderName!);
  const selected = await selectImagesByPrefix(SKU_PREFIX, payload.skus.length, dialog);
  if (!selected) throw new Error('没有选中任何 SKU 图');
  await confirmPicker(dialog);
  // 选图抽屉关闭过程中可能仍可见，不能只取 currentDialog() 的第一个；
  // 按内容在所有可见 dialog/drawer 里找「规格图匹配」。
  const match = await waitFor(() => all('[role="dialog"], .d-drawer')
    .find(d => isVisible(d) && textOf(d).includes('规格图匹配')) || null, 60000);
  if (!match) throw new Error('规格图匹配弹窗未出现');
  const inputs = all('input[placeholder^="请输入规格值"]', match) as HTMLInputElement[];
  for (let i = 0; i < inputs.length && i < payload.skus.length; i += 1) {
    setInputValue(inputs[i], payload.skus[i].name);
    await delay(80);
  }
  await pace();
  if (!clickText('button', '确认', match)) throw new Error('无法确认规格图匹配');
  await addExtraSpecGroups();
  await saveState({ step: 'pricing' });
  return 'pricing';
}

// 第一维（颜色分类）由规格图生成；其余维度（如 尺码(spv)）在千帆里是
// 纯文字规格：真机是「添加规格类型」旁边的一组复选框，勾上后下面出现该组，
// 再逐值填入「请选择或输入自定义规格值」。
async function addExtraSpecGroups(): Promise<void> {
  const groups = (payload.specs || []).filter(g => !/颜色分类|颜色/.test(g.name));
  if (!groups.length) return;
  const fields = all('[data-create-field="商品规格"]');
  const field = fields.find(f => textOf(f).includes('添加规格类型')) || fields[0];
  if (!field) return;
  for (const group of groups) {
    // 千帆的规格类型是固定枚举（颜色分类/参考身高/尺码(spv)/裤长…），商品页的
    // 维度名（如「规格/尺寸」）不一定与之一致：精确匹配失败时按语义关键词兜底。
    const boxes = all('.d-checkbox-main-label', field);
    const boxTexts = boxes.map(textOf);
    const optionName = matchArkSpecType(group.name, boxTexts);
    const box = optionName ? boxes[boxTexts.indexOf(optionName)] : null;
    if (!box) {
      appendLog('找不到规格类型复选框：' + group.name);
      continue;
    }
    const checked = () => {
      const sim = box.querySelector('.d-checkbox-simulator');
      return Boolean(sim && !sim.classList.contains('unchecked'));
    };
    if (!checked()) {
      // 真机这一组复选框的可点区域是 .d-checkbox-main-label；不同构建下
      // 可信点击落点可能偏，依次尝试容器、模拟器、文本 span，每个都验证状态。
      const inner = all('*', box).find(el => !el.children.length && textOf(el) === optionName);
      const candidates = [box, box.querySelector('.d-checkbox-simulator'), inner].filter(Boolean) as Element[];
      for (const target of candidates) {
        if (!await trustedClicks([target])) clickWithMouseEvents(target);
        await delay(600);
        if (checked()) break;
      }
      if (!checked()) {
        appendLog('规格类型勾选失败：' + group.name + ' → ' + optionName);
        continue;
      }
      await pace();
    }
    appendLog('已勾选规格类型：' + group.name + (optionName === group.name ? '' : ' → ' + optionName));
    // 找到该规格组的容器（包含「请选择或输入自定义规格值」输入框的最小祖先）。
    // 同名复选框节点要排除掉，从新增的规格组标题往回找。
    const titles = all('*', field).filter(el => !el.children.length && textOf(el) === optionName
      && !el.closest('.d-checkbox-main-label'));
    let root: Element | null = null;
    for (let i = titles.length - 1; i >= 0 && !root; i -= 1) {
      let candidate = titles[i].parentElement;
      while (candidate && candidate !== field
        && !all('input[placeholder^="请选择或输入自定义规格值"]', candidate).length) {
        candidate = candidate.parentElement;
      }
      if (candidate && candidate !== field) root = candidate;
    }
    if (!root) {
      appendLog('规格值输入区未出现：' + optionName);
      continue;
    }
    for (const value of group.values) {
      const inputs = all('input[placeholder^="请选择或输入自定义规格值"]', root);
      const input = inputs[inputs.length - 1] as HTMLInputElement | undefined;
      if (!input) break;
      input.focus();
      setInputValue(input, value);
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await delay(350);
    }
    await pace();
  }
}

function columnIndex(headers: string[], keyword: string): number {
  return headers.findIndex(h => h.includes(keyword));
}

// 填价格与库存。抽成独立函数，保存草稿前再调一次，防止页面重渲染把值冲掉。
async function fillPriceTable(): Promise<void> {
  const priceField = await waitFor(() => all('[data-create-field="价格及库存"]')[0], 60000);
  if (!priceField) throw new Error('找不到价格及库存区域');
  // 价格区有两个 table：吸顶表头（有 th、tbody 0 行）和真实数据行（无 th）。
  const tables = all('table', priceField);
  const headerTable = tables.find(t => all('th', t).length) || tables[0];
  await waitFor(() => tables.find(t => all('tbody tr', t).length) || headerTable, 60000);
  // 颜色分类列用 rowspan=N，后续行少一个 td，固定下标会错位（售价写进库存、
  // 库存写进市场价）。用每行的 fixed-left 单元格数量定位：其后第一格是售价、
  // 第二格是库存、第三格是市场价。
  const colFor = (row: Element) => {
    const cells = all('td', row);
    const fixed = cells.filter(c => /d-table__cell--fixed-left/.test(String(c.className || ''))).length;
    return { cells, price: fixed, stock: fixed + 1, market: fixed + 2 };
  };
  // 多维规格时「价格及库存」由千帆按组合自动生成全部行，而 payload 只有
  // 颜色层规格图；售价统一用对标商品展示价，库存 9999，不受 skus.length 限制。
  const commonPrice = (payload.skus[0] && payload.skus[0].price) || payload.fallbackPrice || '';
  const priceMap: Record<string, string> = payload.priceMap || {};
  // 固定列里既可能是「颜色/尺码/行号」也可能是「颜色/行号/尺码」，
  // 不能靠第一个数字当尺码；用采集到的规格值集合精确匹配。
  const sizeValues = new Set();
  for (const group of payload.specs || []) {
    if (/颜色|color/i.test(group.name || '')) continue;
    for (const value of group.values || []) {
      sizeValues.add(String(value));
      const short = shortSpecValue(value);
      if (short) sizeValues.add(short);
    }
  }
  const colorNames = (payload.skus || []).map(s => String(s.name || '')).filter(Boolean);
  // 第一行是第一个颜色 × 第一个尺码；若单元格文字解析失败也用它兜底，
  // 否则最上面那行会空着。
  let lastColor = colorNames[0] || '';
  let rowCount = 0;
  const firstSize = (() => {
    for (const group of payload.specs || []) {
      if (/颜色|color/i.test(group.name || '')) continue;
      return String((group.values || [])[0] || '');
    }
    return '';
  })();
  const specsOf = (row: Element, index: number) => {
    const lines: string[] = [];
    for (const cell of all('td', row) as HTMLElement[]) {
      const raw = typeof cell.innerText === 'string' ? cell.innerText : String(cell.textContent || '');
      for (const part of raw.split('\n')) {
        const t = part.trim();
        if (t) lines.push(t);
      }
    }
    const color = lines.find(t => colorNames.includes(t));
    if (color) lastColor = color;
    const nums = lines.filter(t => /^\d+$/.test(t));
    // 数字里混着行号（index+1），优先按采集到的规格值（完整值或去掉括号
    // 说明的短值）匹配，再排除行号。
    const size = lines.find(t => sizeValues.has(t))
      || nums.find(t => Number(t) > rowCount)
      || (index === 0 ? firstSize : '');
    return { color: lastColor, size };
  };
  for (let pass = 0; pass < 3; pass += 1) {
    // 价格表是虚拟滚动的，只有可视行在 DOM 里；每轮滚动到不同位置，
    // 让未渲染的行（如第一行 橙色-73）出现后再填。
    let holder: Element | null = (all('table', priceField).find(t => all('tbody tr', t).length) || headerTable).parentElement;
    while (holder && holder !== priceField && !(holder.scrollHeight > holder.clientHeight + 20)) {
      holder = holder.parentElement;
    }
    if (holder && holder !== priceField) {
      holder.scrollTop = pass === 1 ? holder.scrollHeight : 0;
      await delay(300);
    }
    const current = all('table', priceField).find(t => all('tbody tr', t).length) || headerTable;
    const rows = all('tbody tr', current);
    rowCount = rows.length;
    lastColor = colorNames[0] || '';
    if (!rows.length) {
      await delay(500);
      continue;
    }
    for (let i = 0; i < rows.length; i += 1) {
      const { cells, price, stock, market } = colFor(rows[i]);
      const { color, size } = specsOf(rows[i], i);
      // 每个最细组合售价可能不同；按 颜色|尺码 查表，找不到再退回展示价。
      const candidates = [color + '|' + size, size + '|' + color, color, size];
      let value = '';
      for (const key of candidates) {
        if (key && priceMap[key]) { value = priceMap[key]; break; }
      }
      if (!value) value = commonPrice || (payload.skus[i] && payload.skus[i].price) || '';
      if (cells[price]) setInputValue(all('input', cells[price])[0] as HTMLInputElement | undefined, value);
      if (cells[stock]) setInputValue(all('input', cells[stock])[0] as HTMLInputElement | undefined, DEFAULT_INVENTORY);
      // 清掉之前因列错位写进市场价的库存数字。
      if (cells[market]) setInputValue(all('input', cells[market])[0] as HTMLInputElement | undefined, '');
    }
    await delay(400);
    const filled = rows.every(row => {
      const { cells, price, stock } = colFor(row);
      const p = cells[price] ? all('input', cells[price])[0] as HTMLInputElement | undefined : null;
      const s = cells[stock] ? all('input', cells[stock])[0] as HTMLInputElement | undefined : null;
      return Boolean(p && p.value && s && s.value);
    });
    if (filled) break;
  }
}

async function stepPricing(): Promise<string> {
  setStatus('正在填写价格与库存…');
  // 物流模板：未选时发货模式不展开，也没有库存列。
  const logistics = all('[data-create-field="物流模板"] .d-select')[0];
  if (logistics && !/测试专用|内贸/.test(textOf(logistics))) {
    await pickOption(logistics, '');
    await pace();
  }
  await fillPriceTable();
  await pace();
  await saveState({ step: 'service' });
  return 'service';
}

async function stepService(): Promise<string> {
  setStatus('正在设置运费模板与开售时间…');
  await clickTextWhenReady('span', '服务信息', 60000);
  const shipping = all('[data-create-field="运费模板"] .d-select')[0];
  if (shipping) {
    await pickOption(shipping, SHIPPING_TEMPLATE);
    await pace();
  }
  const saleLabel = findByText('span', SALE_TIME_LABEL, null, true);
  if (saleLabel) {
    const radio = saleLabel.closest('.d-radio') || saleLabel.parentElement;
    clickElement(radio);
    await pace();
  }
  await saveState({ step: 'submit' });
  return 'submit';
}

async function stepSubmit(): Promise<string> {
  setStatus('正在保存草稿…');
  const savedNow = () => {
    const body = textOf(doc()!.body);
    return /草稿成功|保存成功|已保存草稿/.test(body)
      || /\/app-item\/good\/edit\/|\/app-item\/list\/draft/.test(String(ROOT.location && ROOT.location.href || ''));
  };
  // 页面偶发把价格行重渲染清空，保存时会提示「错误项请输入售价 / N 项必填」。
  // 这种情况下重填价格再保存，最多 3 轮。
  const invalidNow = () => /错误项|项必填|请输入售价/.test(textOf(doc()!.body));
  let saved: boolean | null = savedNow();
  for (let round = 0; round < 3 && !saved; round += 1) {
    // 保存前最后补一次，避免前面步骤的异步重渲染把必填项/价格行清空。
    await fillPriceTable();
    await pace();
    const saveBtn = await waitFor(() => all('button').find(el => textOf(el) === '保存草稿' && isVisible(el)) || null, 60000);
    if (!saveBtn) throw new Error('找不到保存草稿按钮');
    // 依次尝试可信点击、完整鼠标事件、普通 click，每种都验证是否真的保存。
    for (const method of ['trusted', 'mouse', 'click']) {
      if (savedNow()) break;
      if (method === 'trusted') await trustedClicks([saveBtn]);
      else if (method === 'mouse') clickWithMouseEvents(saveBtn);
      else clickElement(saveBtn);
      await waitFor(savedNow, 8000, 300);
    }
    saved = savedNow() || await waitFor(savedNow, 15000, 300);
    if (!saved && invalidNow()) appendLog('保存草稿仍提示必填项，重填价格后重试');
  }
  if (!saved) throw new Error('保存草稿未得到确认');
  appendLog('草稿已保存');
  // 按用户要求只到保存草稿为止；剩余必填项由人工在千帆补完后自行提交。
  await saveState({ step: 'done' });
  setStatus('草稿已保存，自动上架完成（未提交，请人工核对后提交）');
  await clearRunState();
  return 'done';
}

const STEP_RUNNERS: Record<string, () => Promise<string>> = {
  folder: stepFolder,
  upload: stepUpload,
  create: stepCreate,
  detail: stepDetail,
  specs: stepSpecs,
  pricing: stepPricing,
  service: stepService,
  submit: stepSubmit
};

function paddle(): Promise<void> {
  // 让注入的面板先完成一次渲染，再开始操作。
  return delay(80);
}

async function run(): Promise<void> {
  if (running) return;
  running = true;
  try {
    payload = await readPayload() as ListingPayload;
    state = await readState();
    // 关键安全门：状态是上次点击「一键上架」留下的。超时（如从草稿箱打开旧商品）
    // 或非上架路由（草稿/编辑页）时绝不接管页面，也绝不能跳转过去。
    // 没有活跃上架任务时也不创建悬浮面板，避免平时逛千帆被挡住视线。
    const updatedAt = Number(state && state.updatedAt) || 0;
    const path = String(ROOT.location && ROOT.location.pathname || '');
    const onListingRoute = path === '/app-system/pictureSpace' || path === '/app-item/good/create';
    if (!payload || !updatedAt || Date.now() - updatedAt > RUN_TTL_MS) {
      if (updatedAt) await clearRunState();
      return;
    }
    if (!onListingRoute) return;
    if (await checkAbort()) {
      stopped = true;
      return;
    }
    ensurePanel();
    let step = state.step || 'folder';
    if (state.uploaded && Object.keys(state.uploaded).length) {
      appendLog('恢复进度：已上传 ' + Object.keys(state.uploaded).join('/'));
    }
    const href = ROOT.location ? String(ROOT.location.href || '') : '';
    const pictureStep = step === 'folder' || step === 'upload';
    if (pictureStep && href.indexOf('/app-system/pictureSpace') < 0) {
      setStatus('正在跳转到图片空间…');
      ROOT.location.assign(ARK_PICTURE_SPACE_URL);
      return;
    }
    if (!pictureStep && href.indexOf('/app-item/good/create') < 0) {
      setStatus('正在跳转到商品发布页…');
      ROOT.location.assign(ARK_CREATE_URL);
      return;
    }
    // 发布页是前端向导，刷新会回到第一步（URL 不变）。进度在第二步之后时
    // 若页面没有第二步的字段，就退回 create 重走第一步，否则必然找不到控件。
    if (!pictureStep && step !== 'create' && !all('[data-create-field="详情页图片"]').length) {
      appendLog('发布页回到第一步，重新走一遍第一步');
      step = 'create';
    }
    let guard = 0;
    while (step !== 'done' && guard++ < 12) {
      if (await checkAbort()) break;
      const runner = STEP_RUNNERS[step];
      if (!runner) break;
      setStatus('正在执行：' + step);
      const next = await runner();
      if (!next || next === step) break;
      step = next;
      await pace();
    }
    if (stopped) setStatus('已中止，当前进度已保留');
  } catch (error) {
    setStatus('自动上架已停止：' + (error && (error as { message?: unknown }).message ? (error as { message?: unknown }).message : '未知错误'));
    appendLog('失败：' + (error && (error as { message?: unknown }).message ? (error as { message?: unknown }).message : '未知错误'));
    // 失败时保留状态：ark 上传中刷新很常见，刷新后应从下一组续传。
    // 草稿箱误接管由 30 分钟 TTL + 路由白名单 + 中止标记共同防控。
  } finally {
    running = false;
  }
}

// 测试通道：单测 vm 加载本 bundle 时拿到内部函数（与 content.js 的
// __XHS_ENHANCED_TEST_API__ 同款约定，仅测试模式挂载，线上不生效）。
if (isTestMode()) {
  (globalThis as unknown as { __XHS_LISTING_TEST_API__?: unknown }).__XHS_LISTING_TEST_API__ = { normalizeForUpload, buildFolderPath };
}

if (doc() && doc()!.readyState === 'loading') {
  doc()!.addEventListener('DOMContentLoaded', () => { run(); }, { once: true });
} else {
  run();
}
