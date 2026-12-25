import { getAuthSession, isCurrentAuthSession } from '../api/authSession';
import { uploadLargeImage } from '../api/referenceImageUpload';
import { REFERENCE_IMAGE_INPUT_BYTES, REFERENCE_IMAGE_DEFAULT_OUTPUT, REFERENCE_IMAGE_MJ_OUTPUT } from '../../../shared/referenceImage';
import { HUSS_MJ_MODEL } from '../../../shared/hussMidjourney';

export const REFERENCE_IMAGE_MAX_BYTES = REFERENCE_IMAGE_INPUT_BYTES;
export const MOBILE_IMAGE_ACCEPT = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.heic',
  '.heif',
].join(',');

export type NormalizedImageType = 'image/jpeg' | 'image/png' | 'image/webp';

export interface NormalizeImageOptions {
  maxDimension?: number;
  quality?: number;
  outputType?: NormalizedImageType;
  deferDataUrl?: boolean;
  maxInputBytes?: number;
  maxOutputBytes?: number;
  /** A canvas using direct storage must not send large originals to the site's decoder. */
  browserOnly?: boolean | (() => Promise<boolean>);
}

export function referenceImageOptions(modelId?: string, maxBytes = Infinity) {
  // 30 × 3 MiB becomes 120 MiB in JSON. HUSS MJ accepts one 10 MiB file.
  const limit = modelId === HUSS_MJ_MODEL ? REFERENCE_IMAGE_MJ_OUTPUT : REFERENCE_IMAGE_DEFAULT_OUTPUT;
  return {
    maxInputBytes: REFERENCE_IMAGE_MAX_BYTES, maxDimension: 4096, quality: 0.93,
    outputType: 'image/jpeg' as const, maxOutputBytes: Math.min(limit, Math.floor(maxBytes)),
  };
}

export interface NormalizedImage {
  blob: Blob;
  file: File;
  dataUrl: string;
  width: number;
  height: number;
  wasHeic: boolean;
}

/**
 * Quickly reject malformed inline images before they reach the video API.
 * File extensions and MIME strings alone are not enough: Buffer.from(base64)
 * accepts truncated/garbage input, which later surfaces as an upstream
 * "unsupported image format" error.
 */
export function hasSupportedImageDataUrlSignature(source: string): boolean {
  if (!source.startsWith('data:')) return true;
  const match = source.match(/^data:image\/[^;,]+(?:;[^,]*)?;base64,([a-zA-Z0-9+/=\s]+)$/);
  if (!match) return false;

  try {
    const binary = atob(match[1].replace(/\s/g, ''));
    if (binary.length < 12) return false;
    const byte = (index: number) => binary.charCodeAt(index);
    const ascii = (start: number, end: number) => binary.slice(start, end);
    return (
      (byte(0) === 0xff && byte(1) === 0xd8 && byte(2) === 0xff)
      || (byte(0) === 0x89 && ascii(1, 4) === 'PNG' && byte(4) === 0x0d && byte(5) === 0x0a)
      || ascii(0, 6) === 'GIF87a'
      || ascii(0, 6) === 'GIF89a'
      || (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP')
    );
  } catch {
    return false;
  }
}

function canDecodeImageSource(source: string, timeoutMs = 12_000): Promise<boolean> {
  if (!source || !hasSupportedImageDataUrlSignature(source)) return Promise.resolve(false);
  // Files selected on this page have already been decoded by the browser,
  // rendered through canvas and emitted as a standards-compliant data URL.
  // Decoding several large data URLs again in parallel can hit the timeout on
  // slower user devices and incorrectly report the first reference as broken.
  // The server still performs the authoritative Sharp validation before the
  // task is billed or queued.
  if (source.startsWith('data:image/')) return Promise.resolve(true);
  // Replicated tasks contain persisted or historical URLs. A thumbnail can be
  // visible from the browser cache while a second Image instance revalidates
  // the URL, times out or is blocked by the remote host. Client-side decoding
  // is therefore not authoritative for URL references. The video endpoint
  // validates local uploads from disk and downloads allow-listed temporary
  // hosts before billing, returning the real HTTP/format error when necessary.
  if (/^(?:https?:\/\/|\/uploads\/)/i.test(source)) return Promise.resolve(true);
  return new Promise(resolve => {
    const image = new Image();
    let settled = false;
    const finish = (valid: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      image.onload = null;
      image.onerror = null;
      resolve(valid);
    };
    const timer = window.setTimeout(() => finish(false), timeoutMs);
    image.onload = () => finish((image.naturalWidth || image.width) > 0 && (image.naturalHeight || image.height) > 0);
    image.onerror = () => finish(false);
    image.src = source;
  });
}

/** Return zero-based indexes of references the browser cannot actually decode. */
export async function findUnreadableImageIndexes(sources: string[]): Promise<number[]> {
  const results = await Promise.all(sources.map(canDecodeImageSource));
  return results.flatMap((valid, index) => valid ? [] : [index]);
}

const KNOWN_IMAGE_EXTENSIONS = /\.(?:jpe?g|png|webp|heic|heif)$/i;
const HEIC_EXTENSIONS = /\.(?:heic|heif)$/i;
const HEIC_MIME_TYPES = new Set([
  'image/heic',
  'image/heif',
  'image/heic-sequence',
  'image/heif-sequence',
]);
const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs']);

export function isSupportedImageFile(file: File): boolean {
  const mimeType = String(file.type || '').toLowerCase();
  return mimeType.startsWith('image/') || KNOWN_IMAGE_EXTENSIONS.test(file.name || '');
}

export async function isHeicFile(file: Blob & { name?: string }): Promise<boolean> {
  const mimeType = String(file.type || '').toLowerCase();
  if (HEIC_MIME_TYPES.has(mimeType) || HEIC_EXTENSIONS.test(file.name || '')) return true;
  if (file.size < 12) return false;

  try {
    const bytes = new Uint8Array(await file.slice(0, 64).arrayBuffer());
    const ascii = Array.from(bytes, byte => String.fromCharCode(byte)).join('');
    if (ascii.slice(4, 8) !== 'ftyp') return false;
    for (let offset = 8; offset + 4 <= ascii.length; offset += 4) {
      if (HEIC_BRANDS.has(ascii.slice(offset, offset + 4))) return true;
    }
  } catch {
    return false;
  }
  return false;
}

function outputExtension(type: NormalizedImageType): string {
  if (type === 'image/png') return 'png';
  if (type === 'image/webp') return 'webp';
  return 'jpg';
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('图片编码失败'));
    reader.readAsDataURL(blob);
  });
}

function loadImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const objectUrl = URL.createObjectURL(blob);
    image.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('浏览器无法读取该图片'));
    };
    image.src = objectUrl;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  outputType: NormalizedImageType,
  quality: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      blob => blob ? resolve(blob) : reject(new Error('图片格式转换失败')),
      outputType,
      quality,
    );
  });
}

async function decodeHeic(file: File, quality: number): Promise<Blob> {
  try {
    const { default: heic2any } = await import('heic2any');
    const converted = await heic2any({
      blob: file,
      toType: 'image/jpeg',
      quality,
    });
    const first = Array.isArray(converted) ? converted[0] : converted;
    if (!(first instanceof Blob)) throw new Error('未生成有效图片');
    return first;
  } catch (error) {
    console.error('[image-normalization] HEIC/HEIF conversion failed:', error);
    throw new Error('HEIC/HEIF 照片转换失败，请改用“最兼容”拍摄格式或先保存为 JPG 后重试');
  }
}

/** Check compressed photos before allocating a full-size browser bitmap. */
async function needsServerDecode(file: Blob, edge = 8192): Promise<boolean> {
  if (file.size > 20 * 1024 * 1024) return true;
  if (file.size < 24 || typeof file.slice(0, 1).arrayBuffer !== 'function') return false;
  const view = new DataView(await file.slice(0, 64 * 1024).arrayBuffer());
  return /^image\/tiff$/i.test(file.type) || largeRaster(view, edge);
}

function largeRaster(view: DataView, edge: number): boolean {
  if (view.byteLength < 24) return false;
  const large = (width: number, height: number) => width * height > 4096 ** 2 || Math.max(width, height) > edge;
  if (view.getUint32(0) === 0x89504e47) return large(view.getUint32(16), view.getUint32(20));
  if (view.getUint16(0) === 0x4749) return large(view.getUint16(6, true), view.getUint16(8, true));
  if (view.getUint32(8) === 0x57454250 && view.byteLength >= 30) {
    const type = view.getUint32(12);
    if (type === 0x56503858) return large((view.getUint32(24, true) & 0xffffff) + 1, (view.getUint32(26, true) >>> 8) + 1);
    if (type === 0x56503820) return large(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
    if (type === 0x5650384c) {
      const bits = view.getUint32(21, true);
      return large((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
  }
  if (view.getUint16(0) === 0xffd8) {
    for (let i = 2; i + 9 <= view.byteLength && view.getUint8(i) === 0xff;) {
      const marker = view.getUint8(i + 1);
      if (marker === 0xff) { i++; continue; }
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        return large(view.getUint16(i + 5), view.getUint16(i + 7));
      if (marker === 0xda || marker === 0xd9) break;
      i += 2 + view.getUint16(i + 2);
    }
    // Large EXIF sections can place the size header beyond the prefix.
    return true;
  }
  return false;
}

async function resizeInBackground(file: File, maxDimension: number, quality: number, outputType: NormalizedImageType, maxBytes: number, heic: boolean) {
  if (typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap === 'function') {
    try {
      const worker = new Worker(new URL('./referenceImage.worker.ts', import.meta.url), { type: 'module' });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await new Promise<{blob: Blob; width: number; height: number}>((resolve, reject) => {
          timer = setTimeout(reject, 60000);
          worker.onerror = worker.onmessageerror = () => reject();
          worker.onmessage = ({data}) => data?.blob ? resolve(data) : reject();
          worker.postMessage({ file, maxDimension, quality, outputType, maxBytes });
        });
      } finally {
        clearTimeout(timer);
        worker.terminate();
      }
    } catch { /* Older browsers lack some worker codecs. */ }
  }
  return resizeLocally(heic ? await decodeHeic(file, quality) : file, maxDimension, quality, outputType, maxBytes);
}

async function resizeLocally(source: Blob, maxDimension: number, quality: number, outputType: NormalizedImageType, maxBytes: number) {
  const image = await loadImage(source);
  const w = image.naturalWidth || image.width, h = image.naturalHeight || image.height;
  if (!w || !h) throw new Error('无法获取图片尺寸');
  let scale = Math.min(1, maxDimension / Math.max(w, h));
  const canvas = document.createElement('canvas');
  try {
    for (let round = 0; round < 6; round++) {
      const width = canvas.width = Math.max(1, Math.round(w * scale));
      const height = canvas.height = Math.max(1, Math.round(h * scale));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('浏览器不支持图片转换');
      context.imageSmoothingQuality = 'high';
      if (outputType === 'image/jpeg') {
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, width, height);
      }
      context.drawImage(image, 0, 0, width, height);
      let size = 0;
      const qualities = outputType === 'image/png' ? [quality] : [quality, ...[0.87, 0.8].filter(q => q < quality)];
      for (const q of qualities) {
        const blob = await canvasToBlob(canvas, outputType, q);
        size = blob.size;
        if (!size || blob.type !== outputType) throw new Error('图片格式转换失败');
        if (size <= maxBytes) return { blob, width, height };
      }
      scale *= 0.93 * Math.sqrt(maxBytes / size);
    }
    throw new Error('图片压缩后仍超出限制，请减少参考素材');
  } finally {
    canvas.width = canvas.height = 0;
    image.removeAttribute('src');
  }
}

// One active file per tab across all pickers, including Promise.all selections.
let queue = Promise.resolve();
export async function normalizeImageFile(file: File, options: NormalizeImageOptions = {}): Promise<NormalizedImage> {
  if (!isSupportedImageFile(file)) throw new Error('仅支持 JPG、JPEG、PNG、WebP、HEIC 或 HEIF 图片');
  if (!file.size) throw new Error('图片内容为空');
  const maxInput = Math.min(REFERENCE_IMAGE_MAX_BYTES, options.maxInputBytes ?? REFERENCE_IMAGE_MAX_BYTES);
  if (file.size > maxInput) throw new Error('图片超过 ' + Math.round(maxInput / 1024 / 1024) + 'MB 上限');
  const session = getAuthSession();
  const task = queue.then(async () => {
    if (!isCurrentAuthSession(session)) throw new Error('登录状态已改变，请重新选择图片');
    const outputType = options.outputType ?? 'image/jpeg';
    const quality = Math.max(0.1, Math.min(1, options.quality ?? 0.93));
    const edge = Math.min(4096, Math.max(1, Math.round(options.maxDimension ?? 4096)));
    const limit = Math.min(REFERENCE_IMAGE_MJ_OUTPUT, Math.floor(options.maxOutputBytes ?? REFERENCE_IMAGE_DEFAULT_OUTPUT));
    if (limit < 1) throw new Error('参考素材总大小超限，请减少素材');
    const wasHeic = await isHeicFile(file);
    const mobile = session.token && !wasHeic && outputType === 'image/jpeg'
      && (typeof matchMedia === 'function' ? matchMedia('(pointer: coarse)').matches : typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0);
    const remote = (mobile && file.size > 6 * 1024 ** 2) || await needsServerDecode(file, mobile ? 3072 : 8192);
    const browserOnly = remote && (typeof options.browserOnly === 'function' ? await options.browserOnly() : options.browserOnly);
    if (!isCurrentAuthSession(session)) throw new Error('登录状态已改变，请重新选择图片');
    const { blob, width, height } = remote && !browserOnly && (session.token || file.size > 20 * 1024 * 1024)
      ? await uploadLargeImage(file, edge, limit, session)
      : await resizeInBackground(file, edge, quality, outputType, limit, wasHeic);
    const dataUrl = options.deferDataUrl ? '' : await blobToDataUrl(blob);
    if (!isCurrentAuthSession(session)) throw new Error('登录状态已改变，请重新选择图片');
    const baseName = (file.name || 'image').replace(/\.[^.]+$/, '') || 'image';
    const type = blob.type as NormalizedImageType;
    const normalizedFile = new File([blob], baseName + '.' + outputExtension(type), {
      type, lastModified: file.lastModified || Date.now(),
    });
    return { blob, file: normalizedFile, dataUrl, width, height, wasHeic };
  });
  queue = task.then(() => {}, () => {});
  return task;
}

export async function fitReferenceBlob(blob: Blob, modelId?: string, maxBytes?: number,
  processing: Pick<NormalizeImageOptions, 'browserOnly'> = {}): Promise<string> {
  const options = { ...referenceImageOptions(modelId, maxBytes), ...processing };
  if (!blob.size || !(blob instanceof File ? isSupportedImageFile(blob) : blob.type.startsWith('image/')))
    throw new Error('原图不是有效图片，请重新上传');
  if (blob.size > REFERENCE_IMAGE_MAX_BYTES) throw new Error('图片超过 500MB 上限');
  const session = getAuthSession();
  const fits = blob.size <= options.maxOutputBytes && /^(image\/jpeg|image\/png|image\/webp)$/i.test(blob.type)
    && !await needsServerDecode(blob, options.maxDimension);
  if (!isCurrentAuthSession(session)) throw new Error('登录状态已改变，请重新选择图片');
  if (fits) return blobToDataUrl(blob);
  return (await normalizeImageFile(blob instanceof File ? blob : new File([blob], 'reference', { type: blob.type }), options)).dataUrl;
}

export async function fitReferenceDataUrl(value: string, modelId?: string, maxBytes?: number): Promise<string> {
  if (!value.startsWith('data:image/')) return value;
  const options = referenceImageOptions(modelId, maxBytes);
  const start = value.indexOf(',') + 1;
  const bytes = Math.floor((value.length - start) * 3 / 4) - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0);
  if (bytes > REFERENCE_IMAGE_MAX_BYTES) throw new Error('图片超过 500MB 上限');
  if (bytes <= options.maxOutputBytes) {
    // A highly compressible panorama from an older draft can be small on
    // disk and still exceed the eventual decoder's pixel limits.
    if (bytes < 24) return value;
    const prefix = atob(value.slice(start, start + 4096));
    const header = Uint8Array.from(prefix, c => c.charCodeAt(0));
    if (!largeRaster(new DataView(header.buffer), options.maxDimension)) return value;
  }
  const session = getAuthSession();
  const blob = await (await fetch(value)).blob();
  if (!isCurrentAuthSession(session)) throw new Error('登录状态已改变，请重新选择图片');
  return fitReferenceBlob(blob, modelId, maxBytes);
}
