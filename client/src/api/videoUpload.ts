import { api } from './client';
import { getAuthSession, isCurrentAuthSession } from './authSession';
import { MAX_SOURCE_VIDEO_BYTES, VIDEO_CHUNK_BYTES } from '../../../shared/videoUpload';

async function hash(blob: Blob) {
  const bytes = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
}

// Hash every block so reselecting a different video with the same name and size
// cannot append it to a partial upload. Keep only one block in memory at a time.
export async function videoBody(form: FormData, progress?: (percent: number) => void) {
  const file = form.get('file');
  if (!(file instanceof File) || file.size <= VIDEO_CHUNK_BYTES) return form;
  if (file.size > MAX_SOURCE_VIDEO_BYTES) throw new Error('视频最大 5 GB');
  const session = getAuthSession();
  const check = () => {
    if (!session.token || !isCurrentAuthSession(session)) throw new Error('登录状态已改变，请重新选择视频');
  };
  const digests: string[] = [];
  for (let at = 0; at < file.size; at += VIDEO_CHUNK_BYTES) {
    check();
    digests.push(await hash(file.slice(at, at + VIDEO_CHUNK_BYTES)));
    progress?.(Math.floor(10 * at / file.size));
  }
  const uploadId = await hash(new Blob([digests.join('')]));
  const status = () => api.post<{ offset: number }>('/video-uploads/status', { uploadId, total: file.size });
  check();
  let { offset } = await status();
  let retries = 0;
  while (offset < file.size) {
    check();
    const chunk = file.slice(offset, offset + VIDEO_CHUNK_BYTES);
    const body = new FormData();
    body.append('uploadId', uploadId);
    body.append('chunk', chunk);
    body.append('offset', String(offset));
    body.append('total', String(file.size));
    body.append('digest', digests[offset / VIDEO_CHUNK_BYTES]);
    try {
      const reply = await api.post<{ offset: number }>('/video-uploads/chunk', body);
      offset = reply.offset;
      retries = 0;
    } catch (err: any) {
      if ((err.status && err.status !== 409 && err.status < 500) || ++retries > 2) throw err;
      check();
      offset = (await status()).offset;
    }
    progress?.(10 + Math.floor(90 * offset / file.size));
  }
  check();
  const { file: ignored, ...fields } = Object.fromEntries(form.entries());
  const ext = file.name.split('.').pop()?.toLowerCase();
  const mimetype = file.type && file.type !== 'application/octet-stream' ? file.type :
    ext === 'mov' ? 'video/quicktime' : ext === 'webm' ? 'video/webm' : ext === 'avi' ? 'video/x-msvideo' : 'video/mp4';
  return { ...fields, uploadId, size: file.size, filename: file.name, mimetype };
}
