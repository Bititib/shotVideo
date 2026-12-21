import { REFERENCE_IMAGE_CHUNK_BYTES } from '../../../shared/referenceImage';
import { getAuthSession, invalidateAuthSession, isCurrentAuthSession } from './authSession';

// Serialised by normalizeImageFile. Keep progress outside React's canvas tree.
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
  const check = () => {
    if (!isCurrentAuthSession(session)) throw new Error('登录状态已改变，请重新选择图片');
  };
  const params = new URLSearchParams({
    uploadId: crypto.randomUUID(), total: String(file.size),
    maxDimension: String(maxDimension), maxBytes: String(maxBytes),
  });
  try {
    let retries = 0;
    for (let offset = 0; offset < file.size;) {
      check();
      const end = Math.min(offset + REFERENCE_IMAGE_CHUNK_BYTES, file.size);
      const last = end === file.size;
      report(last ? 99 : Math.floor(100 * offset / file.size));
      params.set('offset', String(offset));
      const controller = new AbortController();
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
          if (retries && response.status === 409 && data.offset === end) {
            offset = end;
            retries = 0;
            continue;
          }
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
          return { blob, width, height };
        }
        if ((await response.json()).offset !== end) throw new Error('图片分片接收不完整，请重新上传');
        offset = end;
        retries = 0;
      } catch (error) {
        // Only retry transport failures on intermediate chunks of this file.
        if (!last && (controller.signal.aborted || error instanceof TypeError) && retries < 2) {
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
    report(null);
  }
}
