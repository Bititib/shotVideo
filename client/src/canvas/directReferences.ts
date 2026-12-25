import { getAuthSession, isCurrentAuthSession } from '../api/authSession';
import { api } from '../api/client';
import { directMedia } from '../api/directMedia';
import { normalizeImageFile, referenceImageOptions } from '../utils/imageNormalization';
import { canvasMediaPath } from './model';

type Kind = 'image' | 'video' | 'audio';
type Originals = { images: string[]; videos: string[]; audios: string[] };
type DirectStatus = { enabled: boolean; directIds?: string[]; ownedIds?: string[] };
const labels = { image: '参考图', video: '参考视频', audio: '参考音频' };

function localId(src: string) {
  if (src.startsWith('data:')) return;
  const url = new URL(src, location.origin);
  if (url.searchParams.has('preview') || url.pathname.startsWith('/media-previews/'))
    throw new Error('请使用参考素材原件，不能提交预览图');
  if (url.origin !== location.origin) return;
  const id = canvasMediaPath.exec(url.pathname)?.[1];
  if (!id && url.pathname.startsWith('/api/media/')) throw new Error('参考素材地址无效');
  return id;
}

export async function canvasStorageStatus(ids: string[] = [], signal?: AbortSignal) {
  if (ids.length > 100) throw new Error('一次最多检查 100 个参考素材');
  const path = '/media/direct/status' + (ids.length ? '?ids=' + ids.join(',') : '');
  const result = await api.get<DirectStatus>(path, { signal, cache: 'no-store' });
  if (typeof result?.enabled !== 'boolean') throw new Error('无法确认直传状态，未提交任务');
  return result;
}

// Reuse the site's authenticated original endpoints for old local files. Never
// forward the site's bearer token to an external asset or take a preview.
async function browserOriginal(src: string, kind: Kind, signal: AbortSignal) {
  const id = localId(src);
  if (id && kind === 'video') return api.get<Blob>('/media/' + id + '/original', { signal, responseType: 'blob', cache: 'no-store', timeoutMs: 120000 });
  if (id) return api.get<Blob>('/media/' + id, { signal, responseType: 'blob', timeoutMs: 120000 });
  if (src.startsWith('data:')) return (await fetch(src, {signal})).blob();
  const url = new URL(src, location.origin);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error('素材地址无效');
  if (url.origin !== location.origin) {
    const response = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!response.ok) throw new Error('读取原件失败 (HTTP ' + response.status + ')');
    return response.blob();
  }
  const local = url.pathname + url.search;
  let path: string;
  if (/^\/(?:api\/)?uploads\/history-assets\//.test(local) || kind === 'audio' && /^\/(?:api\/)?uploads\//.test(local))
    path = local.replace(/^\/api\//, '/');
  else if (kind === 'image') path = '/image-gen/download?direct=1&url=' + encodeURIComponent(src);
  else if (kind === 'video') path = '/video/download?direct=1&url=' + encodeURIComponent(src);
  else if (/^\/api\/music\/[\w-]+\/results\/[\w-]+\/file$/.test(url.pathname)) path = local.slice(4);
  else throw new Error('无法读取本站音频原件，请重新选择');
  return api.get<Blob>(path, { signal, responseType: 'blob', timeoutMs: 120000 });
}

// Image editing creates a local draft. Reuse the original read path without
// uploading the source, even if its dimensions require another resize.
export async function canvasEditOriginal(src: string, signal: AbortSignal) {
  const session = getAuthSession();
  const id = localId(src);
  if (session.token && navigator.onLine !== false) {
    const status = await canvasStorageStatus(id ? [id] : [], signal);
    signal.throwIfAborted();
    if (!isCurrentAuthSession(session)) throw new Error('登录账号已变化，请重新选择图片');
    if (!status.enabled) return;
    if (id && !status.ownedIds?.includes(id)) throw new Error('图片原件不存在或无权访问');
  } else if (id) {
    throw new Error('请联网登录后编辑此图片');
  }
  const original = await browserOriginal(src, 'image', signal);
  signal.throwIfAborted();
  if (!isCurrentAuthSession(session)) throw new Error('登录账号已变化，请重新选择图片');
  return original;
}

// Canvas JPEGs have already been rendered and stripped by the browser. Decode
// restored originals before reusing their bytes, otherwise normalize them on this
// device. APP1/APP2/APP13 can contain orientation, color profiles or metadata.
export async function fitCanvasOriginal(blob: Blob, model: string, maxBytes: number) {
  const options = referenceImageOptions(model, maxBytes);
  if (blob.type === 'image/jpeg' && blob.size <= options.maxOutputBytes && typeof createImageBitmap === 'function') {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const clean = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9
      && !bytes.some((b,i) => b === 0xff && (bytes[i+1] === 0xe1 || bytes[i+1] === 0xe2 || bytes[i+1] === 0xed));
    if (clean) {
      const image = await createImageBitmap(blob);
      try {
        if (image.width && image.height && Math.max(image.width, image.height) <= options.maxDimension) return blob;
      } finally { image.close(); }
    }
  }
  return (await normalizeImageFile(new File([blob], 'reference', {type: blob.type}),
    {...options, browserOnly:true, deferDataUrl:true})).blob;
}

export async function prepareCanvasDirect(
  originals: Originals, model: string, maxBytes: number, normalized: Map<string, number>,
  session: ReturnType<typeof getAuthSession>, signal: AbortSignal,
) {
  const check = () => {
    signal.throwIfAborted();
    if (!isCurrentAuthSession(session)) throw new Error('登录账号已变化，未提交任务');
  };
  check();
  const srcs = [...originals.images, ...originals.videos, ...originals.audios];
  if (!srcs.length) return;
  const ids = [...new Set(srcs.map(localId).filter((id): id is string => !!id))];
  const status = await canvasStorageStatus(ids, signal);
  check();
  if (!status.enabled) return;
  const ready = new Set(status.directIds);
  // A legacy public share URL must never be promoted to our own private copy
  // simply because it failed the direct-original check.
  const owned = new Set(status.ownedIds);
  if (ids.some(id => !owned.has(id))) throw new Error('参考素材不存在、原件异常或无权访问，请重新选择');
  const imageLimit = referenceImageOptions(model, maxBytes).maxOutputBytes;
  async function convert(values: string[], kind: Kind) {
    const seen = new Map<string, string>();
    const output: string[] = [];
    for (const [index,src] of values.entries()) {
      check();
      try {
        const cached = seen.get(src);
        if (cached) { output.push(cached); continue; }
        const id = localId(src);
        const path = '/api/media/' + id;
        if (id && ready.has(id) && (kind !== 'image' || (normalized.get(path) ?? Infinity) <= imageLimit)) {
          output.push(path);
          continue;
        }
        const blob = await browserOriginal(src, kind, signal);
        check();
        if (!blob.size || !blob.type.startsWith(kind + '/')) throw new Error('原件为空或媒体类型不符');
        const file = kind === 'image' ? await fitCanvasOriginal(blob, model, maxBytes) : blob;
        check();
        if (file.size > (kind === 'image' ? imageLimit : 40 * 1024 ** 2)) throw new Error('参考素材超过大小限制');
        if (id && ready.has(id) && kind === 'image' && file === blob) {
          normalized.set(path, file.size);
          output.push(path);
          continue;
        }
        const media = await directMedia(file, labels[kind], signal);
        check();
        if (!media) throw new Error('存储设置已变化，请重新确认后提交');
        if (!canvasMediaPath.test(media.url) || media.bytes !== file.size) throw new Error('素材上传回执不匹配');
        if (kind === 'image') normalized.set(media.url, file.size);
        seen.set(src, media.url);
        output.push(media.url);
      } catch (error) {
        check();
        throw new Error(labels[kind] + ' ' + (index + 1) + '（' + (error instanceof Error ? error.message : '原件直传失败') + '）');
      }
    }
    return output;
  }
  // Sequential to bound memory for multi-image/video jobs. Repeated slots
  // remain in position even when they share a single uploaded original.
  return {
    images: await convert(originals.images, 'image'),
    videos: await convert(originals.videos, 'video'),
    audios: await convert(originals.audios, 'audio'),
  };
}
