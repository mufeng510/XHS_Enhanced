(() => {
  // src/lib/env.ts
  function isTestMode() {
    return globalThis.__XHS_ENHANCED_TEST_MODE__ === true;
  }
  function getChrome() {
    try {
      const candidate = globalThis.chrome;
      if (candidate && typeof candidate === "object") return candidate;
    } catch (_) {
    }
    return null;
  }

  // src/lib/remote.ts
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

  // src/lib/text.ts
  function normalizeSpace(value) {
    return String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  }

  // src/lib/zip.ts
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

  // src/lib/goods.ts
  var GOODS_SECTIONS = Object.freeze(["main", "detail", "sku", "other"]);
  var GOODS_SECTION_LABELS = Object.freeze({ main: "主图", detail: "详情图", sku: "SKU 图", other: "其它" });
  var GOODS_COMPRESS_MAX_BYTES = 3 * 1024 * 1024;
  var GOODS_DETAIL_COMPRESS_MAX_BYTES = 5 * 1024 * 1024;
  var JPEG_QUALITY_LADDER = Object.freeze([0.98, 0.95, 0.92, 0.88, 0.82, 0.75, 0.65, 0.55, 0.45]);
  var SCALE_DOWN_FACTOR = 0.85;
  var SCALE_DOWN_MIN = 0.35;
  function goodsCompressLimitFor(section) {
    if (section === "main" || section === "sku") return GOODS_COMPRESS_MAX_BYTES;
    if (section === "detail") return GOODS_DETAIL_COMPRESS_MAX_BYTES;
    return 0;
  }
  function shouldCompressListingImage(section, byteLength, enabled = true) {
    if (!enabled) return false;
    const limit = goodsCompressLimitFor(section);
    if (!limit) return false;
    const size = Number(byteLength);
    if (!Number.isFinite(size) || size <= 0) return false;
    return size > limit;
  }
  function scaledDimensions(width, height, factor) {
    const f = Number(factor);
    const w = Math.max(1, Math.floor((Number(width) || 1) * (Number.isFinite(f) ? f : 1)));
    const h = Math.max(1, Math.floor((Number(height) || 1) * (Number.isFinite(f) ? f : 1)));
    return { width: w, height: h };
  }
  var GOODS_DETAIL_SLICE_HEIGHT = 1500;
  function planDetailImageGroups(entries) {
    const list = Array.isArray(entries) ? entries : [];
    const groups = [];
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      const next = list[i + 1];
      const w = Math.round(Number(item && item.width) || 0);
      const h = Math.round(Number(item && item.height) || 0);
      const nw = Math.round(Number(next && next.width) || 0);
      const nh = Math.round(Number(next && next.height) || 0);
      const isSplit = item && item.section === "detail" && next && next.section === "detail" && w > 0 && nw === w && h === GOODS_DETAIL_SLICE_HEIGHT && nh > 0 && nh < GOODS_DETAIL_SLICE_HEIGHT;
      if (isSplit) {
        groups.push([i, i + 1]);
        i += 1;
      } else {
        groups.push([i]);
      }
    }
    return groups;
  }
  var GOODS_FORMAT_MODES = Object.freeze([
    { value: "png", label: "高清 PNG" },
    { value: "original", label: "原始格式" },
    { value: "jpeg", label: "JPEG q90" }
  ]);
  var GOODS_FORMAT_LABELS = Object.freeze({ png: "高清 PNG（imageView2/2/format/png）", original: "原始格式（不改写参数）", jpeg: "JPEG q90（imageView2/2/format/jpeg/q/90）" });
  function extensionForMime(mime, fallback = "png") {
    const text = String(mime || "").toLowerCase();
    if (/jpeg|jpg/.test(text)) return "jpg";
    if (/png/.test(text)) return "png";
    if (/webp/.test(text)) return "webp";
    if (/gif/.test(text)) return "gif";
    if (/avif/.test(text)) return "avif";
    if (/heic/.test(text)) return "heic";
    const safe = normalizeSpace(fallback).replace(/[^a-z0-9]/gi, "").toLowerCase();
    return safe || "png";
  }

  // src/lib/pure.ts
  var BATCH_LAYOUT_VALUES = Object.freeze(["notes", "flat"]);
  var BATCH_SCOPE_VALUES = Object.freeze(["cover", "inner", "all"]);
  function sniffImageMimeFromBytes(bytes) {
    if (!bytes || bytes.length < 4) return "";
    if (bytes[0] === 255 && bytes[1] === 216) return "image/jpeg";
    if (bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71) return "image/png";
    if (bytes[0] === 71 && bytes[1] === 73 && bytes[2] === 70) return "image/gif";
    if (bytes.length >= 12 && bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70 && bytes[8] === 87 && bytes[9] === 69 && bytes[10] === 66 && bytes[11] === 80) return "image/webp";
    if (bytes.length >= 12 && bytes[4] === 102 && bytes[5] === 116 && bytes[6] === 121 && bytes[7] === 112) {
      const brand = String.fromCharCode(bytes[8] || 0, bytes[9] || 0, bytes[10] || 0, bytes[11] || 0).toLowerCase();
      if (/^(heic|heix|hevc|hevx|mif1|msf1|heim|heis|heif)$/.test(brand)) return "image/heic";
      if (/^(avif|avis)$/.test(brand)) return "image/avif";
      return "";
    }
    return "";
  }

  // src/lib/goods-image.ts
  async function stitchDetailImages(entries, root = null) {
    const sources = [];
    try {
      for (const entry of entries) {
        const source = await createImageBitmapSafe(entry && entry.bytes, root);
        if (!source) return null;
        sources.push(source);
      }
      const sizes = sources.map(sourceDimensions);
      const width = sizes[0].width;
      const height = sizes.reduce((sum, size) => sum + size.height, 0);
      if (!width || !height) return null;
      let canvas;
      try {
        if (typeof OffscreenCanvas === "function") canvas = new OffscreenCanvas(width, height);
        else if (root && root.document) {
          canvas = root.document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
        } else return null;
      } catch (_) {
        return null;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      let y = 0;
      for (const source of sources) {
        ctx.drawImage(source, 0, y);
        y += sourceDimensions(source).height;
      }
      const blob = await canvasToBlob(canvas, "image/png", void 0);
      if (!blob) return null;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (!bytes.length) return null;
      return { bytes, ext: "png", width, height };
    } catch (_) {
      return null;
    }
  }
  function extForImage(bytes, contentType, url, defaultFormat = "png", root = null) {
    const sniffed = bytes ? sniffImageMimeFromBytes(bytes) : "";
    if (sniffed) return extensionForMime(sniffed);
    const fromType = String(contentType || "").split(";")[0].trim();
    if (/image\//.test(fromType)) return extensionForMime(fromType);
    const match = String(url || "").match(/\.(png|jpe?g|webp|gif|avif|heic)(?:[!?#]|$)/i);
    if (match && match[1]) return match[1].toLowerCase().replace("jpeg", "jpg");
    return defaultFormat === "jpeg" ? "jpg" : "png";
  }
  function createImageBitmapSafe(bytes, root = null) {
    const source = bytes && bytes.length ? new Blob([bytes]) : null;
    if (!source) return Promise.resolve(null);
    if (typeof createImageBitmap === "function") {
      return createImageBitmap(source).then((bitmap) => bitmap || null, () => null);
    }
    return new Promise((resolve) => {
      try {
        const scope = root || globalThis;
        const url = scope.URL.createObjectURL(source);
        const img = new scope.Image();
        img.onload = () => {
          try {
            scope.URL.revokeObjectURL(url);
          } catch (_) {
          }
          resolve(img);
        };
        img.onerror = () => {
          try {
            scope.URL.revokeObjectURL(url);
          } catch (_) {
          }
          resolve(null);
        };
        img.src = url;
      } catch (_) {
        resolve(null);
      }
    });
  }
  function sourceDimensions(source) {
    const width = Number(source && (source.width || source.naturalWidth)) || 0;
    const height = Number(source && (source.height || source.naturalHeight)) || 0;
    return { width, height };
  }
  async function imageSize(bytes, root = null) {
    const source = await createImageBitmapSafe(bytes, root);
    if (!source) return {};
    const size = sourceDimensions(source);
    try {
      if (source.close) source.close();
    } catch (_) {
    }
    return size;
  }
  function canvasToBlob(canvas, type, quality) {
    return new Promise((resolve) => {
      try {
        if (typeof canvas.convertToBlob === "function") {
          canvas.convertToBlob({ type, quality }).then((b) => resolve(b || null), () => resolve(null));
          return;
        }
        if (typeof canvas.toBlob === "function") {
          canvas.toBlob((b) => resolve(b || null), type, quality);
          return;
        }
        resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
  }
  function canvasToJpegBlob(canvas, quality) {
    return canvasToBlob(canvas, "image/jpeg", quality);
  }
  async function compressGoodsImageToLimit(bytes, root = null, limit = GOODS_COMPRESS_MAX_BYTES) {
    const maxBytes = Number(limit) > 0 ? Number(limit) : GOODS_COMPRESS_MAX_BYTES;
    const source = await createImageBitmapSafe(bytes, root);
    if (!source) return null;
    const { width, height } = sourceDimensions(source);
    if (!width || !height) {
      try {
        if (source.close) source.close();
      } catch (_) {
      }
      return null;
    }
    const sourceIsPng = bytes && bytes.length ? sniffImageMimeFromBytes(bytes) === "image/png" : false;
    let bestBlob = null;
    const attempt = async (w, h) => {
      let canvas;
      try {
        if (typeof OffscreenCanvas === "function") canvas = new OffscreenCanvas(w, h);
        else if (root && root.document) {
          canvas = root.document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
        } else return null;
      } catch (_) {
        return null;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      try {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
      } catch (_) {
      }
      if (sourceIsPng) {
        try {
          ctx.drawImage(source, 0, 0, w, h);
        } catch (_) {
          return null;
        }
        const png = await canvasToBlob(canvas, "image/png", void 0);
        if (png) {
          if (!bestBlob || png.size < bestBlob.size) bestBlob = png;
          if (png.size <= maxBytes) return png;
        }
      }
      try {
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(source, 0, 0, w, h);
      } catch (_) {
        return null;
      }
      for (const quality of JPEG_QUALITY_LADDER) {
        const blob2 = await canvasToJpegBlob(canvas, quality);
        if (!blob2) continue;
        if (!bestBlob || blob2.size < bestBlob.size) bestBlob = blob2;
        if (blob2.size <= maxBytes) return blob2;
      }
      return null;
    };
    let blob = await attempt(width, height);
    if (!blob) {
      let factor = SCALE_DOWN_FACTOR;
      while (!blob && factor >= SCALE_DOWN_MIN) {
        const dims = scaledDimensions(width, height, factor);
        blob = await attempt(dims.width, dims.height);
        factor = Math.round((factor - 0.15) * 100) / 100;
      }
    }
    try {
      if (source.close) source.close();
    } catch (_) {
    }
    return blob || bestBlob;
  }

  // src/lib/listing.ts
  var LISTING_PAYLOAD_KEY = "xhs-enhanced:listing-payload";
  var LISTING_STATE_KEY = "xhs-enhanced:listing-state";
  var LISTING_ABORT_KEY = "xhs-enhanced:listing-abort";
  var LISTING_CACHE_KEY = "xhs-enhanced:listing-upload-cache";
  var LISTING_INJECT_FILES_MESSAGE = "xhs-enhanced:listing-inject-files";
  var LISTING_TRUSTED_CLICK_MESSAGE = "xhs-enhanced:listing-trusted-click";
  var ARK_PICTURE_SPACE_URL = "https://ark.xiaohongshu.com/app-system/pictureSpace";
  var ARK_CREATE_URL = "https://ark.xiaohongshu.com/app-item/good/create";
  var SHIPPING_TEMPLATE = "全国严谨基础包邮";
  var SALE_TIME_LABEL = "不设置，手工上架开售";
  var DEFAULT_INVENTORY = "9999";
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
  function buildYearFolderName(now) {
    const date = validDate(now);
    return String(date.getFullYear());
  }
  function buildMonthFolderName(now) {
    const date = validDate(now);
    return pad2(date.getMonth() + 1);
  }
  function validDate(now) {
    return now && typeof now.getTime === "function" && !Number.isNaN(now.getTime()) ? now : /* @__PURE__ */ new Date();
  }
  function buildFolderName(title, exists, now) {
    const base = sanitizeFileName(title || "", "商品", FOLDER_NAME_MAX);
    if (!exists) return Array.from(base).slice(0, FOLDER_NAME_MAX).join("");
    const date = now && typeof now.getTime === "function" && !Number.isNaN(now.getTime()) ? now : /* @__PURE__ */ new Date();
    const suffix = "-" + pad2(date.getMonth() + 1) + pad2(date.getDate()) + pad2(date.getHours()) + pad2(date.getMinutes());
    const room = FOLDER_NAME_MAX - suffix.length;
    return Array.from(base).slice(0, Math.max(1, room)).join("") + suffix;
  }
  function buildTestFolderName(title, now) {
    const date = now && typeof now.getTime === "function" && !Number.isNaN(now.getTime()) ? now : /* @__PURE__ */ new Date();
    const suffix = "-" + pad2(date.getMonth() + 1) + pad2(date.getDate()) + pad2(date.getHours()) + pad2(date.getMinutes()) + pad2(date.getSeconds());
    const base = sanitizeFileName(title || "", "商品", FOLDER_NAME_MAX);
    return Array.from(base).slice(0, Math.max(1, FOLDER_NAME_MAX - suffix.length)).join("") + suffix;
  }
  function shortSpecValue(value) {
    return String(value == null ? "" : value).replace(/[【\[(（][^】\])）]*[】\])）]/g, "").replace(/\s+/g, " ").trim();
  }
  function matchArkSpecType(groupName, optionNames) {
    const name = normalizeSpace(groupName || "");
    if (!name) return null;
    const options = (Array.isArray(optionNames) ? optionNames : []).map(normalizeSpace).filter(Boolean);
    if (!options.length) return null;
    const bare = (text) => String(text || "").replace(/[（(][^）)]*[）)]/g, "").replace(/\s+/g, "").toLowerCase();
    const target = bare(name);
    const exact = options.find((option) => bare(option) === target);
    if (exact) return exact;
    const rules = [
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
      const hit = options.find((option) => to.test(option));
      if (hit) return hit;
    }
    return options.find((option) => {
      const text = bare(option);
      return Boolean(text) && (text.includes(target) || target.includes(text));
    }) || null;
  }
  function isListingPayload(value) {
    if (!value || typeof value !== "object") return false;
    return Array.isArray(value.images) === false && Boolean(value.images && Array.isArray(value.images.main) && Array.isArray(value.images.detail)) && Array.isArray(value.skus) && typeof value.title === "string";
  }
  function uploadFileStatus(texts, name, batchNames) {
    const target = String(name || "");
    if (!target) return null;
    const names = (Array.isArray(batchNames) && batchNames.length ? batchNames : [target]).map((item) => String(item || "")).filter(Boolean);
    const rows = (Array.isArray(texts) ? texts : []).map((text) => normalizeSpace(text)).filter((text) => text && text.length <= 400 && /上传成功|失败/.test(text));
    const hits = rows.filter((text) => text.includes(target) && names.filter((other) => text.includes(other)).length === 1);
    if (!hits.length) return null;
    if (hits.some((text) => /上传成功/.test(text) && !/失败/.test(text))) return "ok";
    if (hits.some((text) => /失败/.test(text))) return "failed";
    return null;
  }

  // src/content/listing.ts
  var ROOT = getRootSafe();
  var PANEL_ID = "xhs-enhanced-listing-progress";
  var ABORT_ID = "xhs-enhanced-listing-abort";
  var CONFIRM_ID = "xhs-enhanced-listing-confirm";
  var MINIMIZE_ID = "xhs-enhanced-listing-minimize";
  var CLOSE_ID = "xhs-enhanced-listing-close";
  var MAIN_PREFIX = "Z主图_";
  var DETAIL_PREFIX = "D详情图_";
  var SKU_PREFIX = "S规格图_";
  var SHARED_DETAIL_NAME = "共用详情图_01.png";
  var payload = null;
  var state = null;
  var TEST_UNIQUE_FOLDER = true;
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
  function stateStore() {
    const api = chromeApi();
    return api && api.storage && api.storage.local ? api.storage.local : null;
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
    const raw = await readStore(stateStore(), LISTING_STATE_KEY);
    return raw && typeof raw === "object" ? raw : { step: "folder" };
  }
  async function saveState(patch) {
    if (stopped) return;
    state = Object.assign({}, state || {}, patch, { updatedAt: Date.now() });
    await writeStore(stateStore(), LISTING_STATE_KEY, state);
  }
  var RUN_TTL_MS = 30 * 60 * 1e3;
  async function clearRunState() {
    const store = stateStore();
    if (!store || typeof store.remove !== "function") return;
    try {
      store.remove([LISTING_STATE_KEY, LISTING_ABORT_KEY]);
    } catch (_) {
    }
  }
  async function checkAbort() {
    const flag = await readStore(stateStore(), LISTING_ABORT_KEY);
    if (flag && flag.stop) stopped = true;
    return stopped;
  }
  function cacheableGoodsId() {
    const id = String(payload && payload.goodsId || "");
    return id && id !== "goods" ? id : "";
  }
  function uploadFingerprint() {
    const main = (payload.images.main || []).map(String);
    const detail = (payload.images.detail || []).map(String);
    const sku = (payload.skus || []).map((item) => item && item.url || "").filter(Boolean);
    const text = JSON.stringify([main, detail, sku]);
    let hash = 5381;
    for (let i = 0; i < text.length; i += 1) hash = (hash << 5) + hash + text.charCodeAt(i) >>> 0;
    return hash.toString(16) + ":" + main.length + ":" + detail.length + ":" + sku.length;
  }
  async function readUploadCache(goodsId) {
    const map = await readStore(storageLocal(), LISTING_CACHE_KEY);
    const record = map && typeof map === "object" ? map[goodsId] : null;
    return record && typeof record === "object" && record.folderName ? record : null;
  }
  async function rememberUpload() {
    const goodsId = cacheableGoodsId();
    if (!goodsId) return;
    const map = await readStore(storageLocal(), LISTING_CACHE_KEY);
    const next = map && typeof map === "object" ? Object.assign({}, map) : {};
    next[goodsId] = {
      fingerprint: uploadFingerprint(),
      folderName: state.folderName || "",
      yearFolderName: state.yearFolderName || "",
      monthFolderName: state.monthFolderName || "",
      uploaded: Object.assign({}, state.uploaded || {}),
      updatedAt: Date.now()
    };
    await writeStore(storageLocal(), LISTING_CACHE_KEY, next);
  }
  var confirmResolver = null;
  var confirmPending = false;
  async function waitForUserConfirm(message) {
    if (!panel || !panel.isConnected) ensurePanel();
    if (stopped) throw new Error("已中止");
    setStatus(message);
    const btn = panel && panel.querySelector('[data-role="confirm"]');
    if (btn) btn.style.display = "";
    confirmPending = true;
    try {
      await new Promise((resolve) => {
        confirmResolver = resolve;
      });
    } finally {
      confirmResolver = null;
      confirmPending = false;
      if (btn) btn.style.display = "none";
    }
    if (stopped || await checkAbort()) throw new Error("已中止");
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
    const header = d.createElement("div");
    header.setAttribute("style", "display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px");
    const title = d.createElement("div");
    title.textContent = "小红书增强 · 自动上架";
    title.setAttribute("style", "font-weight:700;white-space:nowrap");
    header.appendChild(title);
    const btnStyle = "border:1px solid rgba(255,255,255,.35);border-radius:6px;background:transparent;color:#fff;padding:0;width:22px;height:22px;line-height:1;cursor:pointer;font-size:13px";
    const controls = d.createElement("span");
    controls.setAttribute("style", "display:flex;gap:6px;flex:0 0 auto");
    const minBtn = d.createElement("button");
    minBtn.type = "button";
    minBtn.id = MINIMIZE_ID;
    minBtn.title = "缩小";
    minBtn.setAttribute("aria-label", "缩小");
    minBtn.textContent = "−";
    minBtn.setAttribute("style", btnStyle);
    const closeBtn = d.createElement("button");
    closeBtn.type = "button";
    closeBtn.id = CLOSE_ID;
    closeBtn.title = "关闭";
    closeBtn.setAttribute("aria-label", "关闭");
    closeBtn.textContent = "×";
    closeBtn.setAttribute("style", btnStyle);
    controls.appendChild(minBtn);
    controls.appendChild(closeBtn);
    header.appendChild(controls);
    panel.appendChild(header);
    const body = d.createElement("div");
    body.setAttribute("data-role", "body");
    const status = d.createElement("div");
    status.setAttribute("data-role", "status");
    status.textContent = "准备中…";
    body.appendChild(status);
    const log = d.createElement("div");
    log.setAttribute("data-role", "log");
    log.setAttribute("style", "max-height:120px;overflow:auto;margin-top:6px;opacity:.8");
    body.appendChild(log);
    const confirm = d.createElement("button");
    confirm.type = "button";
    confirm.id = CONFIRM_ID;
    confirm.setAttribute("data-role", "confirm");
    confirm.textContent = "类目无误，继续下一步";
    confirm.setAttribute("style", "display:none;margin-top:8px;width:100%;border:0;border-radius:6px;background:#ff2442;color:#fff;padding:6px 10px;cursor:pointer;font-weight:600");
    confirm.addEventListener("click", () => {
      confirmPending = true;
      const resolve = confirmResolver;
      confirmResolver = null;
      if (resolve) resolve();
    });
    body.appendChild(confirm);
    const abort = d.createElement("button");
    abort.type = "button";
    abort.id = ABORT_ID;
    abort.textContent = "中止上架";
    abort.setAttribute("style", "margin-top:8px;border:1px solid rgba(255,255,255,.4);border-radius:6px;background:transparent;color:#fff;padding:4px 10px;cursor:pointer");
    abort.addEventListener("click", async () => {
      stopped = true;
      await writeStore(stateStore(), LISTING_ABORT_KEY, { stop: true, at: Date.now() });
      setStatus("已中止，不再自动恢复；如需重跑请清理草稿箱/图片空间后重新点一键上架");
      confirmPending = false;
      const resolve = confirmResolver;
      confirmResolver = null;
      if (resolve) resolve();
    });
    body.appendChild(abort);
    panel.appendChild(body);
    let collapsed = false;
    minBtn.addEventListener("click", () => {
      collapsed = !collapsed;
      body.style.display = collapsed ? "none" : "";
      minBtn.textContent = collapsed ? "＋" : "−";
      minBtn.title = collapsed ? "展开" : "缩小";
      minBtn.setAttribute("aria-label", collapsed ? "展开" : "缩小");
      panel.style.width = collapsed ? "auto" : "300px";
      panel.style.maxWidth = collapsed ? "60vw" : "";
    });
    closeBtn.addEventListener("click", () => {
      if (confirmPending) {
        setStatus("请先点「类目无误，继续下一步」或「中止上架」");
        return;
      }
      if (panel) panel.remove();
      panel = null;
    });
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
      if (typeof el.click === "function") {
        el.click();
        return true;
      } else el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      return true;
    } catch (_) {
      return false;
    }
  }
  async function measureTrustedPoint(el) {
    const d = doc();
    let prev = "";
    let lastSig = "";
    let lastHit = "";
    for (let i = 0; i < 12; i += 1) {
      let rect;
      try {
        rect = el.getBoundingClientRect();
      } catch (_) {
        return null;
      }
      const sig = [rect.left, rect.top, rect.width, rect.height].map(Math.round).join(",");
      lastSig = sig;
      if (rect.width > 0 && rect.height > 0 && sig === prev) {
        const x = Math.round(rect.left + rect.width / 2);
        const y = Math.round(rect.top + rect.height / 2);
        const hit = d && d.elementFromPoint ? d.elementFromPoint(x, y) : null;
        if (hit && (hit === el || el.contains(hit) || hit.contains(el))) return { x, y };
        lastHit = hit ? hit.tagName + "." + String(hit.className || "").slice(0, 40) : "null";
      }
      prev = sig;
      await delay(120);
    }
    appendLog("可信点击取点失败：rect=" + lastSig + " hit=" + (lastHit || "未稳定"));
    return null;
  }
  async function sendTrustedInput(els, hover, scroll = true) {
    const list = Array.isArray(els) ? els.filter(Boolean) : [els].filter(Boolean);
    if (!list.length) return false;
    const points = [];
    for (const el of list) {
      if (scroll) {
        try {
          el.scrollIntoView({ block: "center", inline: "center" });
        } catch (_) {
        }
      }
      const point = await measureTrustedPoint(el);
      if (point) points.push({ x: point.x, y: point.y, hover: Boolean(hover) });
    }
    if (!points.length) return false;
    const api = chromeApi();
    if (!api || !api.runtime || typeof api.runtime.sendMessage !== "function") return false;
    try {
      const res = await api.runtime.sendMessage({ type: LISTING_TRUSTED_CLICK_MESSAGE, points });
      if (!res || !res.ok) appendLog("可信输入不可用：" + (res && res.error || "未知"));
      return Boolean(res && res.ok);
    } catch (error) {
      appendLog("可信输入不可用：" + (error && error.message ? error.message : "未知"));
      return false;
    }
  }
  function trustedClicks(els, scroll = true) {
    return sendTrustedInput(els, false, scroll);
  }
  function trustedHover(els) {
    return sendTrustedInput(els, true);
  }
  function clickWithMouseEvents(el) {
    if (!el) return false;
    try {
      for (const type of ["mousedown", "mouseup", "click"]) {
        el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
      }
      return true;
    } catch (_) {
      return false;
    }
  }
  function clickText(selector, text, root, exact = true) {
    return clickElement(findByText(selector, text, root, exact));
  }
  async function clickTextWhenReady(selector, text, timeout = 6e4, root = null, exact = true) {
    const el = await waitFor(() => findByText(selector, text, root, exact), timeout);
    if (!el) throw new Error("找不到控件：" + text);
    clickElement(el);
    return el;
  }
  function waitFor(check, timeout = 6e4, interval = 150) {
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
  function isVisible(el) {
    try {
      return el.getClientRects().length > 0;
    } catch (_) {
      return false;
    }
  }
  function currentDialog() {
    return all('[role="dialog"]').find(isVisible) || all(".d-drawer").find(isVisible) || null;
  }
  function pickerRoot() {
    const candidates = [
      ...all('[role="dialog"]').filter(isVisible),
      ...all(".d-drawer").filter(isVisible)
    ];
    const withTree = candidates.filter((el) => el.querySelector(".d-virtual-tree"));
    return withTree[withTree.length - 1] || candidates[candidates.length - 1] || null;
  }
  function pickOption(selectEl, label) {
    if (!selectEl) return Promise.resolve(false);
    return (async () => {
      if (!await trustedClicks([selectEl])) clickElement(selectEl);
      const filterInput = all('input[type="text"]', selectEl)[0];
      if (filterInput && filterInput.value) {
        setInputValue(filterInput, "");
        await delay(250);
        if (!await trustedClicks([selectEl])) clickElement(selectEl);
      }
      const option = await waitFor(() => {
        const opts = all(".d-option, .custom-option").filter((o) => isVisible(o) && textOf(o));
        if (label) {
          const exact = opts.find((o) => textOf(o) === label);
          if (exact) return exact;
          const partial = opts.find((o) => textOf(o).includes(label));
          if (partial) return partial;
        }
        return opts.find((o) => !/请选择/.test(textOf(o))) || null;
      }, 3e4);
      if (!option) return false;
      const target = option.querySelector(".d-checkbox-main") || option;
      if (!await trustedClicks([target])) clickElement(option);
      return true;
    })();
  }
  function setInputValue(input, value) {
    if (!input) return false;
    try {
      try {
        input.focus();
      } catch (_) {
      }
      const setter = Object.getOwnPropertyDescriptor(
        input.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
        "value"
      );
      if (setter && setter.set) setter.set.call(input, String(value == null ? "" : value));
      else input.value = String(value == null ? "" : value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      try {
        input.blur();
      } catch (_) {
      }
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
  async function limitImageBytes(bytes, section) {
    if (!shouldCompressListingImage(section, bytes.length, true)) return null;
    const limit = goodsCompressLimitFor(section);
    const blob = await compressGoodsImageToLimit(bytes, ROOT, limit);
    if (!blob) return null;
    const compressed = new Uint8Array(await blob.arrayBuffer());
    if (!compressed.length || compressed.length > limit) return null;
    if (blob.type === "image/png") return { bytes: compressed, ext: "png", type: "image/png" };
    return { bytes: compressed, ext: "jpg", type: "image/jpeg" };
  }
  async function reencodeAsPng(bytes) {
    const source = await createImageBitmapSafe(bytes, ROOT);
    if (!source) return null;
    try {
      const size = sourceDimensions(source);
      if (!size.width || !size.height) return null;
      let canvas;
      try {
        if (typeof OffscreenCanvas === "function") canvas = new OffscreenCanvas(size.width, size.height);
        else if (ROOT.document) {
          canvas = ROOT.document.createElement("canvas");
          canvas.width = size.width;
          canvas.height = size.height;
        } else return null;
      } catch (_) {
        return null;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      try {
        ctx.drawImage(source, 0, 0);
      } catch (_) {
        return null;
      }
      const blob = await canvasToBlob(canvas, "image/png", void 0);
      if (!blob) return null;
      const out = new Uint8Array(await blob.arrayBuffer());
      return out.length ? { bytes: out, ext: "png", type: "image/png" } : null;
    } catch (_) {
      return null;
    } finally {
      try {
        if (source.close) source.close();
      } catch (_) {
      }
    }
  }
  async function normalizeForUpload(bytes, contentType, url, section) {
    const limited = await limitImageBytes(bytes, section);
    if (limited) return limited;
    const ext = extForImage(bytes, contentType, url, "png", ROOT);
    if (ext === "webp" || ext === "gif") {
      const png = await reencodeAsPng(bytes);
      if (png) {
        const relimited = await limitImageBytes(png.bytes, section);
        return relimited || png;
      }
    }
    const type = ext === "png" ? "image/png" : ext === "jpg" ? "image/jpeg" : ext === "webp" ? "image/webp" : "image/jpeg";
    return { bytes, ext, type };
  }
  function bytesToBase64(bytes) {
    let binary = "";
    const chunk = 8192;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }
  async function setFilesInPageWorld(items) {
    const api = chromeApi();
    if (!api || !api.runtime || typeof api.runtime.sendMessage !== "function") return false;
    try {
      const res = await api.runtime.sendMessage({ type: LISTING_INJECT_FILES_MESSAGE, items });
      return Boolean(res && res.ok);
    } catch (_) {
      return false;
    }
  }
  async function fetchFile(url, section) {
    const res = await fetchBytes(url, { timeout: 3e4 });
    if (!res || !res.ok || !res.bytes || !res.bytes.length) return null;
    const normalized = await normalizeForUpload(res.bytes, res.contentType, url, section);
    if (!normalized) return null;
    const size = await imageSize(normalized.bytes, ROOT);
    return {
      bytes: normalized.bytes,
      ext: normalized.ext,
      type: normalized.type,
      section,
      width: size.width || 0,
      height: size.height || 0
    };
  }
  var UPLOAD_BATCH_SIZE = 4;
  var UPLOAD_MAX_ATTEMPTS = 3;
  function uploadRowTexts(dialog) {
    const rows = [];
    for (const el of all("*", dialog)) {
      const text = textOf(el);
      if (!text || text.length > 400) continue;
      if (!/上传成功|失败/.test(text)) continue;
      rows.push(text);
    }
    return rows;
  }
  async function waitForUploadOutcome(batch, label) {
    const names = batch.map((item) => item.name);
    const outcome = await waitFor(() => {
      const dialog = currentDialog();
      if (!dialog) return null;
      const rows = uploadRowTexts(dialog);
      const statuses = names.map((name) => uploadFileStatus(rows, name, names));
      if (statuses.some((status) => !status)) return null;
      return { failed: batch.filter((item, index) => statuses[index] === "failed") };
    }, 18e4, 300);
    if (!outcome) throw new Error(label + " 上传未完成（" + names.length + " 张）");
    return outcome;
  }
  async function injectFiles(batch) {
    const items = batch.map((item) => ({
      b64: bytesToBase64(item.bytes),
      name: item.name,
      type: item.type
    }));
    if (!await setFilesInPageWorld(items)) throw new Error("无法注入文件");
  }
  async function openUploadDialog(folderName) {
    if (folderName) await enterSpaceFolder(folderPath(folderName));
    await clickTextWhenReady("button", "上传本地图片", 6e4);
    const dialog = await waitFor(() => currentDialog(), 3e4);
    if (!dialog) throw new Error("上传窗口未出现");
  }
  async function continueUploadDialog(folderName) {
    const dialog = currentDialog();
    if (!dialog) return openUploadDialog(folderName);
    const more = await waitFor(() => findByText("button", "继续添加图片", dialog), 3e4);
    if (!more) throw new Error("上传窗口没有「继续添加图片」");
    clickElement(more);
    await delay(600);
  }
  async function reopenUploadDialog(folderName) {
    closeUploadDialog();
    await delay(800);
    await openUploadDialog(folderName);
  }
  async function uploadFilesToSite(files, label, folderName) {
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
          appendLog(label + " 第 " + attempt + " 次重试 " + pending.length + " 张：" + pending.map((file) => file.name).join("、"));
          await delay(1e3);
        }
        await injectFiles(pending);
        const outcome = await waitForUploadOutcome(pending, label);
        pending = outcome.failed;
      }
      if (pending.length) {
        throw new Error(label + " 上传失败：" + pending.map((file) => file.name).join("、"));
      }
    }
    return files.length;
  }
  function closeUploadDialog() {
    const dialog = currentDialog();
    if (dialog) clickText("button", "关闭", dialog);
  }
  function folderNames() {
    const names = /* @__PURE__ */ new Set();
    for (const li of all("li")) {
      const text = ownText(li);
      if (text) names.add(text);
    }
    for (const row of all("table tr")) {
      for (const cell of all("td, th", row)) {
        const text = textOf(cell);
        if (text && text.length <= 40 && !/移动到|删除|复制链接|更多操作/.test(text)) names.add(text);
      }
    }
    return Array.from(names);
  }
  function ownText(el) {
    if (!el) return "";
    try {
      const clone = el.cloneNode(true);
      for (const child of clone.querySelectorAll("ul, li")) child.remove();
      return textOf(clone);
    } catch (_) {
      return textOf(el);
    }
  }
  function isRendered(el) {
    if (!isVisible(el)) return false;
    try {
      const rect = el.getBoundingClientRect();
      const viewport = ROOT && ROOT.innerHeight || 800;
      return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < viewport;
    } catch (_) {
      return false;
    }
  }
  function folderNode(name, root) {
    const scope = root || doc();
    const hit = (el) => textOf(el) === name || ownText(el) === name;
    const matches = [
      ...all(".d-virtual-tree-node-title", scope),
      ...all(".d-virtual-tree-node-leaf", scope),
      ...all("li", scope)
    ].filter(hit);
    const rendered = matches.find(isRendered);
    if (rendered) return rendered;
    return matches.find((el) => {
      try {
        const rect = el.getBoundingClientRect();
        if (rect.top < -500 || rect.bottom < 0) return false;
        const view = el.closest && el.closest(".vue-recycle-scroller__item-view");
        if (view && /-9999/.test(String(getComputedStyle(view).transform || ""))) return false;
        return true;
      } catch (_) {
        return false;
      }
    }) || null;
  }
  function selectedFolderTexts(dialog) {
    const d = pickerRoot() || dialog;
    if (!d) return [];
    return all(".d-virtual-tree-node-selected", d).filter(isRendered).map(textOf);
  }
  function buildFolderPath(folderName, st) {
    const year = st && st.yearFolderName;
    const month = st && st.monthFolderName;
    if (month && /^\d{4}-\d{2}$/.test(month)) return [month.slice(0, 4), month.slice(5, 7), folderName];
    if (year && month) return [year, month, folderName];
    if (month) return [month, folderName];
    return [folderName];
  }
  function folderPath(folderName) {
    return buildFolderPath(folderName, state);
  }
  async function enterSpaceFolder(names) {
    for (const name of names) {
      const folder = await waitFor(() => folderNode(name), 6e4);
      if (!folder) throw new Error("找不到文件夹：" + name);
      clickElement(folder);
      await pace();
    }
  }
  function hasDuplicateFolderError() {
    const dialog = currentDialog();
    const text = dialog ? textOf(dialog) : "";
    return /已存在|重复|同名|创建失败/.test(text);
  }
  async function ensureSpaceFolder(name) {
    const existing = await waitFor(() => folderNode(name), 3e4);
    if (existing) {
      clickElement(existing);
      await pace();
      return;
    }
    await clickTextWhenReady("button", "新建文件夹");
    const input = await waitFor(() => all('input[placeholder="请输入文件夹名"]')[0], 3e4);
    if (!input) throw new Error("新建文件夹弹窗未出现");
    setInputValue(input, name);
    await pace();
    const dialog = currentDialog();
    if (!clickText("button", "确定", dialog)) throw new Error("无法确认新建文件夹");
    await delay(1200);
    const folder = await waitFor(() => folderNode(name), 3e4);
    if (!folder) throw new Error("无法创建文件夹：" + name);
    clickElement(folder);
    await pace();
  }
  async function tryReuseUpload() {
    const goodsId = cacheableGoodsId();
    if (!goodsId) return null;
    const record = await readUploadCache(goodsId);
    if (!record) return null;
    if (record.fingerprint !== uploadFingerprint()) {
      appendLog("图片条目与上次不同，重新上传");
      return null;
    }
    let yearName = record.yearFolderName || "";
    let monthName = record.monthFolderName || "";
    if (/^\d{4}-\d{2}$/.test(monthName)) {
      yearName = monthName.slice(0, 4);
      monthName = monthName.slice(5, 7);
    }
    if (!monthName) return null;
    appendLog("发现该商品上次已上传的图片，检查文件夹是否还在…");
    const yearNode = await waitFor(() => folderNode(yearName), 8e3);
    if (!yearNode) {
      appendLog("上次的文件夹已不存在，重新上传");
      return null;
    }
    clickElement(yearNode);
    await pace();
    const monthNode = await waitFor(() => folderNode(monthName), 5e3);
    if (!monthNode) {
      appendLog("上次的文件夹已不存在，重新上传");
      return null;
    }
    clickElement(monthNode);
    await pace();
    const folder = await waitFor(() => folderNode(record.folderName), 5e3);
    if (!folder) {
      appendLog("上次的文件夹已不存在，重新上传");
      return null;
    }
    clickElement(folder);
    await pace();
    const uploaded = record.uploaded && typeof record.uploaded === "object" ? Object.assign({}, record.uploaded) : {};
    await saveState({
      folderName: record.folderName,
      yearFolderName: yearName,
      monthFolderName: monthName,
      uploaded
    });
    const skuNeeded = (payload.skus || []).some((item) => item && item.url);
    const complete = !!uploaded.main && !!uploaded.detail && (!skuNeeded || !!uploaded.sku);
    if (complete) {
      appendLog("复用上次已上传的图片：" + yearName + "/" + monthName + "/" + record.folderName);
      setStatus("复用上次已上传的图片，跳过上传");
      await saveState({ step: "create" });
      await pace();
      ROOT.location.assign(ARK_CREATE_URL);
      return "create";
    }
    appendLog("复用上次的文件夹，只补传剩余分组");
    await saveState({ step: "upload" });
    return "upload";
  }
  async function stepFolder() {
    setStatus("正在创建图片文件夹…");
    paddle();
    const reused = await tryReuseUpload();
    if (reused) return reused;
    const baseTitle = payload.title;
    let yearName = state && state.yearFolderName || buildYearFolderName(/* @__PURE__ */ new Date());
    let monthName = state && state.monthFolderName || buildMonthFolderName(/* @__PURE__ */ new Date());
    if (/^\d{4}-\d{2}$/.test(monthName)) {
      yearName = monthName.slice(0, 4);
      monthName = monthName.slice(5, 7);
    }
    await ensureSpaceFolder(yearName);
    await ensureSpaceFolder(monthName);
    let folderName = TEST_UNIQUE_FOLDER ? buildTestFolderName(baseTitle, /* @__PURE__ */ new Date()) : buildFolderName(baseTitle, folderNames().includes(baseTitle), /* @__PURE__ */ new Date());
    let created = false;
    for (let attempt = 0; attempt < 2 && !created; attempt += 1) {
      await clickTextWhenReady("button", "新建文件夹");
      const input = await waitFor(() => all('input[placeholder="请输入文件夹名"]')[0], 3e4);
      if (!input) throw new Error("新建文件夹弹窗未出现");
      setInputValue(input, folderName);
      await pace();
      const dialog = currentDialog();
      if (!clickText("button", "确定", dialog)) throw new Error("无法确认新建文件夹");
      await delay(1200);
      if (hasDuplicateFolderError()) {
        appendLog("文件夹重名，改用带时间戳的名称重试");
        folderName = buildFolderName(baseTitle, true, /* @__PURE__ */ new Date());
        const cancel = currentDialog();
        if (cancel) clickText("button", "取消", cancel);
        await delay(400);
        continue;
      }
      created = await waitFor(() => folderNames().includes(folderName), 3e4, 200);
    }
    if (!created) throw new Error("无法创建文件夹（可能重名）");
    await saveState({ step: "upload", folderName, monthFolderName: monthName, yearFolderName: yearName, uploaded: {} });
    await rememberUpload();
    appendLog("文件夹：" + yearName + "/" + monthName + "/" + folderName);
    return "upload";
  }
  async function uploadGroup(folderName, urls, prefix, label) {
    if (!urls || !urls.length) return 0;
    setStatus("正在上传" + label + "…");
    const section = prefix === SKU_PREFIX ? "sku" : prefix === DETAIL_PREFIX ? "detail" : "main";
    await enterSpaceFolder(folderPath(folderName));
    await clickTextWhenReady("button", "上传本地图片");
    const fetched = [];
    for (let i = 0; i < urls.length; i += 1) {
      const file = await fetchFile(urls[i], section);
      if (file) fetched.push(file);
      if ((i + 1) % 5 === 0) await pace();
    }
    if (!fetched.length) {
      closeUploadDialog();
      throw new Error(label + " 图片全部下载失败");
    }
    let files = fetched;
    if (section === "detail") {
      files = [];
      let stitched = 0;
      for (const group of planDetailImageGroups(fetched)) {
        if (group.length === 1) {
          files.push(fetched[group[0]]);
          continue;
        }
        const merged = await stitchDetailImages(group.map((index) => fetched[index]), ROOT);
        if (merged) {
          const limited = await limitImageBytes(merged.bytes, "detail");
          files.push(limited ? { bytes: limited.bytes, ext: limited.ext, type: limited.type, width: merged.width, height: merged.height } : { bytes: merged.bytes, ext: "png", type: "image/png", width: merged.width, height: merged.height });
          stitched += 1;
        } else {
          for (const index of group) files.push(fetched[index]);
        }
      }
      appendLog("详情图拼接 " + stitched + " 组");
    }
    files = files.map((file, index) => Object.assign({}, file, {
      name: prefix + pad22(index + 1) + "." + file.ext
    }));
    appendLog(label + " 待上传 " + files.length + " 张，首张 " + files[0].name + " " + files[0].bytes.length + "B");
    await uploadFilesToSite(files, label, folderName);
    await pace();
    closeUploadDialog();
    appendLog(label + " 上传 " + files.length + " 张");
    return files.length;
  }
  async function stepUpload() {
    const folderName = state.folderName || buildFolderName(payload.title, false, /* @__PURE__ */ new Date());
    let uploaded = state.uploaded && typeof state.uploaded === "object" ? Object.assign({}, state.uploaded) : {};
    setStatus("正在把图片存入文件夹…");
    if (!uploaded.main) {
      await uploadGroup(folderName, payload.images.main, MAIN_PREFIX, "主图");
      uploaded = Object.assign({}, uploaded, { main: true });
      await saveState({ uploaded });
      await rememberUpload();
    }
    if (!uploaded.detail) {
      await uploadGroup(folderName, payload.images.detail, DETAIL_PREFIX, "详情图");
      uploaded = Object.assign({}, uploaded, { detail: true });
      await saveState({ uploaded });
      await rememberUpload();
    }
    const skuUrls = (payload.skus || []).map((s) => s.url).filter(Boolean);
    if (skuUrls.length && !uploaded.sku) {
      await uploadGroup(folderName, skuUrls, SKU_PREFIX, "SKU 图");
      uploaded = Object.assign({}, uploaded, { sku: true });
      await saveState({ uploaded });
      await rememberUpload();
    }
    await saveState({ step: "create" });
    await rememberUpload();
    setStatus("图片已存入文件夹，正在打开商品发布页…");
    await pace();
    ROOT.location.assign(ARK_CREATE_URL);
    return "create";
  }
  function openImagePicker(triggerText, root) {
    return clickTextWhenReady("span", triggerText, 6e4, root, true);
  }
  async function scrollTreeToNode(name, scope, anchor) {
    const scroller = anchor && anchor.closest && anchor.closest(".vue-recycle-scroller") || (scope && scope.querySelector ? scope.querySelector(".vue-recycle-scroller") : null);
    if (!scroller) return null;
    scroller.scrollTop = 0;
    scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    await delay(300);
    for (let guard = 0; guard < 40; guard += 1) {
      const hit = folderNode(name, scope);
      if (hit) return hit;
      const before = scroller.scrollTop;
      scroller.scrollTop = Math.min(before + Math.max(60, scroller.clientHeight - 40), scroller.scrollHeight);
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
      await delay(350);
      if (scroller.scrollTop === before) break;
    }
    return folderNode(name, scope);
  }
  async function selectFolderInPicker(folderName) {
    const dialog = await waitFor(() => pickerRoot(), 6e4);
    if (!dialog) throw new Error("图片选择抽屉未出现");
    const visibleLayers = all('.d-drawer, [role="dialog"]').filter(isVisible).length;
    if (visibleLayers > 1) appendLog("检测到多个可见弹层（" + visibleLayers + "），按含文件夹树的首个处理");
    const rootTitle = folderNode("我的图片", dialog);
    const rootNode = rootTitle && rootTitle.closest ? rootTitle.closest(".d-virtual-tree-node") : null;
    const rootSwitcher = rootNode ? rootNode.querySelector(".d-tree-switcher-close") : null;
    if (rootSwitcher) {
      if (!await trustedClicks([rootSwitcher])) clickElement(rootSwitcher);
      await delay(800);
    }
    let anchor = null;
    const path = folderPath(folderName);
    for (let index = 0; index < path.length; index += 1) {
      const name = path[index];
      let folder = await waitFor(() => folderNode(name, dialog), 8e3, 250);
      if (!folder) folder = await scrollTreeToNode(name, dialog, anchor);
      if (!folder) throw new Error("图片抽屉里找不到文件夹：" + name);
      const inFolder = () => selectedFolderTexts(dialog).some((text) => {
        const parts = String(text || "").split("/").map((part) => part.trim());
        return parts[parts.length - 1] === name || parts.includes(name);
      });
      if (!inFolder()) {
        for (let attempt = 0; attempt < 4 && !inFolder(); attempt += 1) {
          const current = folderNode(name, dialog) || await scrollTreeToNode(name, dialog, anchor);
          if (!current) {
            appendLog("未找到文件夹节点：" + name + "（第 " + (attempt + 1) + " 次）");
            continue;
          }
          let rectText = "";
          try {
            const r = current.getBoundingClientRect();
            rectText = [r.left, r.top, r.width, r.height].map(Math.round).join(",");
          } catch (_) {
          }
          const clicked = await trustedClicks([current]);
          appendLog("进入文件夹 " + name + "（第 " + (attempt + 1) + " 次）：rect=" + rectText + " 可信点击=" + (clicked ? "ok" : "fail") + " 已选=" + (selectedFolderTexts(dialog).join("|") || "无"));
          if (!clicked) clickElement(current);
          if (await waitFor(inFolder, 3e3, 200)) break;
          const title = current.querySelector(".d-virtual-tree-node-title") || current;
          if (title !== current) {
            if (!await trustedClicks([title])) clickElement(title);
            if (await waitFor(inFolder, 3e3, 200)) break;
          }
        }
        if (!inFolder()) throw new Error("未能进入图片文件夹：" + name);
      }
      anchor = folderNode(name, dialog) || folder;
      if (index < path.length - 1) {
        const node = anchor.closest ? anchor.closest(".d-virtual-tree-node") : null;
        const switcher = node ? node.querySelector(".d-tree-switcher-close") : null;
        if (switcher) {
          if (!await trustedClicks([switcher])) clickElement(switcher);
          await delay(800);
        }
      }
      await pace();
    }
    return dialog;
  }
  async function selectImagesByPrefix(prefix, count, dialog) {
    const cards = await waitFor(() => {
      const d = pickerRoot() || dialog;
      const found = all(".material-image-card", d).filter((card) => {
        const img = card.querySelector("img.card-image");
        return img && String(img.getAttribute("alt") || "").startsWith(prefix);
      });
      return found.length ? found : null;
    }, 3e4, 200) || [];
    const byOrdinal = /* @__PURE__ */ new Map();
    for (const card of cards) {
      const alt = String(card.querySelector("img.card-image").getAttribute("alt") || "");
      const match = alt.match(/_(\d+)\./);
      const ordinal = match ? match[1] : null;
      if (ordinal && !byOrdinal.has(ordinal)) byOrdinal.set(ordinal, card);
    }
    const chosenAlts = Array.from(byOrdinal.entries()).sort((a, b) => a[0].localeCompare(b[0])).slice(0, Math.max(0, count)).map((entry) => String(entry[1].querySelector("img.card-image").getAttribute("alt") || ""));
    for (const alt of chosenAlts) {
      const card = await waitFor(() => {
        const d = pickerRoot() || dialog;
        return all(".material-image-card", d).find((c) => c.querySelector("img.card-image")?.getAttribute("alt") === alt) || null;
      }, 8e3, 150);
      if (!card) continue;
      if (!await trustedClicks([card])) clickElement(card);
      await delay(150);
    }
    return chosenAlts.length;
  }
  async function confirmPicker(dialog) {
    const confirm = await waitFor(() => {
      const d = pickerRoot() || dialog;
      return findByText("button", "确认", d);
    }, 3e4);
    if (!confirm) throw new Error("图片抽屉无确认按钮");
    clickElement(confirm);
    await waitFor(() => pickerRoot() ? null : true, 5e3, 150);
  }
  async function stepCreate() {
    setStatus("正在上传商品主图…");
    await openImagePicker("上传图片");
    const dialog = await selectFolderInPicker(state.folderName);
    const selected = await selectImagesByPrefix(MAIN_PREFIX, payload.images.main.length, dialog);
    if (!selected) throw new Error("没有选中任何主图");
    await confirmPicker(dialog);
    await pace();
    const titleInput = await waitFor(() => all('input[placeholder^="系统已自动在商品标题前拼接"]')[0], 6e4);
    if (!titleInput) throw new Error("找不到商品标题输入框");
    let classified = false;
    for (let attempt = 0; attempt < 5 && !classified; attempt += 1) {
      if (attempt) appendLog("重新触发明细类目识别（" + attempt + "）");
      try {
        titleInput.focus();
      } catch (_) {
      }
      await delay(200);
      setInputValue(titleInput, payload.title);
      await pace();
      try {
        titleInput.blur();
      } catch (_) {
      }
      classified = await waitFor(() => textOf(doc().body).includes("已选类目"), 25e3, 400);
    }
    if (!classified) throw new Error("商品类目未自动生成");
    await pace();
    await waitForUserConfirm("已识别类目，请核对无误后点击「类目无误，继续下一步」");
    await clickTextWhenReady("button", "信息已确认，下一步", 6e4);
    await saveState({ step: "detail" });
    setStatus("已提交第一步，正在处理图文信息…");
    return "detail";
  }
  function findRemoveControl(field) {
    const items = all(".trigger-opera__item").filter(isVisible);
    const hit = items.find((el) => textOf(el) === "删除") || items.find((el) => textOf(el).includes("删除"));
    if (hit) return hit;
    return all('button, [role="button"], li, span', doc().body).filter((el) => isVisible(el) && !el.closest("#" + PANEL_ID)).find((el) => el.children.length <= 1 && (textOf(el) === "删除" || textOf(el) === "移除" || /删除|移除|delete/i.test(el.getAttribute("aria-label") || ""))) || null;
  }
  async function deleteAllDetailImages() {
    let field = await waitFor(() => all('[data-create-field="详情页图片"]')[0], 6e4);
    if (!field) throw new Error("找不到详情页图片区域");
    await waitFor(() => all("img", field).length > 0, 6e4, 300);
    const uploading = () => all(".upload-trigger", field).some((card) => textOf(card).includes("上传中"));
    await waitFor(() => !uploading(), 12e4, 500);
    await delay(2e3);
    let guard = 0;
    while (guard++ < 60) {
      field = all('[data-create-field="详情页图片"]')[0] || field;
      const cards = all(".upload-trigger", field).filter((card) => card.querySelector("img"));
      if (!cards.length) break;
      try {
        cards[0].scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      } catch (_) {
        try {
          cards[0].scrollIntoView();
        } catch (_2) {
        }
      }
      await delay(500);
      let remove = null;
      for (let attempt = 0; attempt < 5 && !remove; attempt += 1) {
        await trustedHover(cards[0]);
        try {
          cards[0].dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
          cards[0].dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
        } catch (_) {
        }
        await delay(300);
        remove = findRemoveControl(field);
      }
      if (!remove) {
        appendLog("详情图删除控件未出现，停止删除");
        break;
      }
      const before = cards.length;
      const clicked = await trustedClicks([remove], false);
      if (!clicked) clickElement(remove);
      const removed = await waitFor(
        () => all(".upload-trigger", field).filter((card) => card.querySelector("img")).length < before,
        6e3,
        200
      );
      if (!removed) {
        appendLog("详情图删除未生效，停止删除");
        break;
      }
    }
  }
  async function openDetailPicker() {
    const field = all('[data-create-field="详情页图片"]')[0];
    if (!field) throw new Error("找不到详情页图片区域");
    const triggers = all(".upload-trigger", field);
    const trigger = triggers.find((t) => textOf(t).includes("上传图片")) || triggers[triggers.length - 1];
    if (!trigger) throw new Error("详情页图片没有上传入口");
    const leaf = all("*", trigger).find((el) => !el.children.length && textOf(el).includes("上传图片"));
    clickWithMouseEvents(leaf || trigger);
    const dialog = await waitFor(() => {
      const d = pickerRoot();
      return d && d.querySelector(".d-virtual-tree-node") ? d : null;
    }, 6e4);
    if (!dialog) throw new Error("图片抽屉未出现");
    return dialog;
  }
  function findCardByName(dialog, name) {
    const scopes = [pickerRoot(), dialog].filter(Boolean);
    for (const d of scopes) {
      const card = all(".material-image-card", d).find((el) => {
        const img = el.querySelector("img.card-image");
        return img && String(img.getAttribute("alt") || "") === name;
      });
      if (card) return card;
    }
    return null;
  }
  async function addSharedDetailImage() {
    setStatus("正在添加共用详情图…");
    const dialog = await openDetailPicker();
    const atRoot = () => selectedFolderTexts(dialog).some((text) => text.includes("我的图片"));
    const selectedText = () => selectedFolderTexts(dialog).join(" / ").slice(0, 60);
    let card = null;
    let rootY = null;
    for (let attempt = 0; attempt < 6 && !card; attempt += 1) {
      card = findCardByName(dialog, SHARED_DETAIL_NAME);
      if (card) break;
      if (!atRoot()) {
        for (const tip of all(".d-popover-tooltip")) {
          try {
            tip.style.pointerEvents = "none";
          } catch (_) {
          }
        }
        const rootNode = folderNode("我的图片", dialog);
        if (rootNode) {
          try {
            rootY = Math.round(rootNode.getBoundingClientRect().top);
          } catch (_) {
          }
          if (!await trustedClicks([rootNode])) clickElement(rootNode);
          await waitFor(atRoot, 4e3, 200);
        }
      }
      await delay(2e3);
    }
    if (!card) {
      const cardCount = all(".material-image-card", dialog).length;
      appendLog("根目录未找到共用详情图 " + SHARED_DETAIL_NAME + "（选中 " + selectedText() + "，根节点 y=" + rootY + "，卡片数=" + cardCount + "），跳过");
      const cancel = findByText("button", "取消", dialog);
      if (cancel) clickElement(cancel);
      await waitFor(() => pickerRoot() ? null : true, 4e3, 150);
      await delay(200);
      return false;
    }
    if (!await trustedClicks([card])) clickElement(card);
    await delay(200);
    await confirmPicker(dialog);
    await pace();
    return true;
  }
  async function stepDetail() {
    setStatus("正在清理默认详情图…");
    await deleteAllDetailImages();
    await addSharedDetailImage();
    if (payload.images.detail.length) {
      setStatus("正在上传详情图…");
      await openDetailPicker();
      const dialog = await selectFolderInPicker(state.folderName);
      const selected = await selectImagesByPrefix(DETAIL_PREFIX, payload.images.detail.length, dialog);
      if (!selected) throw new Error("没有选中任何详情图");
      await confirmPicker(dialog);
    }
    await saveState({ step: "specs" });
    return "specs";
  }
  async function stepSpecs() {
    setStatus("正在设置 SKU 规格图…");
    if (!payload.skus || !payload.skus.length) {
      await saveState({ step: "pricing" });
      return "pricing";
    }
    await clickTextWhenReady("span", "批量设置规格图", 6e4);
    const dialog = await selectFolderInPicker(state.folderName);
    const selected = await selectImagesByPrefix(SKU_PREFIX, payload.skus.length, dialog);
    if (!selected) throw new Error("没有选中任何 SKU 图");
    await confirmPicker(dialog);
    const match = await waitFor(() => all('[role="dialog"], .d-drawer').find((d) => isVisible(d) && textOf(d).includes("规格图匹配")) || null, 6e4);
    if (!match) throw new Error("规格图匹配弹窗未出现");
    const inputs = all('input[placeholder^="请输入规格值"]', match);
    for (let i = 0; i < inputs.length && i < payload.skus.length; i += 1) {
      setInputValue(inputs[i], payload.skus[i].name);
      await delay(80);
    }
    await pace();
    if (!clickText("button", "确认", match)) throw new Error("无法确认规格图匹配");
    await addExtraSpecGroups();
    await saveState({ step: "pricing" });
    return "pricing";
  }
  async function addExtraSpecGroups() {
    const groups = (payload.specs || []).filter((g) => !/颜色分类|颜色/.test(g.name));
    if (!groups.length) return;
    const fields = all('[data-create-field="商品规格"]');
    const field = fields.find((f) => textOf(f).includes("添加规格类型")) || fields[0];
    if (!field) return;
    for (const group of groups) {
      const boxes = all(".d-checkbox-main-label", field);
      const boxTexts = boxes.map(textOf);
      const optionName = matchArkSpecType(group.name, boxTexts);
      const box = optionName ? boxes[boxTexts.indexOf(optionName)] : null;
      if (!box) {
        appendLog("找不到规格类型复选框：" + group.name);
        continue;
      }
      const checked = () => {
        const sim = box.querySelector(".d-checkbox-simulator");
        return Boolean(sim && !sim.classList.contains("unchecked"));
      };
      if (!checked()) {
        const inner = all("*", box).find((el) => !el.children.length && textOf(el) === optionName);
        const candidates = [box, box.querySelector(".d-checkbox-simulator"), inner].filter(Boolean);
        for (const target of candidates) {
          if (!await trustedClicks([target])) clickWithMouseEvents(target);
          await delay(600);
          if (checked()) break;
        }
        if (!checked()) {
          appendLog("规格类型勾选失败：" + group.name + " → " + optionName);
          continue;
        }
        await pace();
      }
      appendLog("已勾选规格类型：" + group.name + (optionName === group.name ? "" : " → " + optionName));
      const titles = all("*", field).filter((el) => !el.children.length && textOf(el) === optionName && !el.closest(".d-checkbox-main-label"));
      let root = null;
      for (let i = titles.length - 1; i >= 0 && !root; i -= 1) {
        let candidate = titles[i].parentElement;
        while (candidate && candidate !== field && !all('input[placeholder^="请选择或输入自定义规格值"]', candidate).length) {
          candidate = candidate.parentElement;
        }
        if (candidate && candidate !== field) root = candidate;
      }
      if (!root) {
        appendLog("规格值输入区未出现：" + optionName);
        continue;
      }
      for (const value of group.values) {
        const inputs = all('input[placeholder^="请选择或输入自定义规格值"]', root);
        const input = inputs[inputs.length - 1];
        if (!input) break;
        input.focus();
        setInputValue(input, value);
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        await delay(350);
      }
      await pace();
    }
  }
  async function fillPriceTable() {
    const priceField = await waitFor(() => all('[data-create-field="价格及库存"]')[0], 6e4);
    if (!priceField) throw new Error("找不到价格及库存区域");
    const tables = all("table", priceField);
    const headerTable = tables.find((t) => all("th", t).length) || tables[0];
    await waitFor(() => tables.find((t) => all("tbody tr", t).length) || headerTable, 6e4);
    const colFor = (row) => {
      const cells = all("td", row);
      const fixed = cells.filter((c) => /d-table__cell--fixed-left/.test(String(c.className || ""))).length;
      return { cells, price: fixed, stock: fixed + 1, market: fixed + 2 };
    };
    const commonPrice = payload.skus[0] && payload.skus[0].price || payload.fallbackPrice || "";
    const priceMap = payload.priceMap || {};
    const sizeValues = /* @__PURE__ */ new Set();
    for (const group of payload.specs || []) {
      if (/颜色|color/i.test(group.name || "")) continue;
      for (const value of group.values || []) {
        sizeValues.add(String(value));
        const short = shortSpecValue(value);
        if (short) sizeValues.add(short);
      }
    }
    const colorNames = (payload.skus || []).map((s) => String(s.name || "")).filter(Boolean);
    let lastColor = colorNames[0] || "";
    let rowCount = 0;
    const firstSize = (() => {
      for (const group of payload.specs || []) {
        if (/颜色|color/i.test(group.name || "")) continue;
        return String((group.values || [])[0] || "");
      }
      return "";
    })();
    const specsOf = (row, index) => {
      const lines = [];
      for (const cell of all("td", row)) {
        const raw = typeof cell.innerText === "string" ? cell.innerText : String(cell.textContent || "");
        for (const part of raw.split("\n")) {
          const t = part.trim();
          if (t) lines.push(t);
        }
      }
      const color = lines.find((t) => colorNames.includes(t));
      if (color) lastColor = color;
      const nums = lines.filter((t) => /^\d+$/.test(t));
      const size = lines.find((t) => sizeValues.has(t)) || nums.find((t) => Number(t) > rowCount) || (index === 0 ? firstSize : "");
      return { color: lastColor, size };
    };
    for (let pass = 0; pass < 3; pass += 1) {
      let holder = (all("table", priceField).find((t) => all("tbody tr", t).length) || headerTable).parentElement;
      while (holder && holder !== priceField && !(holder.scrollHeight > holder.clientHeight + 20)) {
        holder = holder.parentElement;
      }
      if (holder && holder !== priceField) {
        holder.scrollTop = pass === 1 ? holder.scrollHeight : 0;
        await delay(300);
      }
      const current = all("table", priceField).find((t) => all("tbody tr", t).length) || headerTable;
      const rows = all("tbody tr", current);
      rowCount = rows.length;
      lastColor = colorNames[0] || "";
      if (!rows.length) {
        await delay(500);
        continue;
      }
      for (let i = 0; i < rows.length; i += 1) {
        const { cells, price, stock, market } = colFor(rows[i]);
        const { color, size } = specsOf(rows[i], i);
        const candidates = [color + "|" + size, size + "|" + color, color, size];
        let value = "";
        for (const key of candidates) {
          if (key && priceMap[key]) {
            value = priceMap[key];
            break;
          }
        }
        if (!value) value = commonPrice || payload.skus[i] && payload.skus[i].price || "";
        if (cells[price]) setInputValue(all("input", cells[price])[0], value);
        if (cells[stock]) setInputValue(all("input", cells[stock])[0], DEFAULT_INVENTORY);
        if (cells[market]) setInputValue(all("input", cells[market])[0], "");
      }
      await delay(400);
      const filled = rows.every((row) => {
        const { cells, price, stock } = colFor(row);
        const p = cells[price] ? all("input", cells[price])[0] : null;
        const s = cells[stock] ? all("input", cells[stock])[0] : null;
        return Boolean(p && p.value && s && s.value);
      });
      if (filled) break;
    }
  }
  async function stepPricing() {
    setStatus("正在填写价格与库存…");
    const logistics = all('[data-create-field="物流模板"] .d-select')[0];
    if (logistics && !/测试专用|内贸/.test(textOf(logistics))) {
      await pickOption(logistics, "");
      await pace();
    }
    await fillPriceTable();
    await pace();
    await saveState({ step: "service" });
    return "service";
  }
  async function stepService() {
    setStatus("正在设置运费模板与开售时间…");
    await clickTextWhenReady("span", "服务信息", 6e4);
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
    const savedNow = () => {
      const body = textOf(doc().body);
      return /草稿成功|保存成功|已保存草稿/.test(body) || /\/app-item\/good\/edit\/|\/app-item\/list\/draft/.test(String(ROOT.location && ROOT.location.href || ""));
    };
    const invalidNow = () => /错误项|项必填|请输入售价/.test(textOf(doc().body));
    let saved = savedNow();
    for (let round = 0; round < 3 && !saved; round += 1) {
      await fillPriceTable();
      await pace();
      const saveBtn = await waitFor(() => all("button").find((el) => textOf(el) === "保存草稿" && isVisible(el)) || null, 6e4);
      if (!saveBtn) throw new Error("找不到保存草稿按钮");
      for (const method of ["trusted", "mouse", "click"]) {
        if (savedNow()) break;
        if (method === "trusted") await trustedClicks([saveBtn]);
        else if (method === "mouse") clickWithMouseEvents(saveBtn);
        else clickElement(saveBtn);
        await waitFor(savedNow, 8e3, 300);
      }
      saved = savedNow() || await waitFor(savedNow, 15e3, 300);
      if (!saved && invalidNow()) appendLog("保存草稿仍提示必填项，重填价格后重试");
    }
    if (!saved) throw new Error("保存草稿未得到确认");
    appendLog("草稿已保存");
    await saveState({ step: "done" });
    setStatus("草稿已保存，自动上架完成（未提交，请人工核对后提交）");
    await clearRunState();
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
      payload = await readPayload();
      state = await readState();
      const updatedAt = Number(state && state.updatedAt) || 0;
      const path = String(ROOT.location && ROOT.location.pathname || "");
      const onListingRoute = path === "/app-system/pictureSpace" || path === "/app-item/good/create";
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
      let step = state.step || "folder";
      if (state.uploaded && Object.keys(state.uploaded).length) {
        appendLog("恢复进度：已上传 " + Object.keys(state.uploaded).join("/"));
      }
      const href = ROOT.location ? String(ROOT.location.href || "") : "";
      const pictureStep = step === "folder" || step === "upload";
      if (pictureStep && href.indexOf("/app-system/pictureSpace") < 0) {
        setStatus("正在跳转到图片空间…");
        ROOT.location.assign(ARK_PICTURE_SPACE_URL);
        return;
      }
      if (!pictureStep && href.indexOf("/app-item/good/create") < 0) {
        setStatus("正在跳转到商品发布页…");
        ROOT.location.assign(ARK_CREATE_URL);
        return;
      }
      if (!pictureStep && step !== "create" && !all('[data-create-field="详情页图片"]').length) {
        appendLog("发布页回到第一步，重新走一遍第一步");
        step = "create";
      }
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
  if (isTestMode()) {
    globalThis.__XHS_LISTING_TEST_API__ = { normalizeForUpload, buildFolderPath };
  }
  if (doc() && doc().readyState === "loading") {
    doc().addEventListener("DOMContentLoaded", () => {
      run();
    }, { once: true });
  } else {
    run();
  }
})();
