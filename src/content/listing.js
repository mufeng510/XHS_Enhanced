// 千帆自动上架驱动脚本（ark.xiaohongshu.com）。
// 由 goods 页「一键上架」启动：读取 chrome.storage 里的 payload 与步骤状态，
// 按 docs/design-auto-list.md 的 7 步流程驱动图片空间与商品发布表单。
// 所有选择器优先用文案 / data-create-field / placeholder 等稳定锚点。

import { getChrome } from '../lib/env.js';
import { fetchBytes } from '../lib/remote.js';
import {
  LISTING_PAYLOAD_KEY, LISTING_STATE_KEY, LISTING_ABORT_KEY,
  ARK_CREATE_URL, SHIPPING_TEMPLATE, SALE_TIME_LABEL, DEFAULT_INVENTORY,
  FOLDER_NAME_MAX,
  buildFolderName, nextStep, isListingPayload, buildListingTitle
} from '../lib/listing.js';

const ROOT = getRootSafe();
const PANEL_ID = 'xhs-enhanced-listing-progress';
const ABORT_ID = 'xhs-enhanced-listing-abort';

const MAIN_PREFIX = 'Z主图_';
const DETAIL_PREFIX = 'D详情图_';
const SKU_PREFIX = 'S规格图_';

let payload = null;
let state = null;
let panel = null;
let stopped = false;
let running = false;

function getRootSafe() {
  try { return getChrome() ? globalThis : globalThis; } catch (_) { return globalThis; }
}

function chromeApi() {
  return getChrome();
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

// 人类量级节奏：步骤之间留白，避免机器式连点。
function pace() {
  return delay(350 + Math.floor(Math.random() * 400));
}

function doc() {
  return ROOT.document || (typeof document !== 'undefined' ? document : null);
}

function storageLocal() {
  const api = chromeApi();
  return api && api.storage && api.storage.local ? api.storage.local : null;
}

function storageSession() {
  const api = chromeApi();
  return api && api.storage && api.storage.session ? api.storage.session : null;
}

function readStore(store, key) {
  return new Promise(resolve => {
    if (!store || typeof store.get !== 'function') return resolve(null);
    try { store.get(key, result => resolve(result && result[key])); }
    catch (_) { resolve(null); }
  });
}

function writeStore(store, key, value) {
  return new Promise(resolve => {
    if (!store || typeof store.set !== 'function') return resolve(false);
    try { store.set({ [key]: value }, () => resolve(true)); }
    catch (_) { resolve(false); }
  });
}

async function readPayload() {
  const raw = await readStore(storageLocal(), LISTING_PAYLOAD_KEY);
  return isListingPayload(raw) ? raw : null;
}

async function readState() {
  const raw = await readStore(storageSession(), LISTING_STATE_KEY);
  return raw && typeof raw === 'object' ? raw : { step: 'folder' };
}

async function saveState(patch) {
  state = Object.assign({}, state || {}, patch, { updatedAt: Date.now() });
  await writeStore(storageSession(), LISTING_STATE_KEY, state);
}

async function checkAbort() {
  const flag = await readStore(storageSession(), LISTING_ABORT_KEY);
  if (flag && flag.stop) stopped = true;
  return stopped;
}

function setStatus(text) {
  if (!panel || !panel.isConnected) return;
  const node = panel.querySelector('[data-role="status"]');
  if (node) node.textContent = String(text || '');
}

function appendLog(text) {
  if (!panel || !panel.isConnected) return;
  const node = panel.querySelector('[data-role="log"]');
  if (!node) return;
  const line = doc().createElement('div');
  line.textContent = String(text || '');
  node.appendChild(line);
  while (node.children.length > 8) node.removeChild(node.firstChild);
  node.scrollTop = node.scrollHeight;
}

function ensurePanel() {
  const d = doc();
  if (!d || !d.body) return;
  panel = d.getElementById(PANEL_ID);
  if (panel) return;
  panel = d.createElement('div');
  panel.id = PANEL_ID;
  panel.setAttribute('role', 'status');
  const style = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;width:300px;padding:10px 12px;'
    + 'border-radius:10px;background:rgba(24,24,28,.94);color:#fff;box-shadow:0 4px 18px rgba(0,0,0,.35);'
    + 'font:12px/1.5 system-ui,sans-serif';
  panel.setAttribute('style', style);
  const title = d.createElement('div');
  title.textContent = '小红书增强 · 自动上架';
  title.setAttribute('style', 'font-weight:700;margin-bottom:4px');
  panel.appendChild(title);
  const status = d.createElement('div');
  status.setAttribute('data-role', 'status');
  status.textContent = '准备中…';
  panel.appendChild(status);
  const log = d.createElement('div');
  log.setAttribute('data-role', 'log');
  log.setAttribute('style', 'max-height:120px;overflow:auto;margin-top:6px;opacity:.8');
  panel.appendChild(log);
  const abort = d.createElement('button');
  abort.type = 'button';
  abort.id = ABORT_ID;
  abort.textContent = '中止上架';
  abort.setAttribute('style', 'margin-top:8px;border:1px solid rgba(255,255,255,.4);border-radius:6px;background:transparent;color:#fff;padding:4px 10px;cursor:pointer');
  abort.addEventListener('click', async () => {
    stopped = true;
    await writeStore(storageSession(), LISTING_ABORT_KEY, { stop: true, at: Date.now() });
    setStatus('已中止，正在停止…');
  });
  panel.appendChild(abort);
  d.body.appendChild(panel);
}

// ---- 通用 DOM 工具 --------------------------------------------------------

function all(selector, root) {
  const scope = root || doc();
  if (!scope) return [];
  try { return Array.from(scope.querySelectorAll(selector)); } catch (_) { return []; }
}

function textOf(el) {
  return el ? String(el.textContent || '').replace(/\s+/g, ' ').trim() : '';
}

function findByText(selector, text, root, exact = true) {
  return all(selector, root).find(el => {
    const t = textOf(el);
    return exact ? t === text : t.includes(text);
  }) || null;
}

function clickElement(el) {
  if (!el) return false;
  try {
    if (typeof el.click === 'function') el.click();
    else el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return true;
  } catch (_) { return false; }
}

function clickText(selector, text, root, exact = true) {
  return clickElement(findByText(selector, text, root, exact));
}

async function clickTextWhenReady(selector, text, timeout = 12000, root = null, exact = true) {
  const el = await waitFor(() => findByText(selector, text, root, exact), timeout);
  if (!el) throw new Error('找不到控件：' + text);
  clickElement(el);
  return el;
}

function waitFor(check, timeout = 10000, interval = 120) {
  const deadline = Date.now() + timeout;
  return new Promise(resolve => {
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

function currentDialog() {
  return all('[role="dialog"]').find(el => el.offsetParent !== null) || null;
}

function pickOption(selectEl, label) {
  if (!selectEl) return Promise.resolve(false);
  return (async () => {
    clickElement(selectEl);
    const option = await waitFor(() => {
      const opts = all('.d-option');
      if (label) {
        const exact = opts.find(o => textOf(o) === label);
        if (exact) return exact;
        const partial = opts.find(o => textOf(o).includes(label));
        if (partial) return partial;
      }
      return opts.find(o => textOf(o) && !/请选择/.test(textOf(o))) || null;
    }, 8000);
    if (!option) return false;
    clickElement(option);
    return true;
  })();
}

function setInputValue(input, value) {
  if (!input) return false;
  try {
    const setter = Object.getOwnPropertyDescriptor(
      input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
      'value'
    );
    if (setter && setter.set) setter.set.call(input, String(value == null ? '' : value));
    else input.value = String(value == null ? '' : value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  } catch (_) {
    try { input.value = String(value == null ? '' : value); return true; } catch (_) { return false; }
  }
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function pickExt(contentType, url) {
  const text = String(contentType || '') + ' ' + String(url || '');
  if (/png/.test(text)) return 'png';
  if (/webp/.test(text)) return 'webp';
  if (/jpeg|jpg/.test(text)) return 'jpg';
  return 'jpg';
}

function setFiles(input, files) {
  if (!input || typeof DataTransfer === 'undefined') return false;
  try {
    const dt = new DataTransfer();
    for (const file of files) dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  } catch (_) { return false; }
}

async function fetchFile(url, name) {
  const res = await fetchBytes(url, { timeout: 30000 });
  if (!res || !res.ok || !res.bytes || !res.bytes.length) return null;
  const ext = pickExt(res.contentType, url);
  const type = /png/.test(ext) ? 'image/png' : /webp/.test(ext) ? 'image/webp' : 'image/jpeg';
  return new File([res.bytes], name + '.' + ext, { type });
}

async function uploadFilesToSite(files, waitText) {
  const input = await waitFor(() => {
    const inputs = all('input[type="file"]');
    return inputs.length ? inputs[inputs.length - 1] : null;
  }, 10000);
  if (!input) throw new Error('找不到文件上传控件');
  if (!setFiles(input, files)) throw new Error('无法注入文件');
  if (waitText) {
    const ok = await waitFor(() => textOf(doc().body).includes(waitText), 90000, 300);
    if (!ok) throw new Error('上传未成功：' + waitText);
  }
  return true;
}

function closeUploadDialog() {
  const dialog = currentDialog();
  if (dialog) clickText('button', '关闭', dialog);
}

// ---- 图片空间：建文件夹 + 上传 -------------------------------------------

function folderNames() {
  return all('li').map(li => textOf(li)).filter(Boolean);
}

async function stepFolder() {
  setStatus('正在创建图片文件夹…');
  paddle();
  const baseTitle = buildListingTitle(payload.title);
  const existing = folderNames().includes(baseTitle);
  const folderName = buildFolderName(baseTitle, existing, new Date()).slice(0, FOLDER_NAME_MAX);
  await clickTextWhenReady('button', '新建文件夹');
  const input = await waitFor(() => all('input[placeholder="请输入文件夹名"]')[0], 8000);
  if (!input) throw new Error('新建文件夹弹窗未出现');
  setInputValue(input, folderName);
  await pace();
  const dialog = currentDialog();
  if (!clickText('button', '确定', dialog)) throw new Error('无法确认新建文件夹');
  await waitFor(() => folderNames().includes(folderName), 10000);
  await saveState({ step: 'upload', folderName });
  appendLog('文件夹：' + folderName);
  return 'upload';
}

async function uploadGroup(folderName, urls, prefix, label) {
  if (!urls || !urls.length) return 0;
  setStatus('正在上传' + label + '…');
  const folder = await waitFor(() => findByText('li', folderName), 10000);
  if (!folder) throw new Error('找不到文件夹：' + folderName);
  clickElement(folder);
  await pace();
  await clickTextWhenReady('button', '上传本地图片');
  const files = [];
  for (let i = 0; i < urls.length; i += 1) {
    const file = await fetchFile(urls[i], prefix + pad2(i + 1));
    if (file) files.push(file);
    if ((i + 1) % 5 === 0) await pace();
  }
  if (!files.length) {
    closeUploadDialog();
    throw new Error(label + ' 图片全部下载失败');
  }
  await uploadFilesToSite(files, '上传成功');
  await pace();
  closeUploadDialog();
  appendLog(label + ' 上传 ' + files.length + ' 张');
  return files.length;
}

async function stepUpload() {
  const folderName = state.folderName || buildFolderName(buildListingTitle(payload.title), false, new Date());
  setStatus('正在把图片存入文件夹…');
  await uploadGroup(folderName, payload.images.main, MAIN_PREFIX, '主图');
  await uploadGroup(folderName, payload.images.detail, DETAIL_PREFIX, '详情图');
  const skuUrls = (payload.skus || []).map(s => s.url).filter(Boolean);
  if (skuUrls.length) await uploadGroup(folderName, skuUrls, SKU_PREFIX, 'SKU 图');
  await saveState({ step: 'create' });
  setStatus('图片已存入文件夹，正在打开商品发布页…');
  await pace();
  ROOT.location.assign(ARK_CREATE_URL);
  return 'create';
}

// ---- 商品发布：选图 / 表单 ------------------------------------------------

function openImagePicker(triggerText, root) {
  return clickTextWhenReady('span', triggerText, 12000, root, true);
}

async function selectFolderInPicker(folderName) {
  const dialog = await waitFor(() => currentDialog(), 10000);
  if (!dialog) throw new Error('图片选择抽屉未出现');
  const folder = await waitFor(() => findByText('li', folderName, dialog), 12000);
  if (!folder) throw new Error('图片抽屉里找不到文件夹：' + folderName);
  clickElement(folder);
  await pace();
  return dialog;
}

async function selectImagesByPrefix(prefix, count, dialog) {
  const images = all('img.card-image', dialog)
    .filter(img => String(img.getAttribute('alt') || '').startsWith(prefix))
    .sort((a, b) => String(a.getAttribute('alt')).localeCompare(String(b.getAttribute('alt'))));
  const chosen = images.slice(0, Math.max(0, count));
  for (const img of chosen) {
    clickElement(img);
    await delay(60);
  }
  return chosen.length;
}

async function confirmPicker(dialog) {
  const confirm = await waitFor(() => findByText('button', '确认', dialog), 8000);
  if (!confirm) throw new Error('图片抽屉无确认按钮');
  clickElement(confirm);
}

async function stepCreate() {
  setStatus('正在上传商品主图…');
  await openImagePicker('上传图片');
  const dialog = await selectFolderInPicker(state.folderName);
  const selected = await selectImagesByPrefix(MAIN_PREFIX, payload.images.main.length, dialog);
  if (!selected) throw new Error('没有选中任何主图');
  await confirmPicker(dialog);
  await pace();
  const titleInput = await waitFor(() => all('input[placeholder^="系统已自动在商品标题前拼接"]')[0], 12000);
  if (!titleInput) throw new Error('找不到商品标题输入框');
  setInputValue(titleInput, payload.title);
  await pace();
  try { titleInput.blur(); } catch (_) { clickElement(titleInput.parentElement || titleInput); }
  const classified = await waitFor(() => textOf(doc().body).includes('已选类目'), 25000, 300);
  if (!classified) throw new Error('商品类目未自动生成');
  await fillRequiredFields();
  await pace();
  await clickTextWhenReady('button', '信息已确认，下一步', 12000);
  await saveState({ step: 'detail' });
  setStatus('已提交第一步，正在处理图文信息…');
  return 'detail';
}

async function deleteAllDetailImages() {
  const field = await waitFor(() => all('[data-create-field="详情页图片"]')[0], 12000);
  if (!field) throw new Error('找不到详情页图片区域');
  let guard = 0;
  while (guard++ < 60) {
    const remove = all('.trigger-opera__item', field).find(el => textOf(el) === '删除');
    if (!remove) break;
    clickElement(remove);
    await delay(120);
  }
}

async function stepDetail() {
  setStatus('正在清理默认详情图…');
  await deleteAllDetailImages();
  setStatus('正在上传详情图…');
  const field = all('[data-create-field="详情页图片"]')[0];
  const trigger = all('.upload-trigger', field)[0];
  if (!trigger) throw new Error('详情页图片没有上传入口');
  clickElement(trigger);
  const dialog = await selectFolderInPicker(state.folderName);
  const selected = await selectImagesByPrefix(DETAIL_PREFIX, payload.images.detail.length, dialog);
  if (!selected && payload.images.detail.length) throw new Error('没有选中任何详情图');
  await confirmPicker(dialog);
  await saveState({ step: 'specs' });
  return 'specs';
}

async function stepSpecs() {
  setStatus('正在设置 SKU 规格图…');
  if (!payload.skus || !payload.skus.length) {
    await saveState({ step: 'pricing' });
    return 'pricing';
  }
  await clickTextWhenReady('span', '批量设置规格图', 12000);
  const dialog = await selectFolderInPicker(state.folderName);
  const selected = await selectImagesByPrefix(SKU_PREFIX, payload.skus.length, dialog);
  if (!selected) throw new Error('没有选中任何 SKU 图');
  await confirmPicker(dialog);
  const match = await waitFor(() => all('[role="dialog"]').find(d => textOf(d).includes('规格图匹配')), 12000);
  if (!match) throw new Error('规格图匹配弹窗未出现');
  const inputs = all('input[placeholder^="请输入规格值"]', match);
  for (let i = 0; i < inputs.length && i < payload.skus.length; i += 1) {
    setInputValue(inputs[i], payload.skus[i].name);
    await delay(80);
  }
  await pace();
  if (!clickText('button', '确认', match)) throw new Error('无法确认规格图匹配');
  await saveState({ step: 'pricing' });
  return 'pricing';
}

function columnIndex(headers, keyword) {
  return headers.findIndex(h => h.includes(keyword));
}

async function stepPricing() {
  setStatus('正在填写价格与库存…');
  // 物流模板：未选时发货模式不展开，也没有库存列。
  const logistics = all('[data-create-field="物流模板"] .d-select')[0];
  if (logistics && !/测试专用|内贸/.test(textOf(logistics))) {
    await pickOption(logistics, '');
    await pace();
  }
  const priceField = await waitFor(() => all('[data-create-field="价格及库存"]')[0], 12000);
  if (!priceField) throw new Error('找不到价格及库存区域');
  const table = await waitFor(() => all('table', priceField)[0], 12000);
  const headers = all('th', table).map(textOf);
  const priceCol = columnIndex(headers, '售价');
  const stockCol = columnIndex(headers, '库存');
  const rows = all('tbody tr', table);
  if (!rows.length) throw new Error('价格表没有 SKU 行');
  for (let i = 0; i < rows.length; i += 1) {
    const cells = all('td', rows[i]);
    const price = (payload.skus[i] && payload.skus[i].price) || '';
    if (priceCol >= 0 && cells[priceCol]) setInputValue(all('input', cells[priceCol])[0], price);
    if (stockCol >= 0 && cells[stockCol]) setInputValue(all('input', cells[stockCol])[0], DEFAULT_INVENTORY);
    await delay(150);
  }
  await pace();
  await saveState({ step: 'service' });
  return 'service';
}

// 必填字段按类别变化：统一找 .required-icon 所在字段，用安全默认值补齐。
async function fillRequiredFields() {
  const fields = all('[data-create-field]').filter(f => all('.required-icon', f).length > 0);
  for (const field of fields) {
    const name = field.getAttribute('data-create-field') || '';
    if (/商品标题|商品规格|价格及库存|物流模板|发货模式|商品主图|详情页图片|售后|运费模板|物流类型/.test(name)) continue;
    const select = all('.d-select', field)[0];
    if (select && !textOf(select).trim()) {
      await pickOption(select, /品牌/.test(name) ? '无品牌' : '');
      await pace();
      continue;
    }
    const radio = all('.d-radio', field).find(r => all('input[type="radio"]', r).some(i => i.checked));
    if (!radio && all('.d-radio', field).length) {
      clickElement(all('.d-radio', field)[0]);
      await pace();
      continue;
    }
    const input = all('input[type="text"]', field)[0];
    if (input && !input.value) {
      setInputValue(input, /IP/.test(name) ? '无' : payload.title.slice(0, 20));
      await pace();
    }
  }
}

async function stepService() {
  setStatus('正在设置运费模板与开售时间…');
  await clickTextWhenReady('span', '服务信息', 12000);
  await fillRequiredFields();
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

async function stepSubmit() {
  setStatus('正在保存草稿…');
  await pace();
  await clickTextWhenReady('button', '保存草稿', 15000);
  // 不能用「草稿」做条件——底部按钮本身就叫「保存草稿」，会立刻误判成功。
  const saved = await waitFor(() => textOf(doc().body).includes('保存成功'), 20000, 300);
  if (!saved) throw new Error('保存草稿未得到确认');
  appendLog('草稿已保存');
  setStatus('正在提交商品（全自动）…');
  await pace();
  await clickTextWhenReady('button', '提交商品', 15000);
  await saveState({ step: 'done' });
  setStatus('已提交商品，自动上架完成');
  appendLog('已提交');
  return 'done';
}

const STEP_RUNNERS = {
  folder: stepFolder,
  upload: stepUpload,
  create: stepCreate,
  detail: stepDetail,
  specs: stepSpecs,
  pricing: stepPricing,
  service: stepService,
  submit: stepSubmit
};

function paddle() {
  // 让注入的面板先完成一次渲染，再开始操作。
  return delay(80);
}

async function run() {
  if (running) return;
  running = true;
  try {
    ensurePanel();
    payload = await readPayload();
    state = await readState();
    if (!payload) {
      setStatus('没有找到上架数据，请回到商品页重新点击「一键上架」');
      return;
    }
    if (await checkAbort()) {
      setStatus('已中止');
      return;
    }
    let step = state.step || 'folder';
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
    setStatus('自动上架已停止：' + (error && error.message ? error.message : '未知错误'));
    appendLog('失败：' + (error && error.message ? error.message : '未知错误'));
  } finally {
    running = false;
  }
}

if (doc() && doc().readyState === 'loading') {
  doc().addEventListener('DOMContentLoaded', () => { run(); }, { once: true });
} else {
  run();
}
