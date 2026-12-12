import { MAX_SOURCE_VIDEO_BYTES, VIDEO_TRANSFER_TIMEOUT_MS } from '../../shared/videoUpload.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import dns from 'node:dns/promises';
import net from 'node:net';
import fs from 'node:fs/promises';
import { createWriteStream, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const execFileAsync = promisify(execFile);

export const SAMPLE_IMPORT_URLS = new Set([
  'https://sample.local/rainy-letter.mp4',
  '/demo/sample.mp4',
]);

export const MAX_IMPORT_BYTES = MAX_SOURCE_VIDEO_BYTES;
const DIRECT_DOWNLOAD_TIMEOUT_MS = VIDEO_TRANSFER_TIMEOUT_MS;
const YTDLP_TIMEOUT_MS = VIDEO_TRANSFER_TIMEOUT_MS;
const PARSER_API_TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 6;
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export type VideoPlatform =
  | 'sample'
  | 'tiktok'
  | 'douyin'
  | 'xiaohongshu'
  | 'kuaishou'
  | 'bilibili'
  | 'youtube'
  | 'instagram'
  | 'weibo'
  | 'direct'
  | 'generic';

export interface ExtractedImportUrl {
  kind: 'sample' | 'external';
  url: string;
  platform: VideoPlatform;
}

export interface ImportedVideoFile {
  filePath: string;
  tempDir: string;
  title: string;
  size: number;
  platform: VideoPlatform;
  sourceUrl: string;
}

export class VideoImportError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 422, code = 'VIDEO_IMPORT_ERROR') {
    super(message);
    this.name = 'VideoImportError';
    this.status = status;
    this.code = code;
  }
}

export interface VideoImportDependencies {
  lookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
  fetchFn?: typeof fetch;
  runYtDlp?: (bin: string, args: string[], cwd: string) => Promise<{ stdout: string; stderr: string }>;
  env?: NodeJS.ProcessEnv;
}

const DIRECT_VIDEO_EXT_RE = /\.(mp4|mov|webm|m4v|mkv)(?:$|[?#])/i;

const PLATFORM_RULES: Array<{ platform: VideoPlatform; pattern: RegExp }> = [
  { platform: 'tiktok', pattern: /(^|\.)(tiktok\.com|tiktokv\.com)$/i },
  { platform: 'douyin', pattern: /(^|\.)(douyin\.com|iesdouyin\.com)$/i },
  { platform: 'xiaohongshu', pattern: /(^|\.)(xiaohongshu\.com|xhslink\.com)$/i },
  { platform: 'kuaishou', pattern: /(^|\.)(kuaishou\.com|chenzhongtech\.com)$/i },
  { platform: 'bilibili', pattern: /(^|\.)(bilibili\.com|b23\.tv|bili2233\.cn)$/i },
  { platform: 'youtube', pattern: /(^|\.)(youtube\.com|youtu\.be)$/i },
  { platform: 'instagram', pattern: /(^|\.)(instagram\.com|instagr\.am)$/i },
  { platform: 'weibo', pattern: /(^|\.)(weibo\.com|weibo\.cn)$/i },
];

const PLATFORM_LABELS: Record<VideoPlatform, string> = {
  sample: '示例视频',
  tiktok: 'TikTok',
  douyin: '抖音',
  xiaohongshu: '小红书',
  kuaishou: '快手',
  bilibili: 'B站',
  youtube: 'YouTube',
  instagram: 'Instagram',
  weibo: '微博',
  direct: '视频直链',
  generic: '外链视频',
};

export function detectVideoPlatform(rawUrl: string): VideoPlatform {
  const trimmed = rawUrl.trim();
  if (SAMPLE_IMPORT_URLS.has(trimmed)) return 'sample';

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return 'generic';
  }

  const host = parsed.hostname.toLowerCase();
  for (const rule of PLATFORM_RULES) {
    if (rule.pattern.test(host)) return rule.platform;
  }

  if (DIRECT_VIDEO_EXT_RE.test(parsed.pathname)) {
    return 'direct';
  }

  return 'generic';
}

export function extractImportUrl(rawInput: string | undefined | null): ExtractedImportUrl {
  const text = String(rawInput ?? '').trim();
  if (!text) {
    throw new VideoImportError('请粘贴视频链接或短视频平台分享口令', 422, 'EMPTY_URL');
  }

  if (SAMPLE_IMPORT_URLS.has(text)) {
    return { kind: 'sample', url: text, platform: 'sample' };
  }

  // Extract first http(s) URL even when pasted inside Douyin/TikTok/XHS/Kuaishou share copy.
  const match = text.match(/https?:\/\/[^\s<>"'`，。！？；：、（）【】《》]+/i);
  if (!match) {
    throw new VideoImportError(
      '未识别到有效的视频链接，请粘贴 http/https 视频直链或 TikTok/抖音/小红书/快手/B站 分享链接',
      422,
      'INVALID_URL',
    );
  }

  const cleaned = match[0].replace(/[),.;:!?\]}]+$/g, '');
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new VideoImportError('视频链接格式无效，请检查后重试', 422, 'INVALID_URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new VideoImportError('仅支持 http 或 https 视频链接', 422, 'UNSUPPORTED_PROTOCOL');
  }

  const normalized = parsed.toString();
  if (SAMPLE_IMPORT_URLS.has(normalized)) {
    return { kind: 'sample', url: normalized, platform: 'sample' };
  }

  return {
    kind: 'external',
    url: normalized,
    platform: detectVideoPlatform(normalized),
  };
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // Link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking
  if (a >= 224) return true; // Multicast / reserved
  return false;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const version = net.isIP(normalized);
  if (version === 4) return isPrivateIpv4(normalized);
  if (version === 6) {
    if (normalized === '::' || normalized === '::1') return true;
    if (normalized.startsWith('::ffff:')) {
      const mapped = normalized.slice('::ffff:'.length);
      if (net.isIP(mapped) === 4) return isPrivateIpv4(mapped);
    }
    if (/^(fc|fd)/i.test(normalized)) return true; // Unique local
    if (/^fe[89ab]/i.test(normalized)) return true; // Link-local
    if (/^ff/i.test(normalized)) return true; // Multicast
    return false;
  }
  return true;
}

export async function assertSafePublicUrl(
  rawUrl: string,
  deps: Pick<VideoImportDependencies, 'lookup'> = {},
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new VideoImportError('视频链接格式无效', 422, 'INVALID_URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new VideoImportError('仅支持 http 或 https 链接', 422, 'UNSUPPORTED_PROTOCOL');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new VideoImportError('不允许导入内网或本地地址', 422, 'SSRF_BLOCKED');
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new VideoImportError('不允许导入内网或保留 IP 地址', 422, 'SSRF_BLOCKED');
    }
    return parsed;
  }

  const lookupFn =
    deps.lookup ||
    (async (hostname: string) => dns.lookup(hostname, { all: true }));

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await lookupFn(host);
  } catch {
    throw new VideoImportError(`无法解析链接域名：${host}`, 422, 'DNS_FAILED');
  }

  if (!addresses.length) {
    throw new VideoImportError(`无法解析链接域名：${host}`, 422, 'DNS_FAILED');
  }

  for (const entry of addresses) {
    if (isPrivateOrReservedIp(entry.address)) {
      throw new VideoImportError('不允许导入指向内网地址的链接', 422, 'SSRF_BLOCKED');
    }
  }

  return parsed;
}

function sanitizeTitle(raw: string | undefined, platform: VideoPlatform): string {
  const cleaned = String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned) return cleaned.slice(0, 100);
  return `链接导入 · ${PLATFORM_LABELS[platform]}`;
}

function titleFromUrlPath(url: URL, platform: VideoPlatform): string {
  const base = path.basename(url.pathname).replace(/\.[a-z0-9]{2,5}$/i, '');
  try {
    const decoded = decodeURIComponent(base).trim();
    if (decoded && decoded.length >= 2 && decoded !== 'video') {
      return sanitizeTitle(decoded, platform);
    }
  } catch {
    // ignore invalid URI encoding
  }
  return `链接导入 · ${PLATFORM_LABELS[platform]}`;
}

async function downloadDirectVideo(
  url: string,
  tempDir: string,
  platform: VideoPlatform,
  deps: VideoImportDependencies,
  extraHeaders: Record<string, string> = {},
): Promise<{ filePath: string; title: string; size: number } | null> {
  const fetchFn = deps.fetchFn || fetch;
  let currentUrl = url;
  let response: Response | null = null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DIRECT_DOWNLOAD_TIMEOUT_MS);

  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const safeUrl = await assertSafePublicUrl(currentUrl, deps);
      response = await fetchFn(safeUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': BROWSER_USER_AGENT,
          Accept: 'video/mp4,video/webm,video/quicktime,video/*,*/*;q=0.8',
          ...extraHeaders,
        },
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) break;
        currentUrl = new URL(location, safeUrl).toString();
        continue;
      }
      break;
    }

    if (!response) {
      throw new VideoImportError('下载视频失败：未收到响应', 502, 'DOWNLOAD_FAILED');
    }

    if (!response.ok) {
      if (platform === 'direct') {
        throw new VideoImportError(`视频直链下载失败（HTTP ${response.status}）`, 422, 'HTTP_ERROR');
      }
      return null;
    }

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    const isHtml = contentType.includes('text/html') || contentType.includes('application/xhtml');
    const isJson = contentType.includes('application/json');
    const isVideoLike =
      contentType.startsWith('video/') ||
      contentType.includes('application/octet-stream') ||
      contentType.includes('binary/octet-stream') ||
      DIRECT_VIDEO_EXT_RE.test(new URL(currentUrl).pathname);

    if (isHtml || isJson || !isVideoLike) {
      // Not a direct video stream — let yt-dlp / parser handle webpage URLs.
      try {
        await response.body?.cancel();
      } catch {
        // ignore cancel error
      }
      return null;
    }

    const contentLength = Number(response.headers.get('content-length') || 0);
    if (contentLength > MAX_IMPORT_BYTES) {
      try {
        await response.body?.cancel();
      } catch {
        // ignore
      }
      throw new VideoImportError('远程视频超过 5 GB 大小上限', 422, 'FILE_TOO_LARGE');
    }

    if (!response.body) {
      throw new VideoImportError('远程视频响应为空', 422, 'EMPTY_BODY');
    }

    const destPath = path.join(tempDir, 'direct-source.mp4');
    let downloaded = 0;

    const nodeStream = Readable.fromWeb(response.body as any);
    nodeStream.on('data', (chunk: Buffer) => {
      downloaded += chunk.length;
      if (downloaded > MAX_IMPORT_BYTES) {
        nodeStream.destroy(new VideoImportError('远程视频超过 5 GB 大小上限', 422, 'FILE_TOO_LARGE'));
      }
    });

    await pipeline(nodeStream, createWriteStream(destPath));
    const stat = await fs.stat(destPath);
    if (stat.size <= 0) {
      throw new VideoImportError('下载到的视频文件为空', 422, 'EMPTY_FILE');
    }

    return {
      filePath: destPath,
      title: titleFromUrlPath(new URL(currentUrl), platform),
      size: stat.size,
    };
  } catch (err: any) {
    if (err instanceof VideoImportError) throw err;
    if (err?.name === 'AbortError') {
      throw new VideoImportError('视频直链下载超时，请检查链接速度或改用本地上传', 504, 'DOWNLOAD_TIMEOUT');
    }
    if (platform === 'direct') {
      throw new VideoImportError(`视频直链下载失败：${err?.message || '网络错误'}`, 422, 'DOWNLOAD_FAILED');
    }
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function summarizeYtDlpError(stderr: string, platform: VideoPlatform): string {
  const clean = stderr
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .filter(line => !line.startsWith('WARNING:'))
    .slice(-3)
    .join(' | ')
    .slice(0, 260);

  const label = PLATFORM_LABELS[platform];
  if (/fresh cookies|cookies|sign in|login required|not logged in/i.test(stderr)) {
    return `${label}链接触发平台登录校验，服务器需配置 Cookie（VIDEO_IMPORT_COOKIES_FILE）或第三方解析接口（VIDEO_IMPORT_PARSER_API_URL），也可先保存视频到本地后上传。详情：${clean}`;
  }
  if (/timed out|connection refused|network is unreachable|proxy|ssl|eof occurred/i.test(stderr)) {
    return `${label}链接访问失败（可能受服务器网络区域限制，可配置 VIDEO_IMPORT_PROXY 代理后重试）。详情：${clean}`;
  }
  if (/unsupported url/i.test(stderr)) {
    return `暂不支持解析该链接页面，请确认粘贴的是单条视频链接，或先下载到本地后上传。`;
  }
  if (/file is larger than max-filesize/i.test(stderr)) {
    return '该视频体积超过 5 GB 导入上限，请导入 5 GB 以内的短视频';
  }
  return `${label}视频解析下载失败${clean ? `：${clean}` : '，请确认链接公开可访问或改用本地上传'}`;
}

async function downloadWithYtDlp(
  url: string,
  tempDir: string,
  platform: VideoPlatform,
  deps: VideoImportDependencies,
): Promise<{ filePath: string; title: string; size: number }> {
  const envVars = deps.env || process.env;
  const bin = envVars.VIDEO_IMPORT_YTDLP_BIN?.trim() || 'yt-dlp';
  const proxy = envVars.VIDEO_IMPORT_PROXY?.trim();
  const cookiesFile = envVars.VIDEO_IMPORT_COOKIES_FILE?.trim();

  const outputTemplate = path.join(tempDir, 'media.%(ext)s');
  const args = [
    '--no-playlist',
    '--max-filesize', String(MAX_IMPORT_BYTES),
    '--no-warnings',
    '--no-progress',
    '--socket-timeout',
    '25',
    '-f',
    'bv*[ext=mp4][height<=1080]+ba[ext=m4a]/b[ext=mp4][height<=1080]/bv*[height<=1080]+ba/b[height<=1080]/best[ext=mp4]/best',
    '--merge-output-format',
    'mp4',
    '--remux-video',
    'mp4',
    '--user-agent',
    BROWSER_USER_AGENT,
    '-o',
    outputTemplate,
    '--print',
    'after_move:TITLE:%(title)s',
    '--print',
    'after_move:PATH:%(filepath)s',
  ];

  if (proxy) {
    args.push('--proxy', proxy);
  }
  if (cookiesFile && existsSync(cookiesFile)) {
    args.push('--cookies', cookiesFile);
  }
  args.push('--', url);

  const runner =
    deps.runYtDlp ||
    (async (cmd: string, cmdArgs: string[], cwd: string) =>
      execFileAsync(cmd, cmdArgs, {
        cwd,
        timeout: YTDLP_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      }));

  let stdout = '';
  try {
    const res = await runner(bin, args, tempDir);
    stdout = res.stdout || '';
  } catch (err: any) {
    if (err?.code === 'ENOENT') {
      throw new VideoImportError(
        `当前服务器未安装 yt-dlp，暂无法解析${PLATFORM_LABELS[platform]}链接（请重新构建 Docker 镜像或在服务器安装 yt-dlp，也可直接上传本地视频）`,
        503,
        'YTDLP_NOT_INSTALLED',
      );
    }
    if (err?.killed || err?.signal === 'SIGTERM') {
      throw new VideoImportError(
        `${PLATFORM_LABELS[platform]}视频解析超时，请稍后重试或改用本地上传`,
        504,
        'YTDLP_TIMEOUT',
      );
    }
    const stderr = String(err?.stderr || err?.message || '');
    throw new VideoImportError(summarizeYtDlpError(stderr, platform), 422, 'YTDLP_FAILED');
  }

  let parsedTitle = '';
  let parsedPath = '';
  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith('TITLE:')) parsedTitle = line.slice('TITLE:'.length).trim();
    if (line.startsWith('PATH:')) parsedPath = line.slice('PATH:'.length).trim();
  }

  let filePath = parsedPath && existsSync(parsedPath) ? parsedPath : '';
  if (!filePath) {
    const entries = await fs.readdir(tempDir);
    const candidate = entries.find(name => /\.(mp4|mov|webm|mkv|m4v)$/i.test(name));
    if (candidate) filePath = path.join(tempDir, candidate);
  }

  if (!filePath || !existsSync(filePath)) {
    throw new VideoImportError(
      `${PLATFORM_LABELS[platform]}链接解析完成但未获取到视频文件（可能是图文笔记或非公开视频）`,
      422,
      'NO_VIDEO_FOUND',
    );
  }

  const stat = await fs.stat(filePath);
  if (stat.size <= 0) {
    throw new VideoImportError('解析到的视频文件为空', 422, 'EMPTY_FILE');
  }
  if (stat.size > MAX_IMPORT_BYTES) {
    throw new VideoImportError('远程视频超过 5 GB 大小上限', 422, 'FILE_TOO_LARGE');
  }

  return {
    filePath,
    title: sanitizeTitle(parsedTitle, platform),
    size: stat.size,
  };
}

function extractUrlFromParserPayload(payload: any): { videoUrl: string; title?: string } | null {
  if (!payload || typeof payload !== 'object') return null;
  const candidates = [payload, payload.data, payload.result, payload.video].filter(
    v => v && typeof v === 'object',
  );
  for (const obj of candidates) {
    const rawUrl =
      obj.nwm_video_url ||
      obj.video_url ||
      obj.videoUrl ||
      obj.play_url ||
      obj.playUrl ||
      obj.play ||
      obj.hdplay ||
      obj.wmplay ||
      obj.download_url ||
      obj.url;
    if (typeof rawUrl === 'string' && /^https?:\/\//i.test(rawUrl.trim())) {
      const title =
        typeof obj.title === 'string'
          ? obj.title
          : typeof obj.desc === 'string'
            ? obj.desc
            : undefined;
      return { videoUrl: rawUrl.trim(), title };
    }
  }
  return null;
}

async function downloadViaParserApi(
  url: string,
  tempDir: string,
  platform: VideoPlatform,
  deps: VideoImportDependencies,
): Promise<{ filePath: string; title: string; size: number } | null> {
  const envVars = deps.env || process.env;
  const apiTemplate = envVars.VIDEO_IMPORT_PARSER_API_URL?.trim();
  if (!apiTemplate) return null;

  const apiUrl = apiTemplate.includes('{url}')
    ? apiTemplate.replace('{url}', encodeURIComponent(url))
    : `${apiTemplate}${apiTemplate.includes('?') ? '&' : '?'}url=${encodeURIComponent(url)}`;

  await assertSafePublicUrl(apiUrl, deps);

  const fetchFn = deps.fetchFn || fetch;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': BROWSER_USER_AGENT,
  };
  const apiKey = envVars.VIDEO_IMPORT_PARSER_API_KEY?.trim();
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
    headers['x-api-key'] = apiKey;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PARSER_API_TIMEOUT_MS);
  try {
    const resp = await fetchFn(apiUrl, { method: 'GET', headers, signal: controller.signal });
    if (!resp.ok) return null;
    const json = await resp.json().catch(() => null);
    const extracted = extractUrlFromParserPayload(json);
    if (!extracted) return null;

    const downloaded = await downloadDirectVideo(extracted.videoUrl, tempDir, 'direct', deps);
    if (!downloaded) return null;
    return {
      ...downloaded,
      title: sanitizeTitle(extracted.title || downloaded.title, platform),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function importVideoFromUrl(
  rawInput: string | undefined | null,
  deps: VideoImportDependencies = {},
): Promise<ImportedVideoFile> {
  const extracted = extractImportUrl(rawInput);
  if (extracted.kind === 'sample') {
    throw new VideoImportError('示例链接应由路由直接处理', 400, 'SAMPLE_URL');
  }

  await assertSafePublicUrl(extracted.url, deps);

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'video-url-import-'));
  try {
    // 1. Direct video file URL or generic URL that serves a raw video stream.
    if (extracted.platform === 'direct' || extracted.platform === 'generic') {
      const direct = await downloadDirectVideo(extracted.url, tempDir, extracted.platform, deps);
      if (direct) {
        return {
          ...direct,
          tempDir,
          platform: extracted.platform,
          sourceUrl: extracted.url,
        };
      }
    }

    // 2. Short-video platform or webpage URL via yt-dlp.
    let ytDlpError: VideoImportError | null = null;
    try {
      const result = await downloadWithYtDlp(extracted.url, tempDir, extracted.platform, deps);
      return {
        ...result,
        tempDir,
        platform: extracted.platform,
        sourceUrl: extracted.url,
      };
    } catch (err: any) {
      ytDlpError = err instanceof VideoImportError ? err : new VideoImportError(String(err?.message || err), 422);
    }

    // 3. Optional third-party parser API fallback when configured.
    const parsedFallback = await downloadViaParserApi(extracted.url, tempDir, extracted.platform, deps);
    if (parsedFallback) {
      return {
        ...parsedFallback,
        tempDir,
        platform: extracted.platform,
        sourceUrl: extracted.url,
      };
    }

    throw ytDlpError;
  } catch (err) {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}
