// 商品图下载与千帆上架共用的图像解码/压缩管线。
// 从 src/content/goods.js 抽出，两边调用同一份实现，避免上架时得到与下载不同的图。
import {
  JPEG_QUALITY_LADDER,
  GOODS_COMPRESS_MAX_BYTES,
  SCALE_DOWN_FACTOR,
  SCALE_DOWN_MIN,
  scaledDimensions,
  extensionForMime
} from './goods.js';
import { sniffImageMimeFromBytes } from './pure.js';

// 详情图上下切片（W×1500 + W×短图）还原为一张无损 PNG。
// 下载与上架共用，避免上架时拿到未拼接的半截图。
export async function stitchDetailImages(entries, root = null) {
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
      if (typeof OffscreenCanvas === 'function') canvas = new OffscreenCanvas(width, height);
      else if (root && root.document) {
        canvas = root.document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
      } else return null;
    } catch (_) { return null; }
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    let y = 0;
    for (const source of sources) {
      ctx.drawImage(source, 0, y);
      y += sourceDimensions(source).height;
    }
    const blob = await canvasToBlob(canvas, 'image/png', undefined);
    if (!blob) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (!bytes.length) return null;
    return { bytes, ext: 'png', width, height };
  } catch (_) {
    return null;
  }
}

export function extForImage(bytes, contentType, url, defaultFormat = 'png', root = null) {
  const sniffed = bytes ? sniffImageMimeFromBytes(bytes) : '';
  if (sniffed) return extensionForMime(sniffed);
  const fromType = String(contentType || '').split(';')[0].trim();
  if (/image\//.test(fromType)) return extensionForMime(fromType);
  const match = String(url || '').match(/\.(png|jpe?g|webp|gif|avif|heic)(?:[!?#]|$)/i);
  if (match && match[1]) return match[1].toLowerCase().replace('jpeg', 'jpg');
  return defaultFormat === 'jpeg' ? 'jpg' : 'png';
}

// Decode via createImageBitmap, falling back to <img>+objectURL.
export function createImageBitmapSafe(bytes, root = null) {
  const source = bytes && bytes.length ? new Blob([bytes]) : null;
  if (!source) return Promise.resolve(null);
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(source).then(bitmap => bitmap || null, () => null);
  }
  return new Promise(resolve => {
    try {
      const scope = root || globalThis;
      const url = scope.URL.createObjectURL(source);
      const img = new scope.Image();
      img.onload = () => { try { scope.URL.revokeObjectURL(url); } catch (_) {} resolve(img); };
      img.onerror = () => { try { scope.URL.revokeObjectURL(url); } catch (_) {} resolve(null); };
      img.src = url;
    } catch (_) { resolve(null); }
  });
}

export function sourceDimensions(source) {
  const width = Number(source && (source.width || source.naturalWidth)) || 0;
  const height = Number(source && (source.height || source.naturalHeight)) || 0;
  return { width, height };
}

export async function imageSize(bytes, root = null) {
  const source = await createImageBitmapSafe(bytes, root);
  if (!source) return {};
  const size = sourceDimensions(source);
  try { if (source.close) source.close(); } catch (_) {}
  return size;
}

export function canvasToBlob(canvas, type, quality) {
  return new Promise(resolve => {
    try {
      if (typeof canvas.convertToBlob === 'function') {
        canvas.convertToBlob({ type, quality }).then(b => resolve(b || null), () => resolve(null));
        return;
      }
      if (typeof canvas.toBlob === 'function') {
        canvas.toBlob(b => resolve(b || null), type, quality);
        return;
      }
      resolve(null);
    } catch (_) { resolve(null); }
  });
}

function canvasToJpegBlob(canvas, quality) {
  return canvasToBlob(canvas, 'image/jpeg', quality);
}

// Re-encode to JPEG with the download feature's exact quality ladder, then
// shrink dimensions as a last resort, until the blob fits 3MB.
export async function compressGoodsImageToLimit(bytes, root = null) {
  const source = await createImageBitmapSafe(bytes, root);
  if (!source) return null;
  const { width, height } = sourceDimensions(source);
  if (!width || !height) {
    try { if (source.close) source.close(); } catch (_) {}
    return null;
  }
  let bestBlob = null;
  const attempt = async (w, h) => {
    let canvas;
    try {
      if (typeof OffscreenCanvas === 'function') canvas = new OffscreenCanvas(w, h);
      else if (root && root.document) {
        canvas = root.document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
      } else return null;
    } catch (_) { return null; }
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    try { ctx.drawImage(source, 0, 0, w, h); } catch (_) { return null; }
    for (const quality of JPEG_QUALITY_LADDER) {
      const blob = await canvasToJpegBlob(canvas, quality);
      if (!blob) continue;
      if (!bestBlob || blob.size < bestBlob.size) bestBlob = blob;
      if (blob.size <= GOODS_COMPRESS_MAX_BYTES) return blob;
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
  try { if (source.close) source.close(); } catch (_) {}
  return blob || bestBlob;
}
