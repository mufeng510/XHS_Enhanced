// 商品图下载与千帆上架共用的图像解码/压缩管线。
// 从 src/content/goods.js 抽出，两边调用同一份实现，避免上架时得到与下载不同的图。
import {
  JPEG_QUALITY_LADDER,
  GOODS_COMPRESS_MAX_BYTES,
  SCALE_DOWN_FACTOR,
  SCALE_DOWN_MIN,
  scaledDimensions,
  extensionForMime
} from './goods';
import { sniffImageMimeFromBytes } from './pure';
import type { ContentRoot } from './env';

// 解码结果的鸭子类型：正常路径是 ImageBitmap，<img>+objectURL 兜底路径是
// HTMLImageElement；naturalWidth/naturalHeight 仅 <img> 有、close 仅
// ImageBitmap 有，均按可选声明，两条路径共用一个标注。
type ImageSource = (HTMLImageElement | ImageBitmap) & {
  naturalWidth?: number;
  naturalHeight?: number;
  close?: () => void;
};
// canvas 的鸭子类型：OffscreenCanvas 有 convertToBlob、HTMLCanvasElement 有
// toBlob，按可选声明后两条路径共用一个标注。
type CanvasLike = (HTMLCanvasElement | OffscreenCanvas) & {
  convertToBlob?: (options?: { type?: string; quality?: number }) => Promise<Blob | null>;
  toBlob?: (callback: (blob: Blob | null) => void, type?: string, quality?: number) => void;
};

// 详情图上下切片（W×1500 + W×短图）还原为一张无损 PNG。
// 下载与上架共用，避免上架时拿到未拼接的半截图。
export async function stitchDetailImages(entries: Array<{ bytes?: Uint8Array | null | undefined } | null | undefined>, root: ContentRoot | null = null): Promise<{ bytes: Uint8Array; ext: string; width: number; height: number } | null> {
  const sources: ImageSource[] = [];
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
    let canvas: HTMLCanvasElement | OffscreenCanvas;
    try {
      if (typeof OffscreenCanvas === 'function') canvas = new OffscreenCanvas(width, height);
      else if (root && root.document) {
        canvas = root.document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
      } else return null;
    } catch (_) { return null; }
    const ctx = (canvas as HTMLCanvasElement).getContext('2d');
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

export function extForImage(bytes: Uint8Array | null | undefined, contentType: unknown, url: unknown, defaultFormat: string = 'png', root: ContentRoot | null = null): string {
  const sniffed = bytes ? sniffImageMimeFromBytes(bytes) : '';
  if (sniffed) return extensionForMime(sniffed);
  const fromType = String(contentType || '').split(';')[0].trim();
  if (/image\//.test(fromType)) return extensionForMime(fromType);
  const match = String(url || '').match(/\.(png|jpe?g|webp|gif|avif|heic)(?:[!?#]|$)/i);
  if (match && match[1]) return match[1].toLowerCase().replace('jpeg', 'jpg');
  return defaultFormat === 'jpeg' ? 'jpg' : 'png';
}

// Decode via createImageBitmap, falling back to <img>+objectURL.
export function createImageBitmapSafe(bytes: Uint8Array | null | undefined, root: ContentRoot | null = null): Promise<ImageSource | null> {
  // bytes 一律来自 fetchBytes / base64 解码 / new Uint8Array(ArrayBuffer)，必为
  // ArrayBuffer-backed；TS5.9 的 BlobPart 要求 Uint8Array<ArrayBuffer>，断言不改运行时。
  const source = bytes && bytes.length ? new Blob([bytes as Uint8Array<ArrayBuffer>]) : null;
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

export function sourceDimensions(source: ImageSource): { width: number; height: number } {
  const width = Number(source && (source.width || source.naturalWidth)) || 0;
  const height = Number(source && (source.height || source.naturalHeight)) || 0;
  return { width, height };
}

export async function imageSize(bytes: Uint8Array | null | undefined, root: ContentRoot | null = null): Promise<{ width?: number; height?: number }> {
  const source = await createImageBitmapSafe(bytes, root);
  if (!source) return {};
  const size = sourceDimensions(source);
  try { if (source.close) source.close(); } catch (_) {}
  return size;
}

export function canvasToBlob(canvas: CanvasLike, type: string, quality: number | undefined): Promise<Blob | null> {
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

function canvasToJpegBlob(canvas: CanvasLike, quality: number): Promise<Blob | null> {
  return canvasToBlob(canvas, 'image/jpeg', quality);
}

// 重新编码直到不超过 limit（默认 3MiB），尽量保画质：
//  - 源是 PNG 时先试无损 PNG（放得下就完全不损失颜色与细节）；
//  - 否则从 0.98 的高画质 JPEG 阶梯往下试；
//  - 只有质量阶梯全部超限才缩尺寸（高质量插值）。
// JPEG 编码前铺白底：透明像素直接编码会变黑，看起来就是「颜色失真」。
export async function compressGoodsImageToLimit(bytes: Uint8Array | null | undefined, root: ContentRoot | null = null, limit: number = GOODS_COMPRESS_MAX_BYTES): Promise<Blob | null> {
  const maxBytes = Number(limit) > 0 ? Number(limit) : GOODS_COMPRESS_MAX_BYTES;
  const source = await createImageBitmapSafe(bytes, root);
  if (!source) return null;
  const { width, height } = sourceDimensions(source);
  if (!width || !height) {
    try { if (source.close) source.close(); } catch (_) {}
    return null;
  }
  const sourceIsPng = bytes && bytes.length ? sniffImageMimeFromBytes(bytes) === 'image/png' : false;
  let bestBlob: Blob | null = null;
  const attempt = async (w: number, h: number): Promise<Blob | null> => {
    let canvas: HTMLCanvasElement | OffscreenCanvas;
    try {
      if (typeof OffscreenCanvas === 'function') canvas = new OffscreenCanvas(w, h);
      else if (root && root.document) {
        canvas = root.document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
      } else return null;
    } catch (_) { return null; }
    const ctx = (canvas as HTMLCanvasElement).getContext('2d');
    if (!ctx) return null;
    try {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
    } catch (_) { /* ignore */ }
    if (sourceIsPng) {
      // 无损优先：不改变任何像素与颜色。
      try { ctx.drawImage(source, 0, 0, w, h); } catch (_) { return null; }
      const png = await canvasToBlob(canvas, 'image/png', undefined);
      if (png) {
        if (!bestBlob || png.size < bestBlob.size) bestBlob = png;
        if (png.size <= maxBytes) return png;
      }
    }
    try {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(source, 0, 0, w, h);
    } catch (_) { return null; }
    for (const quality of JPEG_QUALITY_LADDER) {
      const blob = await canvasToJpegBlob(canvas, quality);
      if (!blob) continue;
      if (!bestBlob || blob.size < bestBlob.size) bestBlob = blob;
      if (blob.size <= maxBytes) return blob;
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
