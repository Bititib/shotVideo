import { REFERENCE_IMAGE_CHUNK_BYTES, REFERENCE_IMAGE_FAST_CHUNK } from '../../../shared/referenceImage';
import { getAuthSession, invalidateAuthSession, isCurrentAuthSession } from './authSession';

// Serialised by normalizeImageFile. Keep progress outside React's canvas tree.
let cancel: (() => void) | undefined;
export function cancelImageUpload() { cancel?.(); }
const interrupted = new WeakMap<File, { params: URLSearchParams; offset: number; session: ReturnType<typeof getAuthSession> }>();
let progress: number | null = null;
const listeners = new Set<() => void>();
export function subscribeImageUpload(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const imageUploadProgress = () => progress;
function report(value: number | null) {
  if (progress === value) return;
  progress = value;
  listeners.forEach(listener => listener());
}

/** The upload ID is scoped to this one file. Never attach a later account's token. */
export async function uploadLargeImage(file: File, maxDimension: number, maxBytes: number, session: ReturnType<typeof getAuthSession>) {
  if (!session.token) throw new Error('请先登录后再上传大图');
  let cancelled = false;
  let active: AbortController | undefined;
  const check = () => {
    if (cancelled) throw new DOMException('已取消图片上传', 'AbortError');
    if (!isCurrentAuthSession(session)) throw new Error('登录状态已改变，请重新选择图片');
  };
  const previous = interrupted.get(file);
  const resume = previous && isCurrentAuthSession(previous.session)
    && previous.params.get('maxDimension') === String(maxDimension) && previous.params.get('maxBytes') === String(maxBytes) ? previous : undefined;
  const params = resume?.params ?? new URLSearchParams({
    fast: file.size >= 32 * 1024 ** 2 ? '1' : '0', resume: '1',
    uploadId: crypto.randomUUID(), total: String(file.size),
    maxDimension: String(maxDimension), maxBytes: String(maxBytes),
  });
  cancel = () => {
    cancelled = true;
    active?.abort();
    interrupted.delete(file);
    if (isCurrentAuthSession(session)) void fetch('/api/reference-images/chunk?' + params, {
      method: 'DELETE', redirect: 'error', headers: { Authorization: 'Bearer ' + session.token },
    }).catch(() => {});
  };
  try {
    let retries = 0, busyUntil = 0;
    for (let offset = resume?.offset ?? 0; offset < file.size;) {
      check();
      const deadline = Date.now() + 120000;
      while (typeof navigator !== 'undefined' && navigator.onLine === false && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 500));
        check();
      }
      const fast = params.get('fast') === '1';
      const end = Math.min(offset + (fast ? REFERENCE_IMAGE_FAST_CHUNK : REFERENCE_IMAGE_CHUNK_BYTES), file.size);
      const last = end === file.size;
      params.set('offset', String(offset));
      interrupted.set(file, { params, offset, session });
      report(last ? 99 : Math.floor(100 * offset / file.size));
      check();
      const controller = new AbortController();
      active = controller;
      const timer = setTimeout(() => controller.abort(), last ? 240_000 : 90_000);
      try {
        const response = await fetch('/api/reference-images/chunk?' + params, {
          method: 'POST', redirect: 'error', signal: controller.signal,
          headers: { Authorization: 'Bearer ' + session.token, 'Content-Type': 'application/octet-stream' },
          body: file.slice(offset, end),
        });
        check();
        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          // The previous acknowledgement may have been lost. The server
          // checks owner, UUID, size, compression settings and exact offset.
          if (fast && response.status === 413) { params.set('fast', '0'); continue; }
          if (response.status === 409 && data.busy) {
            busyUntil ||= Date.now() + 180000;
            if (Date.now() < busyUntil) {
              await new Promise(resolve => setTimeout(resolve, 2000));
              continue;
            }
          }
          if ([502, 503, 504].includes(response.status)) {
            throw new TypeError('分片暂时不可用（HTTP ' + response.status + '）');
          }
          if (!last && (retries || resume) && response.status === 409 && data.offset === end) {
            offset = end;
            retries = 0;
            continue;
          }
          // A rejected upload no longer has a partial file on the server.
          if (response.status === 507 || response.status === 422 || response.status === 409) interrupted.delete(file);
          if (response.status === 401) invalidateAuthSession(session);
          throw new Error(data.error || '大图上传失败（HTTP ' + response.status + '）');
        }
        if (last) {
          const width = Number(response.headers.get('X-Image-Width'));
          const height = Number(response.headers.get('X-Image-Height'));
          if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= maxDimension)
            || response.headers.get('content-type')?.split(';')[0] !== 'image/jpeg') {
            throw new Error('大图处理结果的格式或尺寸无效');
          }
          const blob = await response.blob();
          check();
          if (!blob.size || blob.size > maxBytes) throw new Error('大图处理结果大小异常');
          interrupted.delete(file);
          return { blob, width, height };
        }
        if ((await response.json()).offset !== end) throw new Error('图片分片接收不完整，请重新上传');
        offset = end;
        retries = busyUntil = 0;
      } catch (error) {
        check();
        if ((controller.signal.aborted || error instanceof TypeError || error instanceof SyntaxError) && retries < 3) {
          await new Promise(resolve => setTimeout(resolve, ++retries * 400));
          continue;
        }
        if (controller.signal.aborted) throw new Error('图片上传或压缩超时，请重新上传');
        throw error;
      } finally {
        clearTimeout(timer);
      }
    }
    throw new Error('图片内容为空');
  } finally {
    cancel = undefined;
    report(null);
  }
}
