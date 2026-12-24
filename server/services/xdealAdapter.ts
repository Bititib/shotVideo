import { mediaFetch } from './mediaTransport.js';
import {
  XDEAL_BASE_URL,
  XDEAL_CHANNEL_TYPE,
  XDEAL_DOUBAO_MODELS,
  XDEAL_GOOGLE_VIDEO_MODELS,
  xdealKnownModelLimits,
  xdealModelKind,
} from '../../shared/xdeal.js';
import { diagnosticJson, transportDiagnostic, upstreamDiagnostic } from './upstreamDiagnostic.js';

type ChannelLike = { type?: string; baseUrl: string; apiKey: string; timeout?: number };

export function isXdealChannel(c: { type?: string } | null | undefined): boolean {
  return c?.type === XDEAL_CHANNEL_TYPE;
}

/** Normalize Xdeal base URL to https://api.xdeal.dev (or custom host without trailing /v1). */
export function xdealBase(value?: string): string {
  const raw = (value || XDEAL_BASE_URL).trim();
  const url = new URL(raw);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Xdeal 渠道地址须为有效的 HTTP/HTTPS 地址');
  }
  if (url.hostname.toLowerCase() === 'xdeal.dev') {
    url.hostname = 'api.xdeal.dev';
  }
  const cleanPath = url.pathname
    .replace(/\/+$/, '')
    .replace(/\/console(?:\/.*)?$/i, '')
    .replace(/\/v1$/i, '');
  url.pathname = cleanPath || '';
  url.search = '';
  url.hash = '';
  return url.href.replace(/\/+$/, '');
}

export class XdealError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly rejected = false,
    readonly uncertain = false,
  ) {
    super(message);
  }
}

function cleanApiKey(raw: string): string {
  return String(raw || '').trim().replace(/^Bearer\s+/i, '').trim();
}

function extractTaskId(raw: any): string {
  const candidate = raw?.id ?? raw?.task_id ?? raw?.data?.id ?? raw?.data?.task_id;
  return typeof candidate === 'string' && /^[a-zA-Z0-9._:-]{1,200}$/.test(candidate.trim())
    ? candidate.trim()
    : '';
}

function extractErrorDetail(raw: any): { code?: string; message?: string } {
  const err = raw?.error;
  if (typeof err === 'string' && err.trim()) return { message: err.trim() };
  if (err && typeof err === 'object') {
    const message = typeof err.message === 'string' ? err.message.trim() : undefined;
    const code = err.code !== null && err.code !== undefined ? String(err.code) : undefined;
    if (message || code) return { code, message };
  }
  const message = typeof raw?.message === 'string' ? raw.message.trim() : typeof raw?.detail === 'string' ? raw.detail.trim() : undefined;
  const code = raw?.code !== null && raw?.code !== undefined ? String(raw.code) : undefined;
  return { code, message };
}

function errorFrom(c: ChannelLike, stage: string, raw: any, status: number): XdealError {
  const { code, message } = extractErrorDetail(raw);
  const hasId = Boolean(extractTaskId(raw));
  // Per xdeal docs: 400/401/402/403/404/422/429 without task ID are explicit rejections (no charge).
  const rejected = !hasId && [400, 401, 402, 403, 404, 422, 429].includes(status) && Boolean(message || code);
  const uncertain = !rejected && !hasId;
  const diag = upstreamDiagnostic(
    'Xdeal',
    stage,
    { error: { code, message: message || '上游未提供具体原因' }, request_id: raw?.request_id },
    c.apiKey,
    status,
  );
  return new XdealError(diag, status, rejected, uncertain);
}

async function request(c: ChannelLike, path: string, stage: string, payload?: object, timeoutMs?: number): Promise<Response> {
  const base = xdealBase(c.baseUrl);
  const url = `${base}/${path.replace(/^\/+/, '')}`;
  try {
    return await fetch(url, {
      method: payload ? 'POST' : 'GET',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${cleanApiKey(c.apiKey)}`,
        Accept: 'application/json',
        ...(payload ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
      signal: AbortSignal.timeout(timeoutMs ?? c.timeout ?? 120_000),
    });
  } catch (error) {
    throw new XdealError(transportDiagnostic('Xdeal', stage, error, c.apiKey), 0, false, true);
  }
}

export interface XdealCatalogModel {
  id: string;
  name: string;
  category: 'video' | 'image';
}

export async function xdealCatalog(c: ChannelLike): Promise<XdealCatalogModel[]> {
  if (!cleanApiKey(c.apiKey)) throw new Error('请先为 Xdeal 渠道填写 API Key');
  const response = await request(c, 'v1/models', '读取模型目录', undefined, 25_000);
  const raw = await diagnosticJson('Xdeal', '读取模型目录', response, c.apiKey);
  if (!response.ok || raw?.error) throw errorFrom(c, '读取模型目录', raw, response.status);
  const rows = Array.isArray(raw) ? raw : raw?.data ?? raw?.models;
  if (!Array.isArray(rows)) throw new Error('Xdeal 模型目录格式无效，原配置已保留');
  const out: XdealCatalogModel[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const id = typeof row === 'string' ? row.trim() : String(row?.id || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name: typeof row?.name === 'string' && row.name.trim() ? row.name.trim() : id,
      category: xdealModelKind(id),
    });
  }
  return out;
}

function gptImageSizeForRatio(ratio?: string): string {
  switch (ratio) {
    case '16:9': return '1536x864';
    case '9:16': return '864x1536';
    case '4:3': return '1280x960';
    case '3:4': return '960x1280';
    case '3:2': return '1536x1024';
    case '2:3': return '1024x1536';
    case '1:1': return '1024x1024';
    default: return 'auto';
  }
}

/** The website must reject incompatible input before reserving funds. Check
 * the mapped upstream model even if the saved route advertises wider limits. */
export function validateXdealWebReferences(input: {
  model: string;
  images?: readonly string[];
  videos?: readonly string[];
  audios?: readonly string[];
  firstFrame?: string;
  lastFrame?: string;
}): void {
  const { model, images = [], videos = [], audios = [], firstFrame, lastFrame } = input;
  if (lastFrame && !firstFrame) throw new XdealError('使用尾帧时必须同时提供首帧', 400, true);
  if (firstFrame && (images.length || videos.length || audios.length)) {
    throw new XdealError('独立首尾帧不能与普通参考图、视频或音频混用', 400, true);
  }
  if (!XDEAL_GOOGLE_VIDEO_MODELS.has(model)) return;
  if (lastFrame && model === 'veo3.1-lite') {
    throw new XdealError('veo3.1-lite 的帧模式仅支持首帧，请移除尾帧', 400, true);
  }
  if (videos.length || audios.length) {
    throw new XdealError(`${model} 不支持参考视频或音频`, 400, true);
  }
  const { maxImages } = xdealKnownModelLimits(model);
  if (images.length > maxImages) throw new XdealError(`${model} 最多支持 ${maxImages} 张参考图`, 400, true);
}

export function buildXdealVideoPayload(input: {
  model: string;
  prompt: string;
  seconds: number;
  resolution?: string;
  ratio?: string;
  images?: string[];
  videos?: string[];
  audios?: string[];
  firstFrame?: string;
  lastFrame?: string;
}): Record<string, unknown> {
  const { model, prompt, seconds, resolution, ratio, images = [], videos = [], audios = [], firstFrame, lastFrame } = input;

  // Family 2: Doubao official passthrough (strict content[] allowlist)
  if (XDEAL_DOUBAO_MODELS.has(model)) {
    const content: Record<string, unknown>[] = [{ type: 'text', text: prompt }];
    if (firstFrame) {
      if (images.length || videos.length || audios.length) {
        throw new XdealError('Xdeal 豆包模型首尾帧模式不能与参考素材混用', 400, true, false);
      }
      content.push({ type: 'image_url', image_url: { url: firstFrame }, role: 'first_frame' });
      if (lastFrame) content.push({ type: 'image_url', image_url: { url: lastFrame }, role: 'last_frame' });
    } else {
      for (const url of images) content.push({ type: 'image_url', image_url: { url }, role: 'reference_image' });
      for (const url of videos) content.push({ type: 'video_url', video_url: { url }, role: 'reference_video' });
      for (const url of audios) content.push({ type: 'audio_url', audio_url: { url }, role: 'reference_audio' });
    }
    const payload: Record<string, unknown> = { model, content, duration: seconds };
    if (resolution && resolution !== 'default') {
      payload.resolution = /^4k$/i.test(resolution) ? '4K' : resolution.toLowerCase();
    }
    if (ratio) payload.ratio = ratio;
    return payload;
  }

  // Family 3: Google Video (veo3.1*, omni-flash)
  if (XDEAL_GOOGLE_VIDEO_MODELS.has(model)) {
    let mode = 'text';
    let imagesUrl: string[] = [];
    if (model === 'omni-flash') {
      if (firstFrame && lastFrame) { mode = 'first_last'; imagesUrl = [firstFrame, lastFrame]; }
      else if (firstFrame) { mode = 'i2v'; imagesUrl = [firstFrame]; }
      else if (images.length) { mode = 'components'; imagesUrl = images; }
    } else if (model === 'veo3.1') {
      if (firstFrame) { mode = 'frame'; imagesUrl = lastFrame ? [firstFrame, lastFrame] : [firstFrame]; }
      else if (images.length) { mode = 'frame'; imagesUrl = images.slice(0, 2); }
    } else {
      // veo3.1-fast / veo3.1-lite
      if (firstFrame) { mode = 'frame'; imagesUrl = lastFrame && model === 'veo3.1-fast' ? [firstFrame, lastFrame] : [firstFrame]; }
      else if (images.length) { mode = 'ref'; imagesUrl = images.slice(0, 3); }
    }
    const payload: Record<string, unknown> = {
      model,
      prompt,
      mode,
      aspect_ratio: ratio || '16:9',
      duration: seconds,
    };
    if (resolution && resolution !== 'default') payload.resolution = resolution.toLowerCase();
    if (imagesUrl.length) payload.images_url = imagesUrl;
    return payload;
  }

  // Family 1: Seedance / HappyWan / MiniMax-H3
  const payload: Record<string, unknown> = {
    model,
    prompt,
    duration: seconds,
  };
  if (ratio) payload.ratio = ratio;
  if (resolution && resolution !== 'default') payload.resolution = resolution.toLowerCase();
  if (firstFrame) {
    if (images.length || videos.length || audios.length) {
      throw new XdealError('Xdeal 首尾帧模式（first_image/last_image）不能与参考素材混用', 400, true, false);
    }
    payload.first_image = firstFrame;
    if (lastFrame) payload.last_image = lastFrame;
  } else {
    if (images.length) payload.referenceImages = images;
    if (videos.length) payload.referenceVideos = videos;
    if (audios.length) payload.referenceAudios = audios;
  }
  return payload;
}

export function buildXdealImagePayload(input: {
  model: string;
  prompt: string;
  ratio?: string;
  resolution?: string;
  images?: string[];
}): Record<string, unknown> {
  const { model, prompt, ratio, resolution, images = [] } = input;
  if (model === 'gpt-image-2-official') {
    const payload: Record<string, unknown> = {
      model,
      prompt,
      quality: 'auto',
      size: gptImageSizeForRatio(ratio),
      n: 1,
    };
    if (images.length) payload.urls = images;
    return payload;
  }
  // nano-banana2 / nano-banana-pro
  const payload: Record<string, unknown> = {
    model,
    prompt,
    resolution: (resolution && resolution !== 'default' ? resolution : '2k').toLowerCase(),
    aspect_ratio: ratio || '1:1',
  };
  if (images.length) payload.images_url = images;
  return payload;
}

export function normalizeXdealTask(c: ChannelLike, raw: any, id: string) {
  const job = raw?.data && !Array.isArray(raw.data) ? raw.data : raw;
  const rawStatus = String(job?.status || '').toLowerCase();
  const base = xdealBase(c.baseUrl);

  if (['queued', 'in_progress', 'processing', 'pending', 'submitting', 'running'].includes(rawStatus)) {
    const progress = typeof job?.progress === 'number' && Number.isFinite(job.progress) ? job.progress : undefined;
    return { status: 'processing' as const, progress, resultUrl: '', error: '' };
  }
  if (rawStatus === 'completed' || rawStatus === 'succeeded') {
    const resultUrl = String(
      job?.video_url
      || job?.image_url
      || job?.metadata?.url
      || job?.content?.video_url
      || job?.url
      || raw?.data?.url
      || `${base}/v1/videos/${encodeURIComponent(id)}/content`,
    ).trim();
    return { status: 'completed' as const, progress: 100, resultUrl, error: '' };
  }
  if (rawStatus === 'failed' || rawStatus === 'error' || rawStatus === 'canceled') {
    const { code, message } = extractErrorDetail(job);
    const error = upstreamDiagnostic(
      'Xdeal',
      `任务 ${id} ${rawStatus}`,
      { error: { code, message: message || '上游未提供具体原因' } },
      c.apiKey,
    );
    return { status: 'failed' as const, progress: undefined, resultUrl: '', error };
  }
  throw new XdealError(
    upstreamDiagnostic('Xdeal', `查询任务 ${id}`, { message: `未知状态 ${rawStatus || 'empty'}` }, c.apiKey),
    200,
    false,
    true,
  );
}

export async function submitXdealTask(c: ChannelLike, payload: Record<string, unknown>) {
  const response = await request(c, 'v1/videos', '提交任务', payload);
  const raw = await diagnosticJson('Xdeal', '提交任务', response, c.apiKey);
  const id = extractTaskId(raw);
  if (id) return { id, raw };
  if (!response.ok || raw?.error) throw errorFrom(c, '提交任务', raw, response.status);
  throw new XdealError(
    upstreamDiagnostic('Xdeal', '提交任务未返回任务编号', raw, c.apiKey, response.status),
    response.status,
    false,
    true,
  );
}

export async function pollXdealTask(c: ChannelLike, id: string) {
  const stage = `查询任务 ${id}`;
  const response = await request(c, `v1/videos/${encodeURIComponent(id)}`, stage, undefined, 30_000);
  const raw = await diagnosticJson('Xdeal', stage, response, c.apiKey);
  if (!response.ok || (raw?.error && !extractTaskId(raw))) {
    throw errorFrom(c, stage, raw, response.status);
  }
  return normalizeXdealTask(c, raw, id);
}

export async function fetchXdealContent(c: ChannelLike, id: string, resultUrl: string): Promise<Response> {
  const base = xdealBase(c.baseUrl);
  const baseOrigin = new URL(base).origin;
  const targetUrl = resultUrl && /^https?:\/\//i.test(resultUrl)
    ? resultUrl
    : `${base}/v1/videos/${encodeURIComponent(id)}/content`;
  const sameOrigin = new URL(targetUrl).origin === baseOrigin;
  const response = await mediaFetch(targetUrl, {
    method: 'GET',
    headers: sameOrigin ? { Authorization: `Bearer ${cleanApiKey(c.apiKey)}` } : undefined,
    signal: AbortSignal.timeout(300_000),
  });
  if (!response.ok) {
    throw new XdealError(`Xdeal 下载成片失败 (HTTP ${response.status})`, response.status);
  }
  return response;
}

/** Xdeal image models (nano-banana2, nano-banana-pro, gpt-image-2-official) run async via POST /v1/videos. */
export async function generateXdealImage(
  c: ChannelLike,
  payload: Record<string, unknown>,
  onSubmitted?: (id: string) => void,
  pollIntervalMs = 3000,
) {
  const job = await submitXdealTask(c, payload);
  onSubmitted?.(job.id);
  const deadline = Date.now() + 240_000;
  let task = normalizeXdealTask(c, job.raw, job.id);
  while (true) {
    if (task.status === 'failed') {
      throw new XdealError(task.error || 'Xdeal 图片生成失败', 200, true, false);
    }
    if (task.status === 'completed') {
      if (!task.resultUrl) throw new XdealError('Xdeal 图片任务完成但未返回结果地址', 200, false, true);
      return { imageUrl: task.resultUrl, taskId: job.id, raw: job.raw };
    }
    if (Date.now() >= deadline) {
      throw new XdealError(`Xdeal 图片任务 ${job.id} 查询超时，请核对原任务`, 408, false, true);
    }
    await new Promise(resolve => setTimeout(resolve, pollIntervalMs));
    task = await pollXdealTask(c, job.id);
  }
}
