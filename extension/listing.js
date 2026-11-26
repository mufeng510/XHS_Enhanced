(() => {
  // src/lib/env.js
  function getChrome() {
    try {
      const candidate = globalThis.chrome;
      if (candidate && typeof candidate === "object") return candidate;
    } catch (_) {
    }
    return null;
  }

  // src/lib/text.js
  function normalizeSpace(value) {
    return String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  }

  // src/lib/remote.js
  var FETCH_MESSAGE = "xhs-enhanced:fetch";
  async function sendToBackground(request) {
    const chrome = getChrome();
    if (!chrome || !chrome.runtime || typeof chrome.runtime.sendMessage !== "function") {
      return null;
    }
    try {
      const response = await chrome.runtime.sendMessage(Object.assign({ type: FETCH_MESSAGE }, request));
      if (response && typeof response === "object") return response;
      return { ok: false, status: 0, error: "network" };
    } catch (_) {
      return { ok: false, status: 0, error: "network" };
    }
  }
  function base64ToBytes(base64) {
    if (typeof globalThis.atob !== "function") return null;
    let binary;
    try {
      binary = globalThis.atob(base64);
    } catch (_) {
      return null;
    }
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i) & 255;
    return bytes;
  }
  async function fetchBytes(url, options = {}) {
    const timeout = Number(options.timeout) > 0 ? Number(options.timeout) : 2e4;
    const response = await sendToBackground({
      url,
      method: options.method || "GET",
      headers: options.headers || {},
      data: options.data,
      timeout,
      responseType: "arraybuffer"
    });
    if (!response) return null;
    if (!response.ok) {
      return { ok: false, status: Number(response.status) || 0, bytes: null, error: response.error || "network" };
    }
    const bytes = typeof response.base64 === "string" ? base64ToBytes(response.base64) : null;
    if (!bytes) return { ok: false, status: Number(response.status) || 0, bytes: null, error: "decode" };
    return { ok: true, status: Number(response.status) || 0, bytes, contentType: response.contentType || "" };
  }

  // src/lib/zip.js
  var MAX_ZIP_BYTES = 200 * 1024 * 1024;
  var CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) {
        c = c & 1 ? (3988292384 ^ c >>> 1) >>> 0 : c >>> 1;
      }
      table[n] = c >>> 0;
    }
    return table;
  })();
  function sanitizeFileName(value, fallback = "untitled", maxLength = 40) {
    const text = String(value == null ? "" : value);
    const cleaned = text.replace(/[<>:"/\\|?*]/g, " ").replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").replace(/^[\s.]+/g, "").replace(/[\s.]+$/g, "").trim();
    let name = cleaned;
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(name)) name = "_" + name;
    const chars = Array.from(name);
    if (chars.length > maxLength) name = chars.slice(0, maxLength).join("");
    name = name.replace(/[\s.]+$/g, "");
    return name || fallback;
  }

  // src/lib/listing.js
  var LISTING_PAYLOAD_KEY = "xhs-enhanced:listing-payload";
  var LISTING_STATE_KEY = "xhs-enhanced:listing-state";
  var LISTING_ABORT_KEY = "xhs-enhanced:listing-abort";
  var ARK_CREATE_URL = "https://ark.xiaohongshu.com/app-item/good/create";
  var SHIPPING_TEMPLATE = "全国严谨基础包邮";
  var SALE_TIME_LABEL = "不设置，手工上架开售";
  var DEFAULT_INVENTORY = "9999";
  var TITLE_MAX = 60;
  var FOLDER_NAME_MAX = 20;
  var SKU_IMAGE_MAX_BYTES = 3 * 1024 * 1024;
  var SKU_IMAGE_RATIOS = Object.freeze([[1, 1], [3, 4]]);
  var LISTING_STEPS = Object.freeze([
    "idle",
    "folder",
    "upload",
    "create",
    "detail",
    "specs",
    "pricing",
    "service",
    "submit",
    "done"
  ]);
  function pad2(value) {
    return String(value).padStart(2, "0");
  }
  function buildListingTitle(rawTitle, maxLength = TITLE_MAX) {
    const text = normalizeSpace(rawTitle || "");
    const parts = text.split("·");
    const core = parts.length > 1 ? parts.slice(1).join("·").trim() : text;
    const cleaned = core || text;
    const chars = Array.from(cleaned);
    const limit = Math.max(1, Number(maxLength) || TITLE_MAX);
    return chars.length > limit ? chars.slice(0, limit).join("") : cleaned;
  }
  function buildFolderName(title, exists, now) {
    const base = sanitizeFileName(title || "", "商品", FOLDER_NAME_MAX);
    if (!exists) return Array.from(base).slice(0, FOLDER_NAME_MAX).join("");
    const date = now && typeof now.getTime === "function" && !Number.isNaN(now.getTime()) ? now : /* @__PURE__ */ new Date();
    const suffix = "-" + pad2(date.getMonth() + 1) + pad2(date.getDate()) + pad2(date.getHours()) + pad2(date.getMinutes());
    const room = FOLDER_NAME_MAX - suffix.length;
    return Array.from(base).slice(0, Math.max(1, room)).join("") + suffix;
  }
  function isListingPayload(value) {
    if (!value || typeof value !== "object") return false;
    return Array.isArray(value.images) === false && Boolean(value.images && Array.isArray(value.images.main) && Array.isArray(value.images.detail)) && Array.isArray(value.skus) && typeof value.title === "string";
  }

  // src/content/listing.js
  var ROOT = getRootSafe();
  var PANEL_ID = "xhs-enhanced-listing-progress";
  var ABORT_ID = "xhs-enhanced-listing-abort";
  var MAIN_PREFIX = "Z主图_";
  var DETAIL_PREFIX = "D详情图_";
  var SKU_PREFIX = "S规格图_";
  var payload = null;
  var state = null;
  var panel = null;
  var stopped = false;
  var running = false;
  function getRootSafe() {
    try {
      return getChrome() ? globalThis : globalThis;
    } catch (_) {
      return globalThis;
    }
  }
  function chromeApi() {
    return getChrome();
  }
  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
  }
  function pace() {
    return delay(350 + Math.floor(Math.random() * 400));
  }
  function doc() {
    return ROOT.document || (typeof document !== "undefined" ? document : null);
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
    return new Promise((resolve) => {
      if (!store || typeof store.get !== "function") return resolve(null);
      try {
        store.get(key, (result) => resolve(result && result[key]));
      } catch (_) {
        resolve(null);
      }
    });
  }
  function writeStore(store, key, value) {
    return new Promise((resolve) => {
      if (!store || typeof store.set !== "function") return resolve(false);
      try {
        store.set({ [key]: value }, () => resolve(true));
      } catch (_) {
        resolve(false);
      }
    });
  }
  async function readPayload() {
    const raw = await readStore(storageLocal(), LISTING_PAYLOAD_KEY);
    return isListingPayload(raw) ? raw : null;
  }
  async function readState() {
    const raw = await readStore(storageSession(), LISTING_STATE_KEY);
    return raw && typeof raw === "object" ? raw : { step: "folder" };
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
    if (node) node.textContent = String(text || "");
  }
  function appendLog(text) {
    if (!panel || !panel.isConnected) return;
    const node = panel.querySelector('[data-role="log"]');
    if (!node) return;
    const line = doc().createElement("div");
    line.textContent = String(text || "");
    node.appendChild(line);
    while (node.children.length > 8) node.removeChild(node.firstChild);
    node.scrollTop = node.scrollHeight;
  }
  function ensurePanel() {
    const d = doc();
    if (!d || !d.body) return;
    panel = d.getElementById(PANEL_ID);
    if (panel) return;
    panel = d.createElement("div");
    panel.id = PANEL_ID;
    panel.setAttribute("role", "status");
    const style = "position:fixed;right:16px;bottom:16px;z-index:2147483647;width:300px;padding:10px 12px;border-radius:10px;background:rgba(24,24,28,.94);color:#fff;box-shadow:0 4px 18px rgba(0,0,0,.35);font:12px/1.5 system-ui,sans-serif";
    panel.setAttribute("style", style);
    const title = d.createElement("div");
    title.textContent = "小红书增强 · 自动上架";
    title.setAttribute("style", "font-weight:700;margin-bottom:4px");
    panel.appendChild(title);
    const status = d.createElement("div");
    status.setAttribute("data-role", "status");
    status.textContent = "准备中…";
    panel.appendChild(status);
    const log = d.createElement("div");
    log.setAttribute("data-role", "log");
    log.setAttribute("style", "max-height:120px;overflow:auto;margin-top:6px;opacity:.8");
    panel.appendChild(log);
    const abort = d.createElement("button");
    abort.type = "button";
    abort.id = ABORT_ID;
    abort.textContent = "中止上架";
    abort.setAttribute("style", "margin-top:8px;border:1px solid rgba(255,255,255,.4);border-radius:6px;background:transparent;color:#fff;padding:4px 10px;cursor:pointer");
    abort.addEventListener("click", async () => {
      stopped = true;
      await writeStore(storageSession(), LISTING_ABORT_KEY, { stop: true, at: Date.now() });
      setStatus("已中止，正在停止…");
    });
    panel.appendChild(abort);
    d.body.appendChild(panel);
  }
  function all(selector, root) {
    const scope = root || doc();
    if (!scope) return [];
    try {
      return Array.from(scope.querySelectorAll(selector));
    } catch (_) {
      return [];
    }
  }
  function textOf(el) {
    return el ? String(el.textContent || "").replace(/\s+/g, " ").trim() : "";
  }
  function findByText(selector, text, root, exact = true) {
    return all(selector, root).find((el) => {
      const t = textOf(el);
      return exact ? t === text : t.includes(text);
    }) || null;
  }
  function clickElement(el) {
    if (!el) return false;
    try {
      if (typeof el.click === "function") el.click();
      else el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      return true;
    } catch (_) {
      return false;
    }
  }
  function clickText(selector, text, root, exact = true) {
    return clickElement(findByText(selector, text, root, exact));
  }
  async function clickTextWhenReady(selector, text, timeout = 12e3, root = null, exact = true) {
    const el = await waitFor(() => findByText(selector, text, root, exact), timeout);
    if (!el) throw new Error("找不到控件：" + text);
    clickElement(el);
    return el;
  }
  function waitFor(check, timeout = 1e4, interval = 120) {
    const deadline = Date.now() + timeout;
    return new Promise((resolve) => {
      const tick = () => {
        let value;
        try {
          value = check();
        } catch (_) {
          value = null;
        }
        if (value) return resolve(value);
        if (Date.now() >= deadline) return resolve(null);
        setTimeout(tick, interval);
      };
      tick();
    });
  }
  function currentDialog() {
    return all('[role="dialog"]').find((el) => el.offsetParent !== null) || null;
  }
  function pickOption(selectEl, label) {
    if (!selectEl) return Promise.resolve(false);
    return (async () => {
      clickElement(selectEl);
      const option = await waitFor(() => {
        const opts = all(".d-option");
        if (label) {
          const exact = opts.find((o) => textOf(o) === label);
          if (exact) return exact;
          const partial = opts.find((o) => textOf(o).includes(label));
          if (partial) return partial;
        }
        return opts.find((o) => textOf(o) && !/请选择/.test(textOf(o))) || null;
      }, 8e3);
      if (!option) return false;
      clickElement(option);
      return true;
    })();
  }
  function setInputValue(input, value) {
    if (!input) return false;
    try {
      const setter = Object.getOwnPropertyDescriptor(
        input.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
        "value"
      );
      if (setter && setter.set) setter.set.call(input, String(value == null ? "" : value));
      else input.value = String(value == null ? "" : value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    } catch (_) {
      try {
        input.value = String(value == null ? "" : value);
        return true;
      } catch (_2) {
        return false;
      }
    }
  }
  function pad22(n) {
    return String(n).padStart(2, "0");
  }
  function pickExt(contentType, url) {
    const text = String(contentType || "") + " " + String(url || "");
    if (/png/.test(text)) return "png";
    if (/webp/.test(text)) return "webp";
    if (/jpeg|jpg/.test(text)) return "jpg";
    return "jpg";
  }
  function setFiles(input, files) {
    if (!input || typeof DataTransfer === "undefined") return false;
    try {
      const dt = new DataTransfer();
      for (const file of files) dt.items.add(file);
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    } catch (_) {
      return false;
    }
  }
  async function fetchFile(url, name) {
    const res = await fetchBytes(url, { timeout: 3e4 });
    if (!res || !res.ok || !res.bytes || !res.bytes.length) return null;
    const ext = pickExt(res.contentType, url);
    const type = /png/.test(ext) ? "image/png" : /webp/.test(ext) ? "image/webp" : "image/jpeg";
    return new File([res.bytes], name + "." + ext, { type });
  }
  async function uploadFilesToSite(files, waitText) {
    const input = await waitFor(() => {
      const inputs = all('input[type="file"]');
      return inputs.length ? inputs[inputs.length - 1] : null;
    }, 1e4);
    if (!input) throw new Error("找不到文件上传控件");
    if (!setFiles(input, files)) throw new Error("无法注入文件");
    if (waitText) {
      const ok = await waitFor(() => textOf(doc().body).includes(waitText), 9e4, 300);
      if (!ok) throw new Error("上传未成功：" + waitText);
    }
    return true;
  }
  function closeUploadDialog() {
    const dialog = currentDialog();
    if (dialog) clickText("button", "关闭", dialog);
  }
  function folderNames() {
    return all("li").map((li) => textOf(li)).filter(Boolean);
  }
  async function stepFolder() {
    setStatus("正在创建图片文件夹…");
    paddle();
    const baseTitle = buildListingTitle(payload.title);
    const existing = folderNames().includes(baseTitle);
    const folderName = buildFolderName(baseTitle, existing, /* @__PURE__ */ new Date()).slice(0, FOLDER_NAME_MAX);
    await clickTextWhenReady("button", "新建文件夹");
    const input = await waitFor(() => all('input[placeholder="请输入文件夹名"]')[0], 8e3);
    if (!input) throw new Error("新建文件夹弹窗未出现");
    setInputValue(input, folderName);
    await pace();
    const dialog = currentDialog();
    if (!clickText("button", "确定", dialog)) throw new Error("无法确认新建文件夹");
    await waitFor(() => folderNames().includes(folderName), 1e4);
    await saveState({ step: "upload", folderName });
    appendLog("文件夹：" + folderName);
    return "upload";
  }
  async function uploadGroup(folderName, urls, prefix, label) {
    if (!urls || !urls.length) return 0;
    setStatus("正在上传" + label + "…");
    const folder = await waitFor(() => findByText("li", folderName), 1e4);
    if (!folder) throw new Error("找不到文件夹：" + folderName);
    clickElement(folder);
    await pace();
    await clickTextWhenReady("button", "上传本地图片");
    const files = [];
    for (let i = 0; i < urls.length; i += 1) {
      const file = await fetchFile(urls[i], prefix + pad22(i + 1));
      if (file) files.push(file);
      if ((i + 1) % 5 === 0) await pace();
    }
    if (!files.length) {
      closeUploadDialog();
      throw new Error(label + " 图片全部下载失败");
    }
    await uploadFilesToSite(files, "上传成功");
    await pace();
    closeUploadDialog();
    appendLog(label + " 上传 " + files.length + " 张");
    return files.length;
  }
  async function stepUpload() {
    const folderName = state.folderName || buildFolderName(buildListingTitle(payload.title), false, /* @__PURE__ */ new Date());
    setStatus("正在把图片存入文件夹…");
    await uploadGroup(folderName, payload.images.main, MAIN_PREFIX, "主图");
    await uploadGroup(folderName, payload.images.detail, DETAIL_PREFIX, "详情图");
    const skuUrls = (payload.skus || []).map((s) => s.url).filter(Boolean);
    if (skuUrls.length) await uploadGroup(folderName, skuUrls, SKU_PREFIX, "SKU 图");
    await saveState({ step: "create" });
    setStatus("图片已存入文件夹，正在打开商品发布页…");
    await pace();
    ROOT.location.assign(ARK_CREATE_URL);
    return "create";
  }
  function openImagePicker(triggerText, root) {
    return clickTextWhenReady("span", triggerText, 12e3, root, true);
  }
  async function selectFolderInPicker(folderName) {
    const dialog = await waitFor(() => currentDialog(), 1e4);
    if (!dialog) throw new Error("图片选择抽屉未出现");
    const folder = await waitFor(() => findByText("li", folderName, dialog), 12e3);
    if (!folder) throw new Error("图片抽屉里找不到文件夹：" + folderName);
    clickElement(folder);
    await pace();
    return dialog;
  }
  async function selectImagesByPrefix(prefix, count, dialog) {
    const images = all("img.card-image", dialog).filter((img) => String(img.getAttribute("alt") || "").startsWith(prefix)).sort((a, b) => String(a.getAttribute("alt")).localeCompare(String(b.getAttribute("alt"))));
    const chosen = images.slice(0, Math.max(0, count));
    for (const img of chosen) {
      clickElement(img);
      await delay(60);
    }
    return chosen.length;
  }
  async function confirmPicker(dialog) {
    const confirm = await waitFor(() => findByText("button", "确认", dialog), 8e3);
    if (!confirm) throw new Error("图片抽屉无确认按钮");
    clickElement(confirm);
  }
  async function stepCreate() {
    setStatus("正在上传商品主图…");
    await openImagePicker("上传图片");
    const dialog = await selectFolderInPicker(state.folderName);
    const selected = await selectImagesByPrefix(MAIN_PREFIX, payload.images.main.length, dialog);
    if (!selected) throw new Error("没有选中任何主图");
    await confirmPicker(dialog);
    await pace();
    const titleInput = await waitFor(() => all('input[placeholder^="系统已自动在商品标题前拼接"]')[0], 12e3);
    if (!titleInput) throw new Error("找不到商品标题输入框");
    setInputValue(titleInput, payload.title);
    await pace();
    try {
      titleInput.blur();
    } catch (_) {
      clickElement(titleInput.parentElement || titleInput);
    }
    const classified = await waitFor(() => textOf(doc().body).includes("已选类目"), 25e3, 300);
    if (!classified) throw new Error("商品类目未自动生成");
    await fillRequiredFields();
    await pace();
    await clickTextWhenReady("button", "信息已确认，下一步", 12e3);
    await saveState({ step: "detail" });
    setStatus("已提交第一步，正在处理图文信息…");
    return "detail";
  }
  async function deleteAllDetailImages() {
    const field = await waitFor(() => all('[data-create-field="详情页图片"]')[0], 12e3);
    if (!field) throw new Error("找不到详情页图片区域");
    let guard = 0;
    while (guard++ < 60) {
      const remove = all(".trigger-opera__item", field).find((el) => textOf(el) === "删除");
      if (!remove) break;
      clickElement(remove);
      await delay(120);
    }
  }
  async function stepDetail() {
    setStatus("正在清理默认详情图…");
    await deleteAllDetailImages();
    setStatus("正在上传详情图…");
    const field = all('[data-create-field="详情页图片"]')[0];
    const trigger = all(".upload-trigger", field)[0];
    if (!trigger) throw new Error("详情页图片没有上传入口");
    clickElement(trigger);
    const dialog = await selectFolderInPicker(state.folderName);
    const selected = await selectImagesByPrefix(DETAIL_PREFIX, payload.images.detail.length, dialog);
    if (!selected && payload.images.detail.length) throw new Error("没有选中任何详情图");
    await confirmPicker(dialog);
    await saveState({ step: "specs" });
    return "specs";
  }
  async function stepSpecs() {
    setStatus("正在设置 SKU 规格图…");
    if (!payload.skus || !payload.skus.length) {
      await saveState({ step: "pricing" });
      return "pricing";
    }
    await clickTextWhenReady("span", "批量设置规格图", 12e3);
    const dialog = await selectFolderInPicker(state.folderName);
    const selected = await selectImagesByPrefix(SKU_PREFIX, payload.skus.length, dialog);
    if (!selected) throw new Error("没有选中任何 SKU 图");
    await confirmPicker(dialog);
    const match = await waitFor(() => all('[role="dialog"]').find((d) => textOf(d).includes("规格图匹配")), 12e3);
    if (!match) throw new Error("规格图匹配弹窗未出现");
    const inputs = all('input[placeholder^="请输入规格值"]', match);
    for (let i = 0; i < inputs.length && i < payload.skus.length; i += 1) {
      setInputValue(inputs[i], payload.skus[i].name);
      await delay(80);
    }
    await pace();
    if (!clickText("button", "确认", match)) throw new Error("无法确认规格图匹配");
    await saveState({ step: "pricing" });
    return "pricing";
  }
  function columnIndex(headers, keyword) {
    return headers.findIndex((h) => h.includes(keyword));
  }
  async function stepPricing() {
    setStatus("正在填写价格与库存…");
    const logistics = all('[data-create-field="物流模板"] .d-select')[0];
    if (logistics && !/测试专用|内贸/.test(textOf(logistics))) {
      await pickOption(logistics, "");
      await pace();
    }
    const priceField = await waitFor(() => all('[data-create-field="价格及库存"]')[0], 12e3);
    if (!priceField) throw new Error("找不到价格及库存区域");
    const table = await waitFor(() => all("table", priceField)[0], 12e3);
    const headers = all("th", table).map(textOf);
    const priceCol = columnIndex(headers, "售价");
    const stockCol = columnIndex(headers, "库存");
    const rows = all("tbody tr", table);
    if (!rows.length) throw new Error("价格表没有 SKU 行");
    for (let i = 0; i < rows.length; i += 1) {
      const cells = all("td", rows[i]);
      const price = payload.skus[i] && payload.skus[i].price || "";
      if (priceCol >= 0 && cells[priceCol]) setInputValue(all("input", cells[priceCol])[0], price);
      if (stockCol >= 0 && cells[stockCol]) setInputValue(all("input", cells[stockCol])[0], DEFAULT_INVENTORY);
      await delay(150);
    }
    await pace();
    await saveState({ step: "service" });
    return "service";
  }
  async function fillRequiredFields() {
    const fields = all("[data-create-field]").filter((f) => all(".required-icon", f).length > 0);
    for (const field of fields) {
      const name = field.getAttribute("data-create-field") || "";
      if (/商品标题|商品规格|价格及库存|物流模板|发货模式|商品主图|详情页图片|售后|运费模板|物流类型/.test(name)) continue;
      const select = all(".d-select", field)[0];
      if (select && !textOf(select).trim()) {
        await pickOption(select, /品牌/.test(name) ? "无品牌" : "");
        await pace();
        continue;
      }
      const radio = all(".d-radio", field).find((r) => all('input[type="radio"]', r).some((i) => i.checked));
      if (!radio && all(".d-radio", field).length) {
        clickElement(all(".d-radio", field)[0]);
        await pace();
        continue;
      }
      const input = all('input[type="text"]', field)[0];
      if (input && !input.value) {
        setInputValue(input, /IP/.test(name) ? "无" : payload.title.slice(0, 20));
        await pace();
      }
    }
  }
  async function stepService() {
    setStatus("正在设置运费模板与开售时间…");
    await clickTextWhenReady("span", "服务信息", 12e3);
    await fillRequiredFields();
    const shipping = all('[data-create-field="运费模板"] .d-select')[0];
    if (shipping) {
      await pickOption(shipping, SHIPPING_TEMPLATE);
      await pace();
    }
    const saleLabel = findByText("span", SALE_TIME_LABEL, null, true);
    if (saleLabel) {
      const radio = saleLabel.closest(".d-radio") || saleLabel.parentElement;
      clickElement(radio);
      await pace();
    }
    await saveState({ step: "submit" });
    return "submit";
  }
  async function stepSubmit() {
    setStatus("正在保存草稿…");
    await pace();
    await clickTextWhenReady("button", "保存草稿", 15e3);
    const saved = await waitFor(() => textOf(doc().body).includes("保存成功"), 2e4, 300);
    if (!saved) throw new Error("保存草稿未得到确认");
    appendLog("草稿已保存");
    setStatus("正在提交商品（全自动）…");
    await pace();
    await clickTextWhenReady("button", "提交商品", 15e3);
    await saveState({ step: "done" });
    setStatus("已提交商品，自动上架完成");
    appendLog("已提交");
    return "done";
  }
  var STEP_RUNNERS = {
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
        setStatus("没有找到上架数据，请回到商品页重新点击「一键上架」");
        return;
      }
      if (await checkAbort()) {
        setStatus("已中止");
        return;
      }
      let step = state.step || "folder";
      let guard = 0;
      while (step !== "done" && guard++ < 12) {
        if (await checkAbort()) break;
        const runner = STEP_RUNNERS[step];
        if (!runner) break;
        setStatus("正在执行：" + step);
        const next = await runner();
        if (!next || next === step) break;
        step = next;
        await pace();
      }
      if (stopped) setStatus("已中止，当前进度已保留");
    } catch (error) {
      setStatus("自动上架已停止：" + (error && error.message ? error.message : "未知错误"));
      appendLog("失败：" + (error && error.message ? error.message : "未知错误"));
    } finally {
      running = false;
    }
  }
  if (doc() && doc().readyState === "loading") {
    doc().addEventListener("DOMContentLoaded", () => {
      run();
    }, { once: true });
  } else {
    run();
  }
})();
