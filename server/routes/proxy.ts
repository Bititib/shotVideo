import { MAX_SOURCE_VIDEO_BYTES } from '../../shared/videoUpload.js';
import { Router, Request, Response, type RequestHandler } from 'express';
import { authMiddleware } from '../middleware/auth.js';
import { Readable, Transform } from 'stream';
import { pipeline } from 'node:stream/promises';
import ytdl from '@distube/ytdl-core';
import {
  assertSafePublicHttpUrl,
  safeFetch,
  SafeFetchError,
  type SafeFetchOptions,
} from '../utils/safeFetch.js';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';

export interface ProxyRouterDeps {
  auth?: RequestHandler;
  safeFetchImpl?: (url: string, options?: SafeFetchOptions) => Promise<globalThis.Response>;
}

function hostnameMatches(hostname: string, domains: string[]): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/, '');
  return domains.some(domain => host === domain || host.endsWith(`.${domain}`));
}

function normalizeMimeType(rawContentType: string | null): string {
  return String(rawContentType || '').split(';')[0].trim().toLowerCase();
}

function isAllowedImageMime(mime: string): boolean {
  return mime.startsWith('image/') && mime !== 'image/svg+xml';
}

function looksLikeVideoMagicBytes(buf: Buffer): boolean {
  if (buf.length < 4) return false;
  // MP4 / MOV / M4V / 3GP ISO BMFF box signature at offset 4
  if (buf.length >= 8) {
    const boxType = buf.subarray(4, 8).toString('ascii');
    if (boxType === 'ftyp' || boxType === 'moov' || boxType === 'mdat' || boxType === 'wide' || boxType === 'free') {
      return true;
    }
  }
  // WebM / MKV EBML header: 1A 45 DF A3
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return true;
  // FLV
  if (buf[0] === 0x46 && buf[1] === 0x4c && buf[2] === 0x56) return true;
  // AVI: RIFF....AVI
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'AVI ') {
    return true;
  }
  // Ogg / OGV
  if (buf.subarray(0, 4).toString('ascii') === 'OggS') return true;
  // MPEG-PS / MPEG-TS
  if (buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && (buf[3] === 0xba || buf[3] === 0xb3)) return true;
  if (buf.length >= 189 && buf[0] === 0x47 && buf[188] === 0x47) return true;
  return false;
}

async function streamWithByteLimit(input: Readable, res: Response, maxBytes: number, errorMessage: string) {
  let bytes = 0;
  await pipeline(
    input,
    new Transform({
      transform(chunk, _encoding, done) {
        bytes += chunk.length;
        if (bytes > maxBytes) return done(new SafeFetchError(errorMessage, 413, 'PAYLOAD_TOO_LARGE'));
        done(null, chunk);
      },
    }),
    res,
  );
}

function sendProxyError(res: Response, error: unknown, fallbackMessage: string) {
  if (res.headersSent) {
    res.end();
    return;
  }
  if (error instanceof SafeFetchError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  const status = typeof (error as any)?.status === 'number' ? (error as any).status : 502;
  const safeStatus = status >= 400 && status < 600 ? status : 502;
  const message = status >= 400 && status < 500 && typeof (error as any)?.message === 'string'
    ? (error as any).message
    : fallbackMessage;
  res.status(safeStatus).json({ error: message });
}

export function createProxyRouter(deps: ProxyRouterDeps = {}) {
  const router = Router();
  const auth = deps.auth ?? authMiddleware;
  const fetchSafe = deps.safeFetchImpl ?? safeFetch;

  // 视频提取代理
  router.post('/video', auth, async (req: Request, res: Response) => {
    try {
      const source = assertSafePublicHttpUrl(req.body?.url);
      let videoUrl = source.toString();

      if (hostnameMatches(source.hostname, ['tiktok.com', 'douyin.com'])) {
        const tikwmRes = await fetchSafe(
          `https://www.tikwm.com/api/?url=${encodeURIComponent(videoUrl)}`,
          { timeoutMs: 30_000 },
        );
        if (!tikwmRes.ok) {
          await tikwmRes.body?.cancel().catch(() => {});
          throw new SafeFetchError('无法解析该 TikTok/Douyin 链接，请确保链接公开可用。', 422, 'RESOLVE_FAILED');
        }
        const tikwmData: any = await tikwmRes.json();
        if (tikwmData?.data?.play && typeof tikwmData.data.play === 'string') {
          videoUrl = assertSafePublicHttpUrl(tikwmData.data.play).toString();
        } else {
          throw new SafeFetchError('无法解析该 TikTok/Douyin 链接，请确保链接公开可用。', 422, 'RESOLVE_FAILED');
        }
      } else if (hostnameMatches(source.hostname, ['youtube.com', 'youtu.be'])) {
        try {
          const info = await ytdl.getInfo(videoUrl);
          const format = ytdl.chooseFormat(info.formats, { quality: 'highest', filter: 'audioandvideo' });
          if (!format) {
            throw new SafeFetchError('找不到包含音视频的有效 YouTube 格式。', 422, 'YOUTUBE_NO_FORMAT');
          }

          if (format.contentLength && parseInt(format.contentLength, 10) > MAX_SOURCE_VIDEO_BYTES) {
            throw new SafeFetchError('视频文件过大，当前支持最高5 GB。', 413, 'PAYLOAD_TOO_LARGE');
          }

          res.setHeader('Content-Type', 'video/mp4');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          if (format.contentLength) {
            res.setHeader('Content-Length', format.contentLength);
          }

          const videoStream = ytdl.downloadFromInfo(info, { format });
          await streamWithByteLimit(videoStream, res, MAX_SOURCE_VIDEO_BYTES, '视频文件超过 5 GB');
          return;
        } catch (e: any) {
          if (e instanceof SafeFetchError) throw e;
          if (String(e?.message || '').includes('Sign in to confirm')) {
            throw new SafeFetchError('YouTube 触发了反机器人验证，建议下载原始视频后通过本地上传导入。', 422, 'YOUTUBE_AUTH');
          }
          throw new SafeFetchError('无法解析该 YouTube 链接，请稍后重试或通过本地上传导入。', 502, 'YOUTUBE_FAILED');
        }
      }

      const videoRes = await fetchSafe(videoUrl, {
        headers: {
          'User-Agent': DEFAULT_UA,
          'Referer': source.toString(),
        },
        timeoutMs: 30_000,
      });

      if (!videoRes.ok) {
        await videoRes.body?.cancel().catch(() => {});
        throw new SafeFetchError('无法获取目标视频流', 502, 'UPSTREAM_BAD_STATUS');
      }

      const contentLength = videoRes.headers.get('content-length');
      if (contentLength && parseInt(contentLength, 10) > MAX_SOURCE_VIDEO_BYTES) {
        await videoRes.body?.cancel().catch(() => {});
        throw new SafeFetchError('视频文件过大，当前支持最高5 GB。', 413, 'PAYLOAD_TOO_LARGE');
      }

      if (!videoRes.body) {
        throw new SafeFetchError('目标链接未返回有效的视频流', 422, 'EMPTY_BODY');
      }

      const mime = normalizeMimeType(videoRes.headers.get('content-type'));
      if (!mime.startsWith('video/') && mime !== 'application/octet-stream') {
        await videoRes.body.cancel().catch(() => {});
        throw new SafeFetchError('目标链接未返回有效的视频流', 422, 'INVALID_MEDIA_TYPE');
      }

      const nodeStream = Readable.fromWeb(videoRes.body as any);

      if (mime === 'application/octet-stream') {
        // Peek initial bytes to ensure octet-stream actually contains video data.
        const iterator = nodeStream[Symbol.asyncIterator]();
        const first = await iterator.next();
        if (first.done || !first.value) {
          throw new SafeFetchError('目标链接未返回有效的视频流', 422, 'EMPTY_BODY');
        }
        const firstBuf = Buffer.isBuffer(first.value) ? first.value : Buffer.from(first.value);
        if (!looksLikeVideoMagicBytes(firstBuf)) {
          nodeStream.destroy();
          throw new SafeFetchError('目标链接未返回有效的视频流', 422, 'INVALID_MEDIA_TYPE');
        }

        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        if (contentLength) res.setHeader('Content-Length', contentLength);

        const combined = Readable.from((async function* () {
          yield firstBuf;
          while (true) {
            const next = await iterator.next();
            if (next.done) break;
            yield next.value;
          }
        })());
        await streamWithByteLimit(combined, res, MAX_SOURCE_VIDEO_BYTES, '视频文件超过 5 GB');
        return;
      }

      res.setHeader('Content-Type', mime);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (contentLength) res.setHeader('Content-Length', contentLength);

      await streamWithByteLimit(nodeStream, res, MAX_SOURCE_VIDEO_BYTES, '视频文件超过 5 GB');
    } catch (error: unknown) {
      console.error('Video extraction error:', error);
      sendProxyError(res, error, '视频提取失败，请检查链接是否公开可用');
    }
  });

  // 图片提取代理
  router.post('/image', auth, async (req: Request, res: Response) => {
    try {
      const source = assertSafePublicHttpUrl(req.body?.url);
      const mode = req.body?.mode;
      let imageUrl = source.toString();
      let images: string[] = [imageUrl];
      let audioUrl = '';
      let audioTitle = '';
      let audioAuthor = '';

      if (hostnameMatches(source.hostname, ['tiktok.com', 'douyin.com'])) {
        const tikwmRes = await fetchSafe(
          `https://www.tikwm.com/api/?url=${encodeURIComponent(imageUrl)}`,
          { timeoutMs: 30_000 },
        );
        if (!tikwmRes.ok) {
          await tikwmRes.body?.cancel().catch(() => {});
          throw new SafeFetchError('图文链接解析失败，请确保链接公开可用。', 422, 'RESOLVE_FAILED');
        }
        const tikwmData: any = await tikwmRes.json();
        if (!tikwmData?.data) {
          throw new SafeFetchError('图文链接解析未返回图片数据', 422, 'RESOLVE_EMPTY');
        }
        if (tikwmData.data.images?.length > 0) {
          if (!Array.isArray(tikwmData.data.images)) {
            throw new SafeFetchError('图文链接返回的图片列表格式不正确', 422, 'RESOLVE_INVALID');
          }
          images = tikwmData.data.images.map((value: unknown) => assertSafePublicHttpUrl(value).toString());
          imageUrl = images[0];
        } else if (tikwmData.data.cover) {
          imageUrl = assertSafePublicHttpUrl(tikwmData.data.cover).toString();
          images = [imageUrl];
        } else {
          throw new SafeFetchError('无法解析该链接的图片。', 422, 'RESOLVE_EMPTY');
        }

        const rawAudio = tikwmData.data.music_info?.play || tikwmData.data.music || '';
        if (typeof rawAudio === 'string' && rawAudio.trim()) {
          try {
            audioUrl = assertSafePublicHttpUrl(rawAudio).toString();
          } catch {
            audioUrl = '';
          }
        }
        if (tikwmData.data.music_info) {
          audioTitle = String(tikwmData.data.music_info.title || '');
          audioAuthor = String(tikwmData.data.music_info.author || '');
        }
      }

      // Listing is read-only: do not download or analyze a default first image.
      if (mode === 'list') return res.json({ images, audioUrl, audioTitle, audioAuthor });

      const imageRes = await fetchSafe(imageUrl, {
        headers: {
          'User-Agent': DEFAULT_UA,
          'Referer': source.toString(),
        },
        timeoutMs: 20_000,
      });

      if (!imageRes.ok) {
        await imageRes.body?.cancel().catch(() => {});
        throw new SafeFetchError('无法获取目标图片', 502, 'UPSTREAM_BAD_STATUS');
      }

      const mime = normalizeMimeType(imageRes.headers.get('content-type'));
      if (!isAllowedImageMime(mime)) {
        await imageRes.body?.cancel().catch(() => {});
        throw new SafeFetchError('目标链接未返回有效的图片数据', 422, 'INVALID_MEDIA_TYPE');
      }

      const contentLength = imageRes.headers.get('content-length');
      if (contentLength && parseInt(contentLength, 10) > MAX_IMAGE_BYTES) {
        await imageRes.body?.cancel().catch(() => {});
        throw new SafeFetchError('图片文件过大，请使用小于10MB的图片', 413, 'PAYLOAD_TOO_LARGE');
      }

      if (!imageRes.body) {
        throw new SafeFetchError('目标链接未返回有效的图片数据', 422, 'EMPTY_BODY');
      }

      res.setHeader('Content-Type', mime);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (contentLength) res.setHeader('Content-Length', contentLength);

      const exposeHeaders = ['X-Audio-Url'];
      if (audioUrl) res.setHeader('X-Audio-Url', encodeURIComponent(audioUrl));
      if (audioTitle) { exposeHeaders.push('X-Audio-Title'); res.setHeader('X-Audio-Title', encodeURIComponent(audioTitle)); }
      if (audioAuthor) { exposeHeaders.push('X-Audio-Author'); res.setHeader('X-Audio-Author', encodeURIComponent(audioAuthor)); }
      if (exposeHeaders.length > 0) res.setHeader('Access-Control-Expose-Headers', exposeHeaders.join(', '));

      await streamWithByteLimit(
        Readable.fromWeb(imageRes.body as any),
        res,
        MAX_IMAGE_BYTES,
        '图片文件过大，请使用小于10MB的图片',
      );
    } catch (error: unknown) {
      console.error('Image extraction error:', error);
      sendProxyError(res, error, '图片提取失败，请检查链接是否公开可用');
    }
  });

  return router;
}

export default createProxyRouter();
