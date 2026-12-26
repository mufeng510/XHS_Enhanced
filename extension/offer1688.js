(() => {
  // src/lib/env.ts
  function getRoot() {
    return globalThis;
  }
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
  async function fetchText(url, options = {}) {
    const timeout = Number(options.timeout) > 0 ? Number(options.timeout) : 3e4;
    const response = await sendToBackground({
      url,
      method: options.method || "GET",
      headers: options.headers || {},
      data: options.data,
      timeout,
      responseType: "text"
    });
    if (!response) return { ok: false, status: 0, text: "", error: "network" };
    if (!response.ok) {
      return { ok: false, status: Number(response.status) || 0, text: "", error: response.error || "network" };
    }
    return {
      ok: true,
      status: Number(response.status) || 200,
      text: typeof response.text === "string" ? response.text : "",
      contentType: response.contentType || ""
    };
  }

  // src/lib/text.ts
  function normalizeSpace(value) {
    return String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  }

  // src/lib/zip.ts
  var MAX_ZIP_BYTES = 200 * 1024 * 1024;
  var LOCAL_HEADER_SIGNATURE = 67324752;
  var CENTRAL_SIGNATURE = 33639248;
  var EOCD_SIGNATURE = 101010256;
  var VERSION_NEEDED = 20;
  var FLAG_UTF8 = 2048;
  var METHOD_STORED = 0;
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
  function crc32(bytes) {
    const buf = bytes || new Uint8Array(0);
    let c = 4294967295;
    for (let i = 0; i < buf.length; i += 1) {
      c = CRC_TABLE[(c ^ buf[i]) & 255] ^ c >>> 8;
    }
    return (c ^ 4294967295) >>> 0;
  }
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
  function asValidDate(value) {
    const time = value && typeof value.getTime === "function" ? value.getTime() : NaN;
    return Number.isFinite(time) ? new Date(time) : /* @__PURE__ */ new Date();
  }
  function splitZipEntries(entries, maxBytes = MAX_ZIP_BYTES) {
    const limit = Number(maxBytes) > 0 ? Number(maxBytes) : MAX_ZIP_BYTES;
    const list = Array.isArray(entries) ? entries : [];
    const parts = [];
    let current = [];
    let currentBytes = 0;
    for (const entry of list) {
      const size = entry && entry.bytes ? entry.bytes.length : 0;
      if (current.length && currentBytes + size > limit) {
        parts.push(current);
        current = [];
        currentBytes = 0;
      }
      current.push(entry);
      currentBytes += size;
    }
    if (current.length) parts.push(current);
    return parts;
  }
  function dosDateTime(date) {
    const d = asValidDate(date);
    const year = Math.max(1980, d.getFullYear());
    const time = (d.getHours() & 31) << 11 | (d.getMinutes() & 63) << 5 | d.getSeconds() >>> 1 & 31;
    const day = (year - 1980 & 127) << 9 | (d.getMonth() + 1 & 15) << 5 | d.getDate() & 31;
    return { time, day };
  }
  function encodeName(name) {
    const value = String(name == null ? "" : name).replace(/\\/g, "/");
    return new TextEncoder().encode(value);
  }
  function buildZip(entries, options = {}) {
    const list = Array.isArray(entries) ? entries : [];
    const { time, day } = dosDateTime(options.now);
    const prepared = list.map((entry) => {
      const nameBytes = encodeName(entry && entry.name);
      const data = entry && entry.bytes instanceof Uint8Array ? entry.bytes : entry && entry.bytes ? new Uint8Array(entry.bytes) : new Uint8Array(0);
      return { nameBytes, data, crc: crc32(data), size: data.length };
    });
    let offset = 0;
    let centralBytes = 0;
    for (const item of prepared) {
      item.localOffset = offset;
      offset += 30 + item.nameBytes.length + item.size;
      if (offset > 4294967295) throw new RangeError("zip-too-large");
      centralBytes += 46 + item.nameBytes.length;
    }
    const eocdBytes = 22;
    const total = offset + centralBytes + eocdBytes;
    const out = new Uint8Array(total);
    const view = new DataView(out.buffer);
    let cursor = 0;
    for (const item of prepared) {
      view.setUint32(cursor, LOCAL_HEADER_SIGNATURE, true);
      view.setUint16(cursor + 4, VERSION_NEEDED, true);
      view.setUint16(cursor + 6, FLAG_UTF8, true);
      view.setUint16(cursor + 8, METHOD_STORED, true);
      view.setUint16(cursor + 10, time, true);
      view.setUint16(cursor + 12, day, true);
      view.setUint32(cursor + 14, item.crc, true);
      view.setUint32(cursor + 18, item.size, true);
      view.setUint32(cursor + 22, item.size, true);
      view.setUint16(cursor + 26, item.nameBytes.length, true);
      view.setUint16(cursor + 28, 0, true);
      cursor += 30;
      out.set(item.nameBytes, cursor);
      cursor += item.nameBytes.length;
      out.set(item.data, cursor);
      cursor += item.size;
    }
    const centralStart = cursor;
    for (const item of prepared) {
      view.setUint32(cursor, CENTRAL_SIGNATURE, true);
      view.setUint16(cursor + 4, VERSION_NEEDED, true);
      view.setUint16(cursor + 6, VERSION_NEEDED, true);
      view.setUint16(cursor + 8, FLAG_UTF8, true);
      view.setUint16(cursor + 10, METHOD_STORED, true);
      view.setUint16(cursor + 12, time, true);
      view.setUint16(cursor + 14, day, true);
      view.setUint32(cursor + 16, item.crc, true);
      view.setUint32(cursor + 20, item.size, true);
      view.setUint32(cursor + 24, item.size, true);
      view.setUint16(cursor + 28, item.nameBytes.length, true);
      view.setUint16(cursor + 30, 0, true);
      view.setUint16(cursor + 32, 0, true);
      view.setUint16(cursor + 34, 0, true);
      view.setUint16(cursor + 36, 0, true);
      view.setUint32(cursor + 38, 0, true);
      view.setUint32(cursor + 42, item.localOffset, true);
      cursor += 46;
      out.set(item.nameBytes, cursor);
      cursor += item.nameBytes.length;
    }
    view.setUint32(cursor, EOCD_SIGNATURE, true);
    view.setUint16(cursor + 4, 0, true);
    view.setUint16(cursor + 6, 0, true);
    view.setUint16(cursor + 8, prepared.length, true);
    view.setUint16(cursor + 10, prepared.length, true);
    view.setUint32(cursor + 12, centralBytes, true);
    view.setUint32(cursor + 16, centralStart, true);
    view.setUint16(cursor + 20, 0, true);
    return out;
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

  // src/lib/cover.ts
  function triggerCoverDownload(blob, filename) {
    const documentRef = globalThis.document;
    if (!blob || !documentRef || typeof globalThis.URL?.createObjectURL !== "function") return false;
    let objectUrl = "";
    try {
      objectUrl = globalThis.URL.createObjectURL(blob);
      const anchor = documentRef.createElement("a");
      anchor.href = objectUrl;
      anchor.download = filename || "xhs-cover.jpg";
      anchor.rel = "noopener";
      anchor.style.display = "none";
      (documentRef.body || documentRef.documentElement).appendChild(anchor);
      anchor.click();
      anchor.remove();
      return true;
    } catch (_) {
      return false;
    } finally {
      globalThis.setTimeout(() => {
        try {
          globalThis.URL.revokeObjectURL(objectUrl);
        } catch (_) {
        }
      }, 4e3);
    }
  }

  // src/lib/goods.ts
  var GOODS_SECTIONS = Object.freeze(["main", "detail", "sku", "other"]);
  var GOODS_SECTION_LABELS = Object.freeze({ main: "主图", detail: "详情图", sku: "SKU 图", other: "其它" });
  var GOODS_COMPRESS_MAX_BYTES = 3 * 1024 * 1024;
  var GOODS_DETAIL_COMPRESS_MAX_BYTES = 5 * 1024 * 1024;
  var JPEG_QUALITY_LADDER = Object.freeze([0.98, 0.95, 0.92, 0.88, 0.82, 0.75, 0.65, 0.55, 0.45]);
  var SCALE_DOWN_FACTOR = 0.85;
  var SCALE_DOWN_MIN = 0.35;
  function scaledDimensions(width, height, factor) {
    const f = Number(factor);
    const w = Math.max(1, Math.floor((Number(width) || 1) * (Number.isFinite(f) ? f : 1)));
    const h = Math.max(1, Math.floor((Number(height) || 1) * (Number.isFinite(f) ? f : 1)));
    return { width: w, height: h };
  }
  var GOODS_FORMAT_MODES = Object.freeze([
    { value: "png", label: "高清 PNG" },
    { value: "original", label: "原始格式" },
    { value: "jpeg", label: "JPEG q90" }
  ]);
  var GOODS_FORMAT_LABELS = Object.freeze({ png: "高清 PNG（imageView2/2/format/png）", original: "原始格式（不改写参数）", jpeg: "JPEG q90（imageView2/2/format/jpeg/q/90）" });

  // src/lib/goods-image.ts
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
  var ARK_PICTURE_SPACE_URL = "https://ark.xiaohongshu.com/app-system/pictureSpace";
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
  function listingStamp(now) {
    const date = now && typeof now.getTime === "function" && !Number.isNaN(now.getTime()) ? now : /* @__PURE__ */ new Date();
    return String(date.getFullYear()) + pad2(date.getMonth() + 1) + pad2(date.getDate()) + "_" + pad2(date.getHours()) + pad2(date.getMinutes());
  }

  // src/lib/offer1688.ts
  var MAX_IMAGE_BYTES = 3 * 1024 * 1024;
  var LISTING_MARKUP_FACTOR = 1.5;
  var OFFER_TITLE_MAX = 60;
  var CATEGORY_LABEL = {
    main: "主图",
    detail: "详情图",
    sku: "SKU图"
  };
  var ALLOWED_HOST_SUFFIX = "alicdn.com";
  var IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif)(?:\?.*)?$/i;
  function toHighResUrl(raw) {
    const s = (typeof raw === "string" ? raw : "").trim().replace(/&amp;/g, "&");
    if (!s) return null;
    let url;
    if (s.startsWith("//")) url = `https:${s}`;
    else if (/^https?:\/\//i.test(s)) url = s.replace(/^http:\/\//i, "https://");
    else if (/^img\//i.test(s)) url = `https://cbu01.alicdn.com/${s}`;
    else return null;
    url = url.replace(/[._](?:search|summ|\d{1,4}x\d{1,4}(?:q\d{1,2})?)(?=\.(?:jpe?g|png|webp|gif)(?:$|\?))/i, "");
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    if (parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    if (host !== ALLOWED_HOST_SUFFIX && !host.endsWith(`.${ALLOWED_HOST_SUFFIX}`)) return null;
    if (!IMAGE_EXT_RE.test(parsed.pathname)) return null;
    return parsed.href;
  }
  function dedupeUrls(urls) {
    return [...new Set((Array.isArray(urls) ? urls : []).filter((u) => typeof u === "string"))];
  }
  function extOf(url) {
    const m = /(\.(?:jpe?g|png|webp|gif))(?:[?#].*)?$/i.exec(String(url || ""));
    const ext = (m?.[1] ?? ".jpg").toUpperCase();
    return ext === ".JPEG" ? ".JPG" : ext;
  }
  function balancedJsonObject(text, start) {
    if (text[start] !== "{") return null;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < text.length; i += 1) {
      const c = text[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') {
        inStr = true;
        continue;
      }
      if (c === "{") depth += 1;
      else if (c === "}") {
        depth -= 1;
        if (depth === 0) return text.slice(start, i + 1);
      }
    }
    return null;
  }
  function parseDetailImages(text) {
    if (!text || typeof text !== "string") return [];
    let html = text;
    const marker = "offer_details";
    const markerIdx = text.indexOf(marker);
    if (markerIdx >= 0) {
      const eq = text.indexOf("=", markerIdx);
      if (eq >= 0) {
        const start = text.indexOf("{", eq);
        if (start >= 0) {
          const raw = balancedJsonObject(text, start);
          if (raw) {
            try {
              const parsed = JSON.parse(raw);
              if (typeof parsed.content === "string") html = parsed.content;
            } catch {
            }
          }
        }
      }
    }
    const out = [];
    const imgRe = /<img\b[^>]*>/gi;
    const attr = (tag, name) => {
      const m = new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, "i").exec(tag);
      return m?.[1];
    };
    for (const match of html.matchAll(imgRe)) {
      const tag = match[0] || "";
      const raw = attr(tag, "data-src") ?? attr(tag, "data-lazy-src") ?? attr(tag, "data-ks-lazyload") ?? attr(tag, "src");
      if (!raw || /placeholder|loading|1x1|blank/i.test(raw)) continue;
      const url = toHighResUrl(raw);
      if (url) out.push(url);
    }
    return dedupeUrls(out);
  }
  function buildOfferItems(payload) {
    const input = payload || {};
    const groups = [
      ["main", Array.isArray(input.main) ? input.main : []],
      ["detail", input.detailText ? parseDetailImages(input.detailText) : []],
      ["sku", Array.isArray(input.sku) ? input.sku : []]
    ];
    const items = [];
    for (const [category, urls] of groups) {
      const normalized = dedupeUrls(urls.map(toHighResUrl).filter((u) => u !== null));
      normalized.forEach((url, i) => {
        items.push({
          url,
          name: `${CATEGORY_LABEL[category]}${String(i + 1).padStart(2, "0")}${extOf(url)}`,
          category,
          index: i + 1
        });
      });
    }
    return items;
  }
  function needsCompression(size, category) {
    return category !== "detail" && Number(size) > MAX_IMAGE_BYTES;
  }
  function countDroppedUrls(payload) {
    const input = payload || {};
    return [...Array.isArray(input.main) ? input.main : [], ...Array.isArray(input.sku) ? input.sku : []].filter((u) => typeof u === "string" && u.trim().length > 0 && toHighResUrl(u) === null).length;
  }
  var SCRIPT_MARKERS = ["skuModel", "fullPathImageURI", "offer_details"];
  function asObject(value) {
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  }
  function pickPath(obj, path) {
    let cur = obj;
    for (const key of path) {
      const node = asObject(cur);
      if (!node) return void 0;
      cur = node[key];
    }
    return cur;
  }
  function collectMainImages(dataJson, offerDetail) {
    const out = [];
    const pushFrom = (list) => {
      if (!Array.isArray(list)) return;
      for (const item of list) {
        const o = asObject(item);
        if (!o) continue;
        const full = o.fullPathImageURI ?? o.imageURI;
        if (typeof full === "string" && full.trim()) out.push(full);
      }
    };
    pushFrom(pickPath(dataJson, ["images"]));
    pushFrom(pickPath(offerDetail, ["mainImageList"]));
    pushFrom(pickPath(offerDetail, ["imageList"]));
    return out;
  }
  function collectSkuProps(raw) {
    if (!Array.isArray(raw)) return [];
    const groups = [];
    for (const item of raw) {
      const o = asObject(item);
      const prop = normalizeSpace(o && o.prop);
      if (!o || !prop) continue;
      const values = [];
      for (const v of Array.isArray(o.value) ? o.value : []) {
        const vo = asObject(v);
        const name = normalizeSpace(vo && vo.name);
        if (!vo || !name) continue;
        values.push({ name, imageUrl: typeof vo.imageUrl === "string" ? vo.imageUrl : "" });
      }
      if (values.length) groups.push({ prop, value: values });
    }
    return groups;
  }
  function collectSkuInfoMap(raw) {
    const src = asObject(raw);
    if (!src) return {};
    const out = {};
    for (const [key, value] of Object.entries(src)) {
      const o = asObject(value);
      if (!o) continue;
      const price = typeof o.price === "string" || typeof o.price === "number" ? o.price : void 0;
      const discount = typeof o.discountPrice === "string" || typeof o.discountPrice === "number" ? o.discountPrice : void 0;
      if (price === void 0 && discount === void 0) continue;
      const entry = {};
      if (price !== void 0) entry.price = price;
      if (discount !== void 0) entry.discountPrice = discount;
      const stock = typeof o.canBookCount === "string" || typeof o.canBookCount === "number" ? o.canBookCount : void 0;
      if (stock !== void 0) entry.canBookCount = stock;
      out[key] = entry;
    }
    return out;
  }
  function candidateObjectStarts(text) {
    const starts = [];
    const seen = /* @__PURE__ */ new Set();
    const push = (index) => {
      if (index >= 0 && index < text.length && text[index] === "{" && !seen.has(index)) {
        seen.add(index);
        starts.push(index);
      }
    };
    for (let i = text.indexOf("="); i >= 0; i = text.indexOf("=", i + 1)) {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j += 1;
      push(j);
    }
    let m;
    const resultRe = /\{\s*"result"\s*:/g;
    while ((m = resultRe.exec(text)) !== null) push(m.index);
    const skuRe = /"skuModel"\s*:\s*\{/g;
    while ((m = skuRe.exec(text)) !== null) push(m.index + m[0].length - 1);
    return starts;
  }
  function absorbObject(obj, acc) {
    const dataJson = pickPath(obj, ["result", "data", "Root", "fields", "dataJson"]);
    const offerDetail = pickPath(obj, ["result", "global", "globalData", "model", "offerDetail"]);
    if (!acc.main.length) acc.main = collectMainImages(dataJson, offerDetail);
    if (!acc.skuProps.length) {
      acc.skuProps = collectSkuProps(
        pickPath(dataJson, ["skuModel", "skuProps"]) ?? pickPath(obj, ["result", "data", "skuModel", "skuProps"]) ?? pickPath(offerDetail, ["skuProps"]) ?? pickPath(obj, ["skuModel", "skuProps"]) ?? pickPath(obj, ["skuProps"])
      );
    }
    if (!Object.keys(acc.skuInfoMap).length) {
      acc.skuInfoMap = collectSkuInfoMap(
        pickPath(dataJson, ["skuModel", "skuInfoMap"]) ?? pickPath(obj, ["result", "data", "skuModel", "skuInfoMap"]) ?? pickPath(offerDetail, ["skuInfoMap"]) ?? pickPath(obj, ["skuModel", "skuInfoMap"]) ?? pickPath(obj, ["skuInfoMap"])
      );
    }
    if (!acc.detailUrl) {
      const url = pickPath(obj, ["result", "data", "description", "fields", "detailUrl"]);
      if (typeof url === "string" && /^https?:\/\//i.test(url.trim())) acc.detailUrl = url.trim();
    }
    if (!acc.title) {
      for (const path of [
        ["result", "data", "Root", "fields", "dataJson", "subject"],
        ["result", "data", "Root", "fields", "dataJson", "title"],
        ["result", "global", "globalData", "model", "offerDetail", "title"]
      ]) {
        const t = pickPath(obj, path);
        if (typeof t === "string" && normalizeSpace(t)) {
          acc.title = normalizeSpace(t);
          break;
        }
      }
    }
    if (!acc.offerId) {
      for (const path of [
        ["result", "data", "Root", "fields", "dataJson", "offerId"],
        ["result", "global", "globalData", "model", "offerDetail", "offerId"]
      ]) {
        const id = pickPath(obj, path);
        if (typeof id === "string" || typeof id === "number") {
          const s = String(id).trim();
          if (s) {
            acc.offerId = s;
            break;
          }
        }
      }
    }
  }
  function extractOfferData(scripts) {
    const acc = { title: "", main: [], skuProps: [], skuInfoMap: {}, droppedCount: 0 };
    for (const raw of Array.isArray(scripts) ? scripts : []) {
      if (typeof raw !== "string" || !raw) continue;
      if (!SCRIPT_MARKERS.some((marker) => raw.includes(marker))) continue;
      for (const start of candidateObjectStarts(raw)) {
        const balanced = balancedJsonObject(raw, start);
        if (!balanced) continue;
        let parsed;
        try {
          parsed = JSON.parse(balanced);
        } catch {
          continue;
        }
        const obj = asObject(parsed);
        if (obj) absorbObject(obj, acc);
      }
    }
    const skuUrls = [];
    for (const group of acc.skuProps) {
      for (const v of group.value) {
        if (v.imageUrl) skuUrls.push(v.imageUrl);
      }
    }
    acc.droppedCount = countDroppedUrls({ main: acc.main, sku: skuUrls });
    return acc;
  }
  var OFFER_PRICE_RE = /^\s*[¥￥]?\s*(\d+(?:\.\d+)?)\s*$/;
  function parseOfferPrice(value) {
    let n;
    if (typeof value === "number") n = value;
    else if (typeof value === "string") {
      const m = OFFER_PRICE_RE.exec(value);
      if (!m) return null;
      n = Number(m[1]);
    } else return null;
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  function applyMarkup(base, factor) {
    const n = parseOfferPrice(base);
    if (n === null) return "";
    const f = Number(factor);
    const mult = Number.isFinite(f) && f > 0 ? f : LISTING_MARKUP_FACTOR;
    return String(Math.round(n * mult * 100) / 100);
  }
  function knownValueNames(skuProps) {
    const names = [];
    for (const group of Array.isArray(skuProps) ? skuProps : []) {
      for (const v of Array.isArray(group && group.value) ? group.value : []) {
        const name = normalizeSpace(v && v.name);
        if (name) names.push(name);
      }
    }
    return Array.from(new Set(names)).sort((a, b) => b.length - a.length);
  }
  function segmentSpecAttrs(specAttrs, known) {
    const text = normalizeSpace(specAttrs);
    if (!text) return [];
    const values = [];
    let i = 0;
    let ok = true;
    while (i < text.length) {
      const hit = known.find((name) => text.startsWith(name, i));
      if (hit !== void 0) {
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
    return text.split(/[,，、]/).map((v) => v.trim()).filter(Boolean);
  }
  function buildOfferPriceMap(skuInfoMap, skuProps, factor) {
    const map = {};
    const info = skuInfoMap && typeof skuInfoMap === "object" ? skuInfoMap : {};
    const known = knownValueNames(skuProps);
    for (const [specAttrs, entry] of Object.entries(info)) {
      const price = applyMarkup(entry && entry.discountPrice, factor) || applyMarkup(entry && entry.price, factor);
      if (!price) continue;
      const values = segmentSpecAttrs(specAttrs, known);
      if (!values.length) continue;
      const put = (key) => {
        if (key && !map[key]) map[key] = price;
      };
      put(values.slice().sort().join("|"));
      put(values.join("|"));
      for (const v of values) put(v);
    }
    return map;
  }
  function buildOfferTitle(raw) {
    const text = normalizeSpace(raw || "").replace(/ - 阿里巴巴$/, "");
    const chars = Array.from(text);
    return chars.length > OFFER_TITLE_MAX ? chars.slice(0, OFFER_TITLE_MAX).join("") : text;
  }
  function minBasePrice(skuInfoMap) {
    let min = null;
    for (const entry of Object.values(skuInfoMap || {})) {
      const base = parseOfferPrice(entry && entry.discountPrice) ?? parseOfferPrice(entry && entry.price);
      if (base === null) continue;
      if (min === null || base < min) min = base;
    }
    return min;
  }
  function buildOfferListingPayload(input) {
    const src = input || {};
    const emptyExtract = { title: "", main: [], skuProps: [], skuInfoMap: {}, droppedCount: 0 };
    const extract = src.extract && typeof src.extract === "object" ? src.extract : emptyExtract;
    const factor = src.markupFactor;
    const priceMap = buildOfferPriceMap(extract.skuInfoMap, extract.skuProps, factor);
    const minBase = minBasePrice(extract.skuInfoMap);
    const fallbackPrice = minBase === null ? "" : applyMarkup(minBase, factor);
    const imageDim = extract.skuProps.find((group) => (Array.isArray(group.value) ? group.value : []).some((v) => v && typeof v.imageUrl === "string" && v.imageUrl.trim().length > 0));
    const skus = imageDim ? imageDim.value.map((v) => {
      const name = normalizeSpace(v && v.name);
      return {
        name,
        url: toHighResUrl(v && v.imageUrl) || "",
        price: priceMap[name] || fallbackPrice
      };
    }).filter((sku) => sku.name && sku.url) : [];
    const titleSource = normalizeSpace(src.title || "") ? src.title : extract.title;
    return {
      title: buildOfferTitle(titleSource),
      goodsId: String(src.offerId || extract.offerId || ""),
      pageUrl: String(src.pageUrl || ""),
      images: {
        main: dedupeUrls(extract.main.map((u) => toHighResUrl(u)).filter((u) => u !== null)),
        detail: parseDetailImages(typeof src.detailText === "string" ? src.detailText : "")
      },
      skus,
      fallbackPrice,
      priceMap,
      // 1688 没有 XHS 的 /toc/variant 签名接口，价格全部来自 skuInfoMap，无原始响应体可存。
      variantBody: "",
      specs: extract.skuProps.map((group) => ({
        name: normalizeSpace(group && group.prop),
        values: (Array.isArray(group && group.value) ? group.value : []).map((v) => normalizeSpace(v && v.name)).filter(Boolean)
      })).filter((group) => group.name && group.values.length),
      capturedAt: Date.now()
    };
  }
  function buildOfferZipFileName(now, title) {
    const safe = sanitizeFileName(title || "", "商品", 60);
    return `1688_${safe}-${listingStamp(now)}.zip`;
  }

  // src/content/offer1688.ts
  var ROOT = getRoot();
  var PANEL_ID = "xhs-enhanced-offer-panel";
  var STYLE_ID = "xhs-enhanced-offer-style";
  var COLLAPSE_ID = "xhs-enhanced-offer-collapse";
  var DOWNLOAD_BUTTON_ID = "xhs-enhanced-offer-download";
  var AUTO_LIST_ID = "xhs-enhanced-offer-auto-list";
  var COUNT_ID = "xhs-enhanced-offer-count";
  var STATUS_ID = "xhs-enhanced-offer-status";
  var COLLAPSED_CLASS = "xhs-enhanced-offer-collapsed";
  var TITLE_TEXT = "1688 铺货助手";
  var COUNT_EMPTY = "未采集到商品数据";
  var COUNT_NONE = "未发现 1688 商品图片";
  var OFFER_PATH_RE = /(?:^|\/)offer\/(\d+)\.html?/i;
  var panel = null;
  var countNode = null;
  var statusNode = null;
  var downloadButton = null;
  var autoListButton = null;
  var collapseButton = null;
  var panelCollapsed = false;
  var inFlight = false;
  var offerExtract = { title: "", main: [], skuProps: [], skuInfoMap: {}, droppedCount: 0 };
  var offerId = "";
  var detailText = "";
  var detailTextFailed = false;
  var testRouteProvider = null;
  var bootedPathname = "";
  function setStatus(message) {
    if (statusNode && statusNode.isConnected) statusNode.textContent = message || "";
  }
  function setBusy(busy) {
    inFlight = busy;
    if (downloadButton) downloadButton.disabled = busy;
    if (downloadButton) downloadButton.textContent = busy ? "下载中…" : "下载铺货资料";
    if (autoListButton) autoListButton.disabled = busy;
  }
  function applyCollapsedState() {
    if (!panel || !panel.isConnected) return;
    panel.classList.toggle(COLLAPSED_CLASS, panelCollapsed);
    if (collapseButton) {
      collapseButton.textContent = panelCollapsed ? "＋" : "−";
      collapseButton.title = panelCollapsed ? "展开面板" : "收起面板";
      collapseButton.setAttribute("aria-label", panelCollapsed ? "展开面板" : "收起面板");
      collapseButton.setAttribute("aria-expanded", String(!panelCollapsed));
    }
  }
  function onToggleCollapse() {
    panelCollapsed = !panelCollapsed;
    applyCollapsedState();
  }
  function isOfferRoute(pathname) {
    return OFFER_PATH_RE.test(String(pathname || ""));
  }
  function getOfferIdFromPath(pathname) {
    const match = OFFER_PATH_RE.exec(String(pathname || ""));
    return match && match[1] ? match[1] : "";
  }
  function currentPathname() {
    if (isTestMode() && testRouteProvider) return String(testRouteProvider() || "");
    return ROOT.location ? String(ROOT.location.pathname || "") : "";
  }
  function currentPageUrl() {
    if (isTestMode()) return currentPathname();
    return ROOT.location ? String(ROOT.location.href || "") : "";
  }
  function navigate(url) {
    if (isTestMode()) {
      try {
        globalThis.__XHSE_LAST_NAVIGATION__ = url;
      } catch (_) {
      }
      return;
    }
    ROOT.location.assign(url);
  }
  function collectInlineScripts() {
    const doc = ROOT.document;
    if (!doc || typeof doc.querySelectorAll !== "function") return [];
    const out = [];
    for (const node of Array.from(doc.querySelectorAll("script"))) {
      const text = node.textContent || "";
      if (text) out.push(text);
    }
    return out;
  }
  function skuImageUrlsOf(data) {
    const out = [];
    for (const group of Array.isArray(data.skuProps) ? data.skuProps : []) {
      for (const value of Array.isArray(group && group.value) ? group.value : []) {
        if (value && typeof value.imageUrl === "string" && value.imageUrl) out.push(value.imageUrl);
      }
    }
    return out;
  }
  function normalizedCount(urls) {
    return dedupeUrls(urls.map((u) => toHighResUrl(u)).filter((u) => u !== null)).length;
  }
  function updateCountLabel() {
    if (!countNode || !countNode.isConnected) return;
    const main = normalizedCount(offerExtract.main);
    const sku = normalizedCount(skuImageUrlsOf(offerExtract));
    const detail = detailText ? parseDetailImages(detailText).length : 0;
    if (!main && !sku && !detail) {
      countNode.textContent = offerExtract.detailUrl || offerExtract.main.length ? COUNT_NONE : COUNT_EMPTY;
      return;
    }
    countNode.textContent = "主图 " + main + " · 详情图 " + detail + " · 规格 " + sku;
  }
  function rescan() {
    offerExtract = extractOfferData(collectInlineScripts());
    offerId = getOfferIdFromPath(currentPathname());
    detailText = "";
    detailTextFailed = false;
    updateCountLabel();
    if (offerExtract.detailUrl) {
      fetchText(offerExtract.detailUrl, { timeout: 3e4 }).then((res) => {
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
  function pageOfferTitle() {
    try {
      return String(ROOT.document && ROOT.document.title || "");
    } catch (_) {
      return "";
    }
  }
  function offerTitleForNaming() {
    return normalizeSpace(pageOfferTitle() || offerExtract.title || "").replace(/ - 阿里巴巴$/, "");
  }
  function mapWithConcurrencyLocal(items, limit, worker) {
    const list = Array.isArray(items) ? items : [];
    const lanes = [];
    const results = new Array(list.length);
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
  function renameEntryExt(name, ext) {
    return /\.[A-Za-z]+$/.test(name) ? name.replace(/\.[A-Za-z]+$/, ext) : name + ext;
  }
  async function packOfferItem(item, res) {
    const bytes = res && res.ok && res.bytes && res.bytes.length ? res.bytes : null;
    if (!bytes) return null;
    if (needsCompression(bytes.length, item.category)) {
      const blob = await compressGoodsImageToLimit(bytes, ROOT, MAX_IMAGE_BYTES);
      if (blob) {
        const compressed = new Uint8Array(await blob.arrayBuffer());
        const outExt = blob.type === "image/png" ? ".PNG" : ".JPG";
        if (compressed.length && compressed.length <= MAX_IMAGE_BYTES) {
          return { item, name: renameEntryExt(item.name, outExt), bytes: compressed, compressed: true, oversize: false, compressFailed: false };
        }
        if (compressed.length && compressed.length < bytes.length) {
          return { item, name: renameEntryExt(item.name, outExt), bytes: compressed, compressed: true, oversize: true, compressFailed: false };
        }
      }
      return { item, name: item.name, bytes, compressed: false, oversize: true, compressFailed: true };
    }
    return { item, name: item.name, bytes, compressed: false, oversize: false, compressFailed: false };
  }
  async function ensureDetailText() {
    if (detailText) return { text: detailText, failed: false };
    if (!offerExtract.detailUrl) return { text: "", failed: false };
    const res = await fetchText(offerExtract.detailUrl, { timeout: 3e4 });
    if (res && res.ok && res.text) {
      detailText = res.text;
      detailTextFailed = false;
      updateCountLabel();
      return { text: detailText, failed: false };
    }
    detailTextFailed = true;
    return { text: "", failed: true };
  }
  async function onDownload() {
    if (inFlight) return;
    const chromeApi = ROOT.chrome;
    if (!chromeApi || !chromeApi.runtime || typeof chromeApi.runtime.sendMessage !== "function") {
      setStatus("当前环境不支持下载，请在扩展页面中使用");
      return;
    }
    setBusy(true);
    try {
      const detail = await ensureDetailText();
      if (detail.failed) setStatus("详情图获取失败，继续下载主图/SKU 图…");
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
      setStatus("下载失败");
    }
  }
  async function startOfferPacking(items, detailFailed) {
    const total = items.length;
    let done = 0;
    setStatus("正在下载 0/" + total + "…");
    const packed = await mapWithConcurrencyLocal(items, 3, async (item) => {
      const res = await fetchBytes(item.url, { timeout: 3e4 });
      done += 1;
      setStatus("正在下载 " + done + "/" + total + "…");
      return packOfferItem(item, res);
    });
    const fetched = [];
    let failed = 0;
    for (const entry of packed) {
      if (entry) fetched.push(entry);
      else failed += 1;
    }
    if (!fetched.length) {
      setBusy(false);
      setStatus("全部 " + total + " 张图片下载失败");
      return;
    }
    setStatus("正在打包 " + fetched.length + " 个文件…");
    const now = /* @__PURE__ */ new Date();
    try {
      const entries = fetched.map((entry) => ({ name: entry.name, bytes: entry.bytes }));
      const totalBytes = entries.reduce((sum, entry) => sum + (entry.bytes ? entry.bytes.length : 0), 0);
      const parts = totalBytes > MAX_ZIP_BYTES ? splitZipEntries(entries, MAX_ZIP_BYTES) : [entries];
      const baseName = buildOfferZipFileName(now, offerTitleForNaming());
      for (let partIndex = 0; partIndex < parts.length; partIndex += 1) {
        const zipBytes = buildZip(parts[partIndex], { now });
        const zipBlob = new Blob([zipBytes], { type: "application/zip" });
        const fileName = parts.length > 1 ? baseName.replace(/\.zip$/, "_part" + (partIndex + 1) + ".zip") : baseName;
        triggerCoverDownload(zipBlob, fileName);
      }
      setBusy(false);
      const compressedCount = fetched.filter((entry) => entry.compressed).length;
      const oversizeCount = fetched.filter((entry) => entry.oversize).length;
      const details = [];
      if (compressedCount > 0) details.push("主图/SKU 已压缩 " + compressedCount + " 张");
      if (oversizeCount > 0) details.push("主图/SKU " + oversizeCount + " 张仍超过 3MiB");
      if (detailFailed) details.push("详情图获取失败");
      if (offerExtract.droppedCount > 0) details.push("已忽略 " + offerExtract.droppedCount + " 个非图片空间链接");
      if (failed) details.push("失败 " + failed + " 张");
      setStatus("已下载 " + fetched.length + " 张" + (details.length ? "（" + details.join("；") + "）" : ""));
    } catch (_) {
      setBusy(false);
      setStatus("打包下载失败");
    }
  }
  function writeListingStorage(chromeApi, values) {
    return new Promise((resolve) => {
      try {
        chromeApi.storage.local.set(values, resolve);
      } catch (_) {
        resolve();
      }
    });
  }
  async function onAutoList() {
    if (inFlight) return;
    const chromeApi = ROOT.chrome;
    if (!chromeApi || !chromeApi.runtime || !chromeApi.storage) {
      setStatus("当前环境不支持一键上架，请在扩展页面中使用");
      return;
    }
    setBusy(true);
    setStatus("正在采集上架数据…");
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
        setStatus("未扫描到主图，无法上架");
        return;
      }
      await writeListingStorage(chromeApi, { [LISTING_PAYLOAD_KEY]: payload });
      setStatus("已采集 " + payload.images.main.length + " 主图 / " + payload.images.detail.length + " 详情图 / " + payload.skus.length + " SKU，正在跳转到千帆…");
      await writeListingStorage(chromeApi, {
        [LISTING_STATE_KEY]: { step: "folder", folderName: "", uploaded: {}, updatedAt: Date.now() },
        [LISTING_ABORT_KEY]: { stop: false }
      });
      navigate(ARK_PICTURE_SPACE_URL);
    } catch (_) {
      setStatus("采集上架数据失败");
    } finally {
      setBusy(false);
    }
  }
  function ensureStyle() {
    const doc = ROOT.document;
    if (!doc || doc.getElementById(STYLE_ID)) return;
    const head = doc.head || doc.documentElement;
    if (!head || typeof doc.createElement !== "function") return;
    try {
      const style = doc.createElement("style");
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
    }
  }
  function buildPanel() {
    const doc = ROOT.document;
    const element = doc.createElement("div");
    element.id = PANEL_ID;
    element.setAttribute("role", "complementary");
    element.setAttribute("aria-label", "1688 铺货助手");
    const header = doc.createElement("div");
    header.className = "xhs-enhanced-offer-title";
    const titleNode = doc.createElement("span");
    titleNode.textContent = TITLE_TEXT;
    header.appendChild(titleNode);
    const headerActions = doc.createElement("div");
    headerActions.className = "xhs-enhanced-offer-header-actions";
    collapseButton = doc.createElement("button");
    collapseButton.type = "button";
    collapseButton.id = COLLAPSE_ID;
    collapseButton.className = "xhs-enhanced-offer-collapse";
    collapseButton.addEventListener("click", (event) => {
      if (event && typeof event.stopPropagation === "function") event.stopPropagation();
      onToggleCollapse();
    });
    headerActions.appendChild(collapseButton);
    header.appendChild(headerActions);
    header.addEventListener("click", onToggleCollapse);
    element.appendChild(header);
    const body = doc.createElement("div");
    body.className = "xhs-enhanced-offer-body";
    element.appendChild(body);
    const downloadRow = doc.createElement("div");
    downloadRow.className = "xhs-enhanced-offer-row";
    downloadButton = doc.createElement("button");
    downloadButton.type = "button";
    downloadButton.id = DOWNLOAD_BUTTON_ID;
    downloadButton.className = "xhs-enhanced-offer-primary";
    downloadButton.textContent = "下载铺货资料";
    downloadButton.addEventListener("click", () => {
      void onDownload();
    });
    downloadRow.appendChild(downloadButton);
    body.appendChild(downloadRow);
    const listRow = doc.createElement("div");
    listRow.className = "xhs-enhanced-offer-row";
    autoListButton = doc.createElement("button");
    autoListButton.type = "button";
    autoListButton.id = AUTO_LIST_ID;
    autoListButton.className = "xhs-enhanced-offer-secondary";
    autoListButton.textContent = "一键上架到千帆";
    autoListButton.addEventListener("click", () => {
      void onAutoList();
    });
    listRow.appendChild(autoListButton);
    body.appendChild(listRow);
    countNode = doc.createElement("p");
    countNode.id = COUNT_ID;
    countNode.className = "xhs-enhanced-offer-count";
    countNode.textContent = COUNT_EMPTY;
    body.appendChild(countNode);
    statusNode = doc.createElement("p");
    statusNode.id = STATUS_ID;
    statusNode.className = "xhs-enhanced-offer-status";
    statusNode.setAttribute("role", "status");
    statusNode.setAttribute("aria-live", "polite");
    body.appendChild(statusNode);
    return element;
  }
  function ensureOfferPanel() {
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
  function removeOfferPanel() {
    const node = panel && panel.isConnected ? panel : ROOT.document && ROOT.document.getElementById ? ROOT.document.getElementById(PANEL_ID) : null;
    if (node) node.remove();
    panel = null;
    countNode = null;
    statusNode = null;
    downloadButton = null;
    autoListButton = null;
    collapseButton = null;
    offerExtract = { title: "", main: [], skuProps: [], skuInfoMap: {}, droppedCount: 0 };
    offerId = "";
    detailText = "";
    detailTextFailed = false;
    inFlight = false;
  }
  function boot() {
    const pathname = currentPathname();
    if (!isOfferRoute(pathname)) {
      removeOfferPanel();
      bootedPathname = "";
      return;
    }
    if (pathname !== bootedPathname) {
      removeOfferPanel();
      bootedPathname = pathname;
    }
    ensureOfferPanel();
  }
  function scheduleBoot() {
    const doc = ROOT.document;
    if (!doc) return;
    if (doc.body) {
      boot();
      return;
    }
    try {
      doc.addEventListener("DOMContentLoaded", () => boot(), { once: true });
    } catch (_) {
    }
  }
  if (isTestMode()) {
    ROOT.__XHS_OFFER_TEST_API__ = {
      setTestRoute(pathname) {
        testRouteProvider = () => String(pathname || "");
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
})();
