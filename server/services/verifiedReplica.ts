import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, unlink } from 'node:fs/promises';

async function digest(source: AsyncIterable<Uint8Array>, size: number) {
  const hash = createHash('sha256');
  let count = 0;
  for await (const chunk of source) {
    count += chunk.byteLength;
    if (count > size) throw new Error('副本超过原件大小');
    hash.update(chunk);
  }
  if (count !== size) throw new Error('副本长度与原件不符');
  return hash.digest('hex');
}

export async function verifyReplica(file: string, publicUrl: string, origin: {url:string; headers:Record<string,string>}) {
  const before = await lstat(file);
  if (!before.isFile() || !before.size) throw new Error('本地文件无效');
  const url = new URL(publicUrl);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('需要公开 HTTPS 地址');
  const video = /\.(mp4|m4v|webm|mov|mkv)$/i.test(file);
  const expected = await digest(createReadStream(file), before.size);
  for (const signed of [true, false]) {
    const response = await fetch(signed ? origin.url : publicUrl, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(120000),
      headers: signed ? origin.headers : { 'Accept-Encoding': 'identity', 'Cache-Control': 'no-cache' },
    });
    const length = response.headers.get('content-length');
    const type = response.headers.get('content-type')?.split(';')[0];
    const unusableVideo = video && !signed && (!length || !(type?.startsWith('video/') || type === 'application/octet-stream'));
    if (unusableVideo || response.status !== 200 || !response.body || response.headers.has('content-range')
        || (length !== null && Number(length) !== before.size)) {
      await response.body?.cancel();
      throw new Error((signed ? 'R2 原件' : '公网副本') + '读取不完整 HTTP ' + response.status);
    }
    if (await digest(response.body as unknown as AsyncIterable<Uint8Array>, before.size) !== expected)
      throw new Error((signed ? 'R2 原件' : '公网副本') + '内容校验失败');
  }
  // A CDN can return the full object while ignoring byte ranges. A video
  // without working ranges must retain the local seekable fallback.
  if (video) {
    const probe = await fetch(publicUrl, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(4500),
      headers: { Range: 'bytes=0-0', 'Accept-Encoding': 'identity' },
    });
    const mime = probe.headers.get('content-type')?.split(';')[0];
    if (probe.status !== 206 || probe.headers.get('content-range') !== 'bytes 0-0/' + before.size
        || probe.headers.get('content-length') !== '1' || !(mime?.startsWith('video/') || mime === 'application/octet-stream')) {
      await probe.body?.cancel();
      throw new Error('公网视频无法分段读取，保留本地副本');
    }
    if (!probe.body || await digest(probe.body as unknown as AsyncIterable<Uint8Array>, 1)
        !== await digest(createReadStream(file, {start: 0, end: 0}), 1)) throw new Error('视频分段响应不完整');
  }
  return async (allowed: (digest: string) => boolean) => {
    const now = await lstat(file);
    if (now.dev !== before.dev || now.ino !== before.ino || now.ctimeMs !== before.ctimeMs
        || now.mtimeMs !== before.mtimeMs || now.size !== before.size || !allowed(expected)) throw new Error('文件或存储配置变化，已保留本地副本');
    await unlink(file);
  };
}
